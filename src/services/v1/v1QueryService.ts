import { Op } from 'sequelize';
import Channel from '../../db/models/Channel';
import type Video from '../../db/models/Video';
import Widget from '../../db/models/Widget';
import { widgetService } from '../widget/widgetService';
import sequelize from '../../config/db';
import { tokenTrackingService, InsufficientTokensError } from '../billing/tokenTrackingService';
import { tokensToUsd, recordSpendInRedis } from '../programmaticApiKey/costGovernance';
import { loadPricingConfig, MICROS_PER_USD, microsToUsdString, publicQueryFee, queryFee } from '../pricing/pricingService';
import { config } from '../../config/environment';
import { logger } from '../../config/logger';
import { isPublicCollection, refusePublicSession } from './publicCollection';
import { ProgrammaticPrincipal, attributedKeyId } from '../../types/programmaticApi';
import type { FreeUnit } from './publicAllowance';
import type { CollectionQueryOutcome } from '../../db/models/CollectionQueryEvent';

export interface V1Citation {
  type: 'video';
  source_id: string;
  title?: string;
  snippet?: string;
  score?: number;
  locator: {
    start_seconds?: number;
    end_seconds?: number;
    url?: string;
  };
}

/** One source as the retrieval pathway returns it (widgetService QueryResult['sources'] item). */
interface RetrievedSource {
  documentId: string;
  title: string;
  relevanceScore: number;
  snippet?: string;
  link?: string;
  memoryDocumentId?: string;
  contentId?: string;
  contentTitle?: string;
  contentUrl?: string;
  startSeconds?: number;
  endSeconds?: number;
}

/** What the import header at the top of a passage says (TranscriptImportController). */
interface ImportHeader {
  title?: string;
  url?: string;
  /** The import's SourceType (youtube, upload, url, …). Only a video source carries time offsets (R7). */
  sourceType?: string;
  start?: number;
  end?: number;
  /** The passage without the header. */
  body: string;
}

/**
 * Parse the header chat-copilot's import-content writes before every segment:
 *   Content: <title>\nURL: <url>\n[Type: <source type>\n]Segment: <start> - <end>\n\n<text>
 * Returns undefined when the snippet does not start with it (a later partition of a long
 * segment, or a legacy import). A Segment line that does not parse gives no start/end.
 * A leading UTF-8 BOM (the import's StreamWriter writes one) and whitespace are skipped.
 */
export function parseImportHeader(snippet: string | undefined): ImportHeader | undefined {
  const text = withoutLeadingBom(snippet);
  if (!text || !text.startsWith('Content: ')) {
    return undefined;
  }
  const lines = text.split(/\r?\n/);
  let i = 0;
  const title = lines[i++].slice('Content: '.length).trim();
  if (!lines[i]?.startsWith('URL: ')) {
    return undefined;
  }
  const url = lines[i++].slice('URL: '.length).trim();
  let sourceType: string | undefined;
  if (lines[i]?.startsWith('Type: ')) {
    sourceType = lines[i++].slice('Type: '.length).trim() || undefined;
  }
  if (!lines[i]?.startsWith('Segment:')) {
    return undefined;
  }
  const segment = /^Segment:\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*$/.exec(lines[i++]);
  if (lines[i] === '') {
    i++;
  }
  return {
    ...(title && { title }),
    ...(url && { url }),
    ...(sourceType && { sourceType }),
    ...(segment && { start: Number(segment[1]), end: Number(segment[2]) }),
    body: lines.slice(i).join('\n'),
  };
}

/** The text without a leading UTF-8 BOM and the whitespace around it. */
function withoutLeadingBom(text: string | undefined): string | undefined {
  return text?.replace(/^[\ufeff\s]+/, '');
}

/** Import source types whose passages are timed segments of a video; the others (upload, url) are not (R7). */
const VIDEO_SOURCE_TYPES = new Set(['youtube', 'video_transcript']);

/**
 * Citation filter (issue #28). A passage is cited only when its header-stripped snippet has at least
 * CITATION_MIN_SNIPPET_CHARS characters and CITATION_MIN_SNIPPET_WORDS words, it is its source's best such
 * passage, its score is at least CITATION_RELATIVE_FLOOR of the top score, and it is among the first
 * CITATION_MAX by score.
 */
export const CITATION_MIN_SNIPPET_CHARS = 40;
export const CITATION_MIN_SNIPPET_WORDS = 5;
export const CITATION_RELATIVE_FLOOR = 0.8;
export const CITATION_MAX = 5;

/** Citation snippets on a PUBLIC collection are excerpts, like search results (TC1 D6): at most this many characters. */
export const PUBLIC_SNIPPET_MAX_CHARS = 400;

/** Cut to at most `max` characters, at a word boundary, ending in "…" when cut. */
export function capSnippet(text: string, max: number = PUBLIC_SNIPPET_MAX_CHARS): string {
  if (text.length <= max) {
    return text;
  }
  const head = text.slice(0, max - 1);
  const boundary = head.search(/\s\S*$/);
  return `${(boundary > 0 ? head.slice(0, boundary) : head).trimEnd()}…`;
}

/** The watch URL with t=<whole seconds> when the start is known (R3); unchanged if it does not parse. */
function withStart(url: string, start: number | undefined): string {
  if (start === undefined) {
    return url;
  }
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('t', String(Math.floor(start)));
    return parsed.toString();
  } catch {
    return url;
  }
}

export interface V1QueryResult {
  answer: string;
  citations: V1Citation[];
  session_id: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    /** Flat-fee mode only (collection query): the fee charged, as an exact decimal string. */
    fee_usd?: string;
    /** A public collection's free-allowance answer (TC1 D7); absent otherwise. */
    free?: true;
  };
}

/**
 * Who asked a PUBLIC collection (TC1), for the allowance, the bill-to and the event row.
 * Ignored on private collections. Absent: derived from the principal (a key, or an x402 payer).
 */
export interface PublicQueryCaller {
  /** 'key': an API key's account; 'payer': a signed x402 payment (always paid); 'anon': keyless, unsigned. */
  kind: 'key' | 'payer' | 'anon';
  /** The client IP; only its hash is recorded. */
  ip?: string;
  payerAddress?: string;
  x402PaymentId?: string;
  /** A free unit consumed before the query (the keyless x402 branch): refunded if the query fails. */
  freeUnit?: FreeUnit;
}

export interface V1QueryParams {
  principal: ProgrammaticPrincipal;
  channel: Channel;
  question: string;
  sessionId?: string;
  /**
   * When true, the answer is streamed to `onChunk` as it is produced and the
   * same metering/shaping runs afterward. The returned V1QueryResult is
   * identical either way — streaming only changes delivery, not the contract.
   * Fake-chunk today (chat-copilot returns the whole answer as one chunk); the
   * shape is forward-compatible with real token streaming (ADR-0023).
   */
  streaming?: boolean;
  onChunk?: (chunk: string) => void;
  /**
   * 'tokens' (default, /v1/query and /v1/chat): token metering with the model multiplier.
   * 'flat' (POST /v1/collections/{id}/query, T1): one flat queryFee() per call and NO
   * token multiplier (lead decision). Either way the answer is produced first and charged
   * after; an overshoot completes and the pre-gate blocks the next call.
   * On a PUBLIC collection (TC1) 'flat' bills the CALLER the public fee, or uses its free
   * allowance, and records a collection_query_events row.
   */
  billing?: 'tokens' | 'flat';
  caller?: PublicQueryCaller;
}

/**
 * /v1 query orchestration. Retrieval reuses the EXISTING RAG pathway
 * (widgetService -> chat-copilot -> Qdrant); this service only handles
 * session resolution, metering, and response shaping. It never talks to
 * the vector store or the LLM directly.
 */
class V1QueryService {
  /**
   * Model id used for token-multiplier pricing of /v1 queries. The underlying
   * model is whatever chat-copilot runs; this must reference a model_pricing
   * row for correct multipliers.
   */
  private get modelId(): string {
    return process.env.V1_QUERY_MODEL_ID || config.kernelApi?.defaultModel || 'gpt-4';
  }

  async query(params: V1QueryParams): Promise<V1QueryResult> {
    const { principal, channel, question } = params;
    const publicCaller = params.billing === 'flat' && isPublicCollection(channel)
      ? params.caller ?? { kind: principal.authMode === 'x402' ? 'payer' as const : 'key' as const }
      : undefined;
    if (publicCaller) {
      refusePublicSession(channel, params.sessionId);
    }

    let sessionId: string;
    let result: Awaited<ReturnType<typeof widgetService.executeQuery>>;
    try {
      // Reuse the caller's session for multi-turn continuity when it is still
      // alive AND belongs to this channel; otherwise create a fresh one.
      let session = params.sessionId ? await widgetService.getCachedSession(params.sessionId) : undefined;
      if (session && session.widgetId !== `v1:${channel.id}`) {
        session = undefined;
      }
      if (!session) {
        session = await widgetService.createChannelSession(channel, principal.keyId);
      }
      sessionId = session.id;

      // If the channel has a widget, borrow its persona (system prompt) so
      // programmatic answers match what the widget would say.
      const widget = await Widget.findOne({ where: { channelId: channel.id } });

      result = await widgetService.executeQuery({
        widget: widget || undefined,
        channel,
        question,
        sessionId,
        streaming: params.streaming ?? false,
        onChunk: params.onChunk
      });
    } catch (error: unknown) {
      if (publicCaller) {
        await this.publicQueryFailed(principal, channel, publicCaller);
      }
      throw error;
    }
    await this.clearStaleKernelFailure(channel);

    const inputTokens = result.usage?.promptTokens || 0;
    const outputTokens = result.usage?.completionTokens || 0;
    const actualTokens = inputTokens + outputTokens;

    if (params.billing === 'flat') {
      const { feeCharged, free } = publicCaller
        ? await this.chargePublic(principal, channel, publicCaller)
        : { feeCharged: await this.chargeFlatFee(principal, channel.userId, queryFee(loadPricingConfig()), channel), free: false };
      return {
        answer: result.answer,
        citations: await this.mapCitations(result.sources, channel),
        session_id: sessionId,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cost_usd: feeCharged / MICROS_PER_USD,
          // D7 (R1): "0.00" on a free answer as on an uncharged one; usage.free alone marks free.
          fee_usd: microsToUsdString(feeCharged),
          ...(free && { free: true as const })
        }
      };
    }

    // Post-consume (capture half of authorize->capture, B5) through the
    // existing token engine with per-key attribution. An overshoot here is
    // allowed to complete — the pre-check blocks the NEXT call.
    let tokensConsumed = 0;
    if (actualTokens > 0) {
      try {
        const consumption = await tokenTrackingService.consumeTokensWithMultiplier(
          channel.userId,
          actualTokens,
          this.modelId,
          sessionId,
          `v1 query on channel ${channel.id}`,
          attributedKeyId(principal) ?? undefined
        );
        if (consumption.success) {
          tokensConsumed = consumption.tokensConsumed;
          // Reconcile the Redis pre-gate counter with the Postgres capture
          // (B5 two-phase); best-effort, the counter TTL re-seeds on a miss. Keys only (F13).
          if (principal.authMode !== 'x402') {
            recordSpendInRedis(principal.keyId, tokensConsumed).catch(() => undefined);
          }
        } else {
          logger.warn(
            `v1 query completed but token capture failed for key ${principal.keyId}: ${consumption.error}`
          );
        }
      } catch (error: any) {
        logger.error(`v1 query token capture error for key ${principal.keyId}: ${error.message}`);
      }
    }

    return {
      answer: result.answer,
      citations: await this.mapCitations(result.sources, channel),
      session_id: sessionId,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_usd: tokensToUsd(tokensConsumed)
      }
    };
  }

  /**
   * An answered query proves the channel works (issue #26): a stored kernel warm-up failure is
   * cleared, guarded on it still being failed. Only when the loaded row says failed; never fails the answer.
   */
  private async clearStaleKernelFailure(channel: Channel): Promise<void> {
    if (channel.kernelStatus !== 'failed') return;
    try {
      await Channel.update({ kernelStatus: 'created', kernelError: null }, { where: { id: channel.id, kernelStatus: 'failed' } });
      logger.info(`v1 query answered on channel ${channel.id}: cleared its stale kernel failure`);
    } catch (error: unknown) {
      logger.warn(`v1 query: could not clear the kernel failure on channel ${channel.id}: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * A PUBLIC collection's answer (TC1): a keyless caller's unit was consumed up front; a keyed
   * caller consumes one now (D4: at answer time), else pays; a signed x402 payer always pays.
   * Bill-to is the caller (D3), never the owner, at the public fee (D1). One event row.
   */
  private async chargePublic(
    principal: ProgrammaticPrincipal,
    channel: Channel,
    caller: PublicQueryCaller
  ): Promise<{ feeCharged: number; free: boolean }> {
    let outcome: CollectionQueryOutcome;
    let feeCharged = 0;
    if (caller.kind === 'anon') {
      // Nothing to bill: answered only on a unit the x402 branch consumed.
      outcome = caller.freeUnit ? 'free' : 'uncharged';
    } else {
      const { consumeFree } = await import('./publicAllowance');
      const unit = caller.kind === 'key' ? await consumeFree({ kind: 'user', userId: principal.ownerUserId }) : null;
      if (unit) {
        outcome = 'free';
      } else {
        feeCharged = await this.chargeFlatFee(principal, principal.ownerUserId, publicQueryFee(loadPricingConfig()), channel);
        outcome = feeCharged > 0 ? 'paid' : 'uncharged';
      }
    }
    await this.recordEvent(principal, channel, caller, outcome, feeCharged);
    return { feeCharged, free: outcome === 'free' };
  }

  /** The query failed on a public collection: give back a pre-consumed unit and record the failure. Never throws. */
  private async publicQueryFailed(principal: ProgrammaticPrincipal, channel: Channel, caller: PublicQueryCaller): Promise<void> {
    if (caller.freeUnit) {
      const { refundFree } = await import('./publicAllowance');
      await refundFree(caller.freeUnit);
    }
    await this.recordEvent(principal, channel, caller, 'failed', 0);
  }

  private async recordEvent(
    principal: ProgrammaticPrincipal,
    channel: Channel,
    caller: PublicQueryCaller,
    outcome: CollectionQueryOutcome,
    feeUsdMicros: number
  ): Promise<void> {
    try {
      const { recordPublicQueryEvent } = await import('./publicQueryEvents');
      await recordPublicQueryEvent({
        collectionId: channel.id,
        callerKind: caller.kind,
        userId: caller.kind === 'anon' ? null : principal.ownerUserId,
        apiKeyId: caller.kind === 'key' ? attributedKeyId(principal) : null,
        payerAddress: caller.payerAddress ?? null,
        ip: caller.ip ?? null,
        outcome,
        feeUsdMicros,
        x402PaymentId: caller.x402PaymentId ?? null,
      });
    } catch (error: unknown) {
      logger.warn(`v1 public query event not recorded for collection ${channel.id}: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Flat-fee capture for a collection query: debit `fee` once from `billToUserId` (the owner on
   * a private collection, the caller on a public one), as a 'consumption' row (so it counts as
   * a query and as key spend), on its own short transaction. Returns the USD micros actually
   * charged; 0 when the wallet could not cover it (logged, answer still returned — same
   * overshoot policy as token metering).
   */
  private async chargeFlatFee(principal: ProgrammaticPrincipal, billToUserId: string, fee: number, channel: Channel): Promise<number> {
    if (fee <= 0) {
      return 0;
    }
    try {
      const debit = await sequelize.transaction(t => tokenTrackingService.debitUsd(
        billToUserId,
        fee,
        `v1 collection query ${channel.id}`,
        attributedKeyId(principal),
        null,
        t,
        'consumption'
      ));
      if (principal.authMode !== 'x402') {
        recordSpendInRedis(principal.keyId, debit.tokens).catch(() => undefined);
      }
      tokenTrackingService.broadcastBalanceUpdate(billToUserId).catch(() => undefined);
      return fee;
    } catch (error: unknown) {
      if (error instanceof InsufficientTokensError) {
        logger.warn(`v1 collection query answered but the flat fee could not be charged for key ${principal.keyId}: ${error.message}`);
      } else {
        logger.error(`v1 collection query fee capture error for key ${principal.keyId}: ${error instanceof Error ? error.message : error}`);
      }
      return 0;
    }
  }

  /**
   * Map the retrieval pathway's source shape onto the /v1 Citation contract (T2-P4, issue #13).
   *
   * Identity: chat-copilot's document id for a transcript passage is content_<ref>_<NNN>
   * (import-content) or video_<ref>_<NNN> (legacy import-transcript), where ref is what
   * rag-widget sent at import (the video's DB uuid since T0, a YouTube id for older imports,
   * or a content source's id) and NNN the segment index. It is read from the structured
   * documentId, else the middle segment of the Kernel Memory link (<index>/<documentId>/<fileId>),
   * else the source's documentId (or sourceName) without ".txt". source_id is the ref, else
   * the raw document id.
   *
   * Locator: title, url, start and end come from the structured fields, else the import header
   * at the top of the snippet (stripped from it, R2), else the Video row (title, watch URL) and
   * the transcript cache (start_seconds, R6). Only an http(s) URL is emitted (an upload's
   * content:// never is, R4); it gets t=<whole seconds> when the start is known (R3). A passage
   * whose header Type is not a video source (an upload, a url) carries no start, end or t= (R7).
   * Filter (issue #28), before any lookup: passages with a short or empty snippet are dropped,
   * each source keeps its best-scored remaining passage, passages below CITATION_RELATIVE_FLOOR of
   * the top score are dropped (skipped when no score is positive), and the rest are ordered by
   * score and capped at CITATION_MAX. When every passage is short, the top-scoring one is cited
   * alone. Never fails the answer.
   */
  private async mapCitations(sources: RetrievedSource[] | undefined, channel: Channel): Promise<V1Citation[]> {
    if (!sources || !Array.isArray(sources) || sources.length === 0) {
      return [];
    }
    const DOCUMENT_ID = /^(?:video|content)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{11})_(\d{3})$/i;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const middleOfLink = (link: string | undefined) => {
      const parts = (link ?? '').split('/');
      return parts.length === 3 && parts[1] ? parts[1] : undefined;
    };
    const withoutTxt = (name: string | undefined) => name?.replace(/\.txt$/i, '');
    const isHttp = (url: string | undefined): url is string => !!url && /^https?:\/\//i.test(url);
    const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

    // `fromVideoDoc`: only ids taken from a <video|content>_<ref>_<NNN> document id are looked up as videos.
    type Parsed = {
      sourceId: string; fromVideoDoc: boolean; segment?: number; title?: string; snippet?: string; score?: number;
      url?: string; start?: number; end?: number; sourceType?: string; fallbackTitle?: string; timed: boolean;
    };
    const passages: Parsed[] = [];
    for (const source of sources) {
      if (!source || typeof source.documentId !== 'string') continue;
      const candidates = [
        source.memoryDocumentId, middleOfLink(source.link), middleOfLink(source.documentId), withoutTxt(source.documentId),
      ];
      let match: RegExpExecArray | null = null;
      for (const candidate of candidates) {
        if (candidate && (match = DOCUMENT_ID.exec(candidate))) break;
      }
      const header = parseImportHeader(source.snippet);
      const url = [source.contentUrl, header?.url].find(u => !!u);
      const timed = !header?.sourceType || VIDEO_SOURCE_TYPES.has(header.sourceType.toLowerCase());
      const parsed: Parsed = {
        sourceId: match ? match[1] : source.documentId,
        fromVideoDoc: !!match,
        segment: match ? Number(match[2]) : undefined,
        title: source.contentTitle || header?.title || undefined,
        fallbackTitle: source.title || undefined,
        snippet: (header ? header.body.trim() : withoutLeadingBom(source.snippet)) || undefined,
        score: typeof source.relevanceScore === 'number' ? source.relevanceScore : undefined,
        url: isHttp(url) ? url : undefined,
        start: !timed ? undefined : finite(source.startSeconds) ? source.startSeconds : header?.start,
        end: !timed ? undefined : finite(source.endSeconds) ? source.endSeconds : header?.end,
        sourceType: header?.sourceType,
        timed,
      };
      passages.push(parsed);
    }

    const scoreOf = (p: Parsed) => p.score ?? -Infinity;
    const substantive = passages.filter(p => {
      const text = p.snippet?.trim() ?? '';
      return text.length >= CITATION_MIN_SNIPPET_CHARS && text.split(/\s+/).length >= CITATION_MIN_SNIPPET_WORDS;
    });
    let parsedList: Parsed[];
    let belowFloor = 0;
    let overCap = 0;
    if (substantive.length === 0) {
      // Every passage is a fragment: cite the top-scoring one alone, so the answer still points at something.
      const top = passages.reduce<Parsed | undefined>((best, p) => (!best || scoreOf(p) > scoreOf(best) ? p : best), undefined);
      parsedList = top ? [top] : [];
    } else {
      const bySource = new Map<string, Parsed>();
      for (const p of substantive) {
        const existing = bySource.get(p.sourceId);
        if (!existing || scoreOf(p) > scoreOf(existing)) {
          bySource.set(p.sourceId, p);
        }
      }
      const deduped = [...bySource.values()];
      const top = Math.max(0, ...deduped.map(p => (finite(p.score) ? p.score : 0)));
      const aboveFloor = top > 0 ? deduped.filter(p => finite(p.score) && p.score >= top * CITATION_RELATIVE_FLOOR) : deduped;
      belowFloor = deduped.length - aboveFloor.length;
      const ordered = [...aboveFloor].sort((a, b) => (scoreOf(a) === scoreOf(b) ? 0 : scoreOf(b) > scoreOf(a) ? 1 : -1));
      parsedList = ordered.slice(0, CITATION_MAX);
      overCap = ordered.length - parsedList.length;
    }
    logger.debug(`v1 citations: ${passages.length} retrieved, ${parsedList.length} kept (${passages.length - substantive.length} short, `
      + `${belowFloor} below floor, ${overCap} over cap)`);

    const videoIds = parsedList.filter(p => p.fromVideoDoc).map(p => p.sourceId);
    const uuids = videoIds.filter(id => UUID.test(id));
    const youtubeIds = videoIds.filter(id => !UUID.test(id));
    let videos: Video[] = [];
    if (uuids.length > 0 || youtubeIds.length > 0) {
      try {
        // Imported lazily: only answers with transcript citations load the model graph.
        const { default: VideoModel } = await import('../../db/models/Video');
        videos = await VideoModel.findAll({
          where: {
            channelId: channel.id,
            [Op.or]: [
              ...(uuids.length > 0 ? [{ id: uuids }] : []),
              ...(youtubeIds.length > 0 ? [{ youtubeId: youtubeIds }] : []),
            ],
          },
          attributes: ['id', 'youtubeId', 'title', 'transcriptCacheId'],
        });
      } catch (error: unknown) {
        logger.warn(`v1 citations: could not resolve sources for channel ${channel.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    // TC1 D6: a public collection cites excerpts, never whole passages.
    const excerpt = isPublicCollection(channel) ? (text: string) => capSnippet(text) : (text: string) => text;
    const resolve = (p: { sourceId: string; fromVideoDoc: boolean }) =>
      p.fromVideoDoc ? videos.find(v => v.id === p.sourceId || v.youtubeId === p.sourceId) : undefined;

    // The transcript cache only for passages whose start the citation itself did not carry.
    let starts = new Map<string, number[]>();
    const rowIds = parsedList
      .filter(p => p.timed && p.segment !== undefined && p.start === undefined)
      .map(p => resolve(p)?.transcriptCacheId)
      .filter((id): id is string => !!id);
    if (rowIds.length > 0) {
      try {
        const { segmentStartsFor } = await import('./citationLocator');
        starts = await segmentStartsFor(rowIds);
      } catch (error: unknown) {
        logger.debug(`v1 citations: no start_seconds: ${error instanceof Error ? error.message : error}`);
      }
    }

    return parsedList.map(p => {
      const video = resolve(p);
      const start = p.start ?? (p.timed && video?.transcriptCacheId && p.segment !== undefined
        ? starts.get(video.transcriptCacheId)?.[p.segment]
        : undefined);
      const url = p.url ?? (video ? `https://www.youtube.com/watch?v=${video.youtubeId}` : undefined);
      const title = p.title || video?.title || p.fallbackTitle;
      return {
        type: 'video' as const,
        source_id: p.sourceId,
        ...(title && { title }),
        ...(p.snippet && { snippet: excerpt(p.snippet) }),
        ...(p.score !== undefined && { score: p.score }),
        locator: {
          ...(url && { url: withStart(url, typeof start === 'number' ? start : undefined) }),
          ...(typeof start === 'number' && { start_seconds: start }),
          ...(typeof p.end === 'number' && { end_seconds: p.end }),
        },
      };
    });
  }
}

export const v1QueryService = new V1QueryService();

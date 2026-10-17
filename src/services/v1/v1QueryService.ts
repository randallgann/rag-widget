import { Op } from 'sequelize';
import Channel from '../../db/models/Channel';
import type Video from '../../db/models/Video';
import Widget from '../../db/models/Widget';
import { widgetService } from '../widget/widgetService';
import sequelize from '../../config/db';
import { tokenTrackingService, InsufficientTokensError } from '../billing/tokenTrackingService';
import { tokensToUsd, recordSpendInRedis } from '../programmaticApiKey/costGovernance';
import { loadPricingConfig, MICROS_PER_USD, microsToUsdString, queryFee } from '../pricing/pricingService';
import { config } from '../../config/environment';
import { logger } from '../../config/logger';
import { ProgrammaticPrincipal, attributedKeyId } from '../../types/programmaticApi';

export interface V1Citation {
  type: 'video';
  source_id: string;
  title?: string;
  snippet?: string;
  score?: number;
  locator: {
    start_seconds?: number;
    url?: string;
  };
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
  };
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
   */
  billing?: 'tokens' | 'flat';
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

    // Reuse the caller's session for multi-turn continuity when it is still
    // alive AND belongs to this channel; otherwise create a fresh one.
    let session = params.sessionId ? await widgetService.getCachedSession(params.sessionId) : undefined;
    if (session && session.widgetId !== `v1:${channel.id}`) {
      session = undefined;
    }
    if (!session) {
      session = await widgetService.createChannelSession(channel, principal.keyId);
    }

    // If the channel has a widget, borrow its persona (system prompt) so
    // programmatic answers match what the widget would say.
    const widget = await Widget.findOne({ where: { channelId: channel.id } });

    const result = await widgetService.executeQuery({
      widget: widget || undefined,
      channel,
      question,
      sessionId: session.id,
      streaming: params.streaming ?? false,
      onChunk: params.onChunk
    });

    const inputTokens = result.usage?.promptTokens || 0;
    const outputTokens = result.usage?.completionTokens || 0;
    const actualTokens = inputTokens + outputTokens;

    if (params.billing === 'flat') {
      const feeCharged = await this.chargeFlatFee(principal, channel);
      return {
        answer: result.answer,
        citations: await this.mapCitations(result.sources, channel),
        session_id: session.id,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cost_usd: feeCharged / MICROS_PER_USD,
          fee_usd: microsToUsdString(feeCharged)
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
          session.id,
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
      session_id: session.id,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_usd: tokensToUsd(tokensConsumed)
      }
    };
  }

  /**
   * Flat-fee capture for a collection query: debit queryFee() once, as a 'consumption'
   * row (so it counts as a query and as key spend), on its own short transaction.
   * Returns the USD micros actually charged; 0 when the wallet could not cover it
   * (logged, answer still returned — same overshoot policy as token metering).
   */
  private async chargeFlatFee(principal: ProgrammaticPrincipal, channel: Channel): Promise<number> {
    const fee = queryFee(loadPricingConfig());
    if (fee <= 0) {
      return 0;
    }
    try {
      const debit = await sequelize.transaction(t => tokenTrackingService.debitUsd(
        channel.userId,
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
      tokenTrackingService.broadcastBalanceUpdate(channel.userId).catch(() => undefined);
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
   * Map the retrieval pathway's source shape onto the /v1 Citation contract (T2-P4).
   * chat-copilot's document id for a transcript passage is video_<contentId>_<NNN>, where
   * contentId is what rag-widget sent at import (the DB uuid since T0, a YouTube id for
   * older imports) and NNN the segment index. source_id is that id (else the raw document
   * id); locator.url is the watch URL when it resolves to a video of this channel; and
   * locator.start_seconds comes from the cache object when available (R6). Citations are
   * deduped by source_id keeping the highest score. Never fails the answer.
   */
  private async mapCitations(
    sources: Array<{ documentId: string; title: string; relevanceScore: number; snippet?: string }> | undefined,
    channel: Channel
  ): Promise<V1Citation[]> {
    if (!sources || !Array.isArray(sources) || sources.length === 0) {
      return [];
    }
    const DOCUMENT_ID = /^video_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{11})_(\d{3})$/i;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    // `fromVideoDoc`: only ids taken from a video_<id>_<NNN> document id are looked up as videos.
    type Parsed = { sourceId: string; fromVideoDoc: boolean; segment?: number; title?: string; snippet?: string; score?: number };
    const bySource = new Map<string, Parsed>();
    for (const source of sources) {
      if (!source || typeof source.documentId !== 'string') continue;
      const match = DOCUMENT_ID.exec(source.documentId);
      const parsed: Parsed = {
        sourceId: match ? match[1] : source.documentId,
        fromVideoDoc: !!match,
        segment: match ? Number(match[2]) : undefined,
        title: source.title || undefined,
        snippet: source.snippet || undefined,
        score: typeof source.relevanceScore === 'number' ? source.relevanceScore : undefined,
      };
      const existing = bySource.get(parsed.sourceId);
      if (!existing || (parsed.score ?? -Infinity) > (existing.score ?? -Infinity)) {
        bySource.set(parsed.sourceId, parsed);
      }
    }
    const parsedList = [...bySource.values()];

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
          attributes: ['id', 'youtubeId', 'transcriptCacheId'],
        });
      } catch (error: unknown) {
        logger.warn(`v1 citations: could not resolve sources for channel ${channel.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    const resolve = (p: { sourceId: string; fromVideoDoc: boolean }) =>
      p.fromVideoDoc ? videos.find(v => v.id === p.sourceId || v.youtubeId === p.sourceId) : undefined;

    let starts = new Map<string, number[]>();
    const rowIds = parsedList
      .filter(p => p.segment !== undefined)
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
      const start = video?.transcriptCacheId && p.segment !== undefined
        ? starts.get(video.transcriptCacheId)?.[p.segment]
        : undefined;
      return {
        type: 'video' as const,
        source_id: p.sourceId,
        ...(p.title && { title: p.title }),
        ...(p.snippet && { snippet: p.snippet }),
        ...(p.score !== undefined && { score: p.score }),
        locator: {
          ...(video && { url: `https://www.youtube.com/watch?v=${video.youtubeId}` }),
          ...(typeof start === 'number' && { start_seconds: start }),
        },
      };
    });
  }
}

export const v1QueryService = new V1QueryService();

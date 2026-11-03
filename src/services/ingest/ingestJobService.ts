import crypto from 'crypto';
import { UniqueConstraintError } from 'sequelize';
import sequelize from '../../config/db';
import { config } from '../../config/environment';
import { logger } from '../../config/logger';
import { getRedisClient } from '../../config/redis';
import Channel from '../../db/models/Channel';
import IngestJob, { IngestJobStatus, IngestRejection } from '../../db/models/IngestJob';
import Video from '../../db/models/Video';
import { problems, ProblemError } from '../../api/middlewares/problemDetails';
import { ProgrammaticPrincipal, attributedKeyId, isSynthesizedPrincipal } from '../../types/programmaticApi';
import { InsufficientBalanceError, tokenTrackingService } from '../billing/tokenTrackingService';
import { budgetDenialProblem, checkIngestBudget, recordSpendInRedis } from '../programmaticApiKey/costGovernance';
import { sourceList } from './sourceList';
import { newQuoteId, restoreSpentQuote, spendQuote } from './quoteStore';
import {
  billableMinutes,
  IngestQuality,
  IngestQuoteLine,
  loadPricingConfig,
  microsToUsdString,
  priceIngest,
  PricingConfig,
} from '../pricing/pricingService';
import { isFromEarlierAttempt, messageTime } from '../billing/attemptGuard';
import { videoProcessorService } from '../processing/videoProcessor';
import {
  InvalidUrlReason,
  parseYouTubeUrl,
  RejectedVideo,
  resolveChannel,
  resolvePlaylist,
  ResolveErrorCode,
  ResolvedVideo,
  resolveVideos,
  UrlResolveError,
} from '../youtube/urlResolver';

/**
 * Transcription API ingest jobs (T1-P2). No HTTP here: P3's controllers call this.
 *
 *   expandSources  URLs -> accepted videos + per-video / per-source rejections, capped
 *   quote          expansion + price, cached in Redis for INGEST_QUOTE_TTL_SECONDS
 *   accept         budget check, then ONE transaction: job + wallet debit + Video rows;
 *                  after commit, each video goes through the existing pipeline
 *                  (queueVideosForProcessing), and anything that fails to queue is refunded
 *   onVideoTerminal  called by the pipeline's status sinks; recounts the job, refunds a
 *                  failed video exactly once, settles completed / partial / failed
 *
 * Money is integer USD micros (ingest_jobs.price_usd_micros is the source of truth), debited
 * from and refunded to the USD-micros wallet exactly (Issue #34).
 *
 * Collection naming is NOT done here: a collection is a channels row, and its Qdrant
 * collection name comes only from the knowledge-context resolver.
 */

export interface IngestSourceInput {
  url?: string;
  urls?: string[];
  channel_url?: string;
  channel_urls?: string[];
  max_videos_per_channel?: number;
  /** Skip Shorts (videos of SHORTS_MAX_SECONDS or less) when expanding a channel or playlist; default true (issue #27). */
  exclude_shorts?: boolean;
  /** Skip expanded videos shorter than this many seconds (issue #27). */
  min_duration_seconds?: number;
  quality?: IngestQuality;
  language?: string;
}

export type JobRejectionReason = RejectedVideo['reason'] | 'job_video_cap' | 'job_minute_cap';

/**
 * Why a channel, handle or playlist contributed no accepted video (issue #25, D1): it listed
 * nothing; every video it listed was rejected per video; every eligible one was already taken
 * by an earlier source; or the job caps dropped them all.
 */
export type EmptySourceReason = 'no_videos' | 'no_eligible_videos' | 'all_duplicates' | 'job_cap';

export type RejectedSource =
  | { videoId: string; reason: JobRejectionReason }
  | { source: string; reason: InvalidUrlReason | ResolveErrorCode | 'too_many_channels' | EmptySourceReason };

/** An accepted video and the input string it came from, exactly as sent (first source wins). */
export type ExpandedVideo = ResolvedVideo & { source: string };

export interface ExpandedSources {
  videos: ExpandedVideo[];
  rejected: RejectedSource[];
}

/** A quote line with what the agent is buying and where it came from (issue #25, D4). */
export interface IngestQuoteLineDetail extends IngestQuoteLine {
  title?: string;
  duration_seconds?: number;
  source?: string;
  source_channel_title?: string;
}

/** Per-video rejections only: source entries are not videos (issue #25, D2). */
export function rejectedVideoCount(rejected: RejectedSource[]): number {
  return rejected.filter(r => 'videoId' in r).length;
}

/**
 * One credited video on a job (issue #25, D6). `usd_micros` values sum to the job's
 * credited_usd_micros, except an `unknown` item whose video row is gone (null amounts).
 */
export interface JobCredit {
  source_id: string;
  youtube_id: string | null;
  reason: 'queue_failed' | 'timed_out' | 'import_failed' | 'transcription_failed' | 'completed_after_refund' | 'unknown';
  detail: string | null;
  usd: string | null;
  usd_micros: number | null;
}

/**
 * What a failed video of this job is refunded: its billable minutes at the job's own rate
 * (price / billed minutes), never today's price list. onVideoTerminal and jobCredits share it,
 * so the credits always add up to credited_usd_micros.
 */
export function refundLineMicros(job: Pick<IngestJob, 'priceUsdMicros' | 'billedMinutes'>, durationSeconds: number): number {
  const price = Number(job.priceUsdMicros);
  const rate = job.billedMinutes > 0 ? Math.round(price / job.billedMinutes) : 0;
  return billableMinutes(durationSeconds) * rate;
}

/**
 * Why a credited video failed, from its stored error and stage (a convention, not a code).
 * `timeoutPrefixes` are the stale sweep's messages (both of its buckets).
 */
function creditReason(error: string | null | undefined, stage: string | null | undefined, timeoutPrefixes: string[]): JobCredit['reason'] {
  if (error?.startsWith('Failed to queue for processing')) return 'queue_failed';
  if (error && timeoutPrefixes.some(prefix => error.startsWith(prefix))) return 'timed_out';
  if (stage === 'memory_import' || stage === 'generating_embeddings') return 'import_failed';
  return 'transcription_failed';
}

const REFUND_DESCRIPTION_PREFIX = 'ingest-refund:';

export interface IngestLimits {
  maxVideoSeconds: number;
  defaultVideosPerChannel: number;
  maxVideosPerChannel: number;
  maxChannelsPerJob: number;
  maxVideosPerJob: number;
  maxMinutesPerJob: number;
  quoteTtlSeconds: number;
}

export interface IngestQuote {
  quote_id: string | null;
  videos_accepted: number;
  videos_already_in_collection: number;
  videos_rejected: number;
  billed_minutes: number;
  price_usd_micros: number;
  price_usd: string;
  lines: IngestQuoteLineDetail[];
  rejected: RejectedSource[];
  expires_at: string | null;
  /** Keyed callers only (issue #25, D5): the owner's spendable wallet and whether it covers the price. */
  wallet_usd?: string;
  sufficient_funds?: boolean;
}

/** What the quote cache holds: enough to accept without re-calling YouTube. */
interface CachedQuote {
  keyId: string;
  /** null = an x402 quote: at 402 time there is no payer yet (ruling R10). */
  userId: string | null;
  /** null = quoted before any collection existed (POST /v1/quote, /v1/transcribe). */
  channelId: string | null;
  quality: IngestQuality;
  language: string | null;
  videos: ResolvedVideo[];
  rejected: RejectedSource[];
  /** The price list the quote was computed with. Accepting the quote charges THIS, never the live rates. */
  pricing: PricingConfig;
}

export interface AcceptInput extends IngestSourceInput {
  quote_id?: string;
}

const LIMIT_DEFAULTS: IngestLimits = {
  maxVideoSeconds: 14400,
  defaultVideosPerChannel: 25,
  maxVideosPerChannel: 200,
  maxChannelsPerJob: 10,
  maxVideosPerJob: 500,
  maxMinutesPerJob: 3000,
  quoteTtlSeconds: 900,
};



function positiveInt(raw: string | undefined, fallback: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Job limits from env, falling back to the plan's defaults for unset or invalid values. */
export function limits(env: NodeJS.ProcessEnv = process.env): IngestLimits {
  return {
    maxVideoSeconds: positiveInt(env.INGEST_MAX_VIDEO_SECONDS, LIMIT_DEFAULTS.maxVideoSeconds),
    defaultVideosPerChannel: positiveInt(env.INGEST_DEFAULT_VIDEOS_PER_CHANNEL, LIMIT_DEFAULTS.defaultVideosPerChannel),
    maxVideosPerChannel: positiveInt(env.INGEST_MAX_VIDEOS_PER_CHANNEL, LIMIT_DEFAULTS.maxVideosPerChannel),
    maxChannelsPerJob: positiveInt(env.INGEST_MAX_CHANNELS_PER_JOB, LIMIT_DEFAULTS.maxChannelsPerJob),
    maxVideosPerJob: positiveInt(env.INGEST_MAX_VIDEOS_PER_JOB, LIMIT_DEFAULTS.maxVideosPerJob),
    maxMinutesPerJob: positiveInt(env.INGEST_MAX_MINUTES_PER_JOB, LIMIT_DEFAULTS.maxMinutesPerJob),
    quoteTtlSeconds: positiveInt(env.INGEST_QUOTE_TTL_SECONDS, LIMIT_DEFAULTS.quoteTtlSeconds),
  };
}

// newQuoteId lives in quoteStore (shared with the dashboard, upload and widget-content quotes).
export { newQuoteId };

function quoteCacheKey(keyId: string, quoteId: string): string {
  return `v1:quote:${keyId}:${quoteId}`;
}

/** Set when a quote is spent (consumeQuote), so a later presentation is a replay (409), not "expired". */
function quoteUsedKey(keyId: string, quoteId: string): string {
  return `v1:quote-used:${keyId}:${quoteId}`;
}

/**
 * A cached quote as accept() reads it: the x402 signed path (T3-P3) reads it once, BEFORE the
 * quote is spent, and hands it to accept() after settle, so the job is created from exactly
 * the expansion and price list the payment bought.
 */
export type QuoteSnapshot = Readonly<CachedQuote>;

// Lives in pricingService (pure) so /v1 mappers and the query service can format money
// without loading this module's pipeline graph; re-exported for existing callers.
export { microsToUsdString };

function youtubeUnavailable(detail: string): ProblemError {
  return new ProblemError({ status: 503, title: 'YouTube unavailable', detail, typeSlug: 'upstream-unavailable' });
}

function validateInput(
  input: IngestSourceInput,
  lim: IngestLimits
): { sources: string[]; perChannel: number; quality: IngestQuality; excludeShorts: boolean; minDurationSeconds?: number } {
  const unique = sourceList(input);
  if (unique.length === 0) {
    throw problems.badRequest('At least one of url, urls, channel_url or channel_urls is required.', [
      { field: 'url', message: 'no source given' },
    ]);
  }

  const quality = input.quality ?? 'standard';
  if (quality !== 'standard' && quality !== 'whisper') {
    throw problems.badRequest(`quality must be 'standard' or 'whisper'.`, [{ field: 'quality', message: 'invalid value' }]);
  }

  const perChannel = input.max_videos_per_channel ?? lim.defaultVideosPerChannel;
  if (!Number.isInteger(perChannel) || perChannel < 1 || perChannel > lim.maxVideosPerChannel) {
    throw problems.badRequest(`max_videos_per_channel must be an integer from 1 to ${lim.maxVideosPerChannel}.`, [
      { field: 'max_videos_per_channel', message: 'out of range' },
    ]);
  }

  if (input.exclude_shorts !== undefined && typeof input.exclude_shorts !== 'boolean') {
    throw problems.badRequest('exclude_shorts must be a boolean.', [{ field: 'exclude_shorts', message: 'invalid value' }]);
  }
  const minDuration = input.min_duration_seconds;
  if (minDuration !== undefined
    && (typeof minDuration !== 'number' || !Number.isInteger(minDuration) || minDuration < 0 || minDuration > lim.maxVideoSeconds)) {
    throw problems.badRequest(`min_duration_seconds must be an integer from 0 to ${lim.maxVideoSeconds}.`, [
      { field: 'min_duration_seconds', message: 'out of range' },
    ]);
  }

  return { sources: unique, perChannel, quality, excludeShorts: input.exclude_shorts ?? true, minDurationSeconds: minDuration };
}

/**
 * Dashboard ingest (Issue #34 P3, D3). A creator's own channel rows are processed for the same
 * price as /v1 ingest, at standard quality, from a binding quote held in a SESSION namespace
 * (no API key): dash:quote:<userId>:<quoteId>. Processing debits exactly the quoted amount or
 * answers 409 with a fresh quote; it never charges more than the dialog showed.
 */
export type NotProcessableReason = 'not_found' | 'completed' | 'in_progress' | 'live';

export interface DashboardQuoteLine {
  video_id: string;
  youtube_id: string;
  title: string;
  duration_seconds: number | null;
  billed_minutes: number;
  price_usd: string;
}

export interface DashboardQuote {
  quote_id: string | null;
  quality: IngestQuality;
  videos: number;
  billed_minutes: number;
  price_usd_micros: number;
  price_usd: string;
  lines: DashboardQuoteLine[];
  not_processable: Array<{ video_id: string; title: string | null; reason: NotProcessableReason }>;
  balance_usd: string;
  balance_usd_micros: number;
  sufficient_funds: boolean;
  expires_at: string | null;
}

interface CachedDashboardQuote {
  userId: string;
  channelId: string;
  /** The selection as the client sent it (sorted, distinct). process must present the same one. */
  requestedIds: string[];
  quality: IngestQuality;
  pricing: PricingConfig;
  priceUsdMicros: number;
  billedMinutes: number;
  videos: Array<{ id: string; youtubeId: string; durationSeconds: number | null }>;
}

/** process found the quote gone, spent, or no longer true: nothing was charged; show `quote`. */
export class DashboardQuoteConflict extends Error {
  constructor(public readonly quote: DashboardQuote, message: string) {
    super(message);
    this.name = 'DashboardQuoteConflict';
  }
}

/** The wallet cannot cover the quote: nothing was charged. */
export class DashboardInsufficientBalance extends Error {
  constructor(
    public readonly quote: DashboardQuote,
    public readonly requiredUsdMicros: number,
    public readonly balanceUsdMicros: number,
    public readonly paymentRequired: boolean
  ) {
    super('insufficient balance');
    this.name = 'DashboardInsufficientBalance';
  }
}

/** The dashboard runs at standard quality: it has no Whisper choice (P3-R1). */
export const DASHBOARD_QUALITY: IngestQuality = 'standard';

const PROCESSABLE_STATUSES = ['pending', 'failed'] as const;

/** The pending stage of a video waiting on another video's in-flight transcription (T2-P3). */
const WAITING_CACHE_STAGE_NAME = 'waiting_cache';

/** Internal: a quoted row left pending/failed between the check and the guarded update. */
class DashboardRowsMoved extends Error {}

function dashQuoteKey(userId: string, quoteId: string): string {
  return `dash:quote:${userId}:${quoteId}`;
}

function dashQuoteUsedKey(userId: string, quoteId: string): string {
  return `dash:quote-used:${userId}:${quoteId}`;
}

function distinctSorted(ids: string[]): string[] {
  return Array.from(new Set(ids.filter(id => typeof id === 'string' && id.length > 0))).sort();
}

class IngestJobService {
  /**
   * Turn the request's URLs into videos. Never throws on a bad URL (it becomes a rejected
   * source); throws 400 on a malformed request and 503 when YouTube itself fails, since a
   * partial expansion would under-quote.
   */
  async expandSources(input: IngestSourceInput, lim: IngestLimits = limits()): Promise<ExpandedSources> {
    const { sources, perChannel, excludeShorts, minDurationSeconds } = validateInput(input, lim);
    const apiKey = config.youtube.apiKey;
    const rejected: RejectedSource[] = [];
    const explicitIds: string[] = [];
    const explicitSource = new Map<string, string>();
    const expansions: Array<{ source: string; videos: ResolvedVideo[]; rejected: RejectedVideo[] }> = [];
    let expandable = 0;

    try {
      for (const source of sources) {
        const parsed = parseYouTubeUrl(source);
        if (parsed.kind === 'invalid') {
          rejected.push({ source, reason: parsed.reason });
          continue;
        }
        if (parsed.kind === 'video') {
          explicitIds.push(parsed.videoId);
          if (!explicitSource.has(parsed.videoId)) explicitSource.set(parsed.videoId, source);
          continue;
        }
        if (expandable >= lim.maxChannelsPerJob) {
          rejected.push({ source, reason: 'too_many_channels' });
          continue;
        }
        expandable++;
        // The Shorts and minimum-length filters apply to expansion only; explicit videos are never filtered (issue #27).
        const opts = { apiKey, maxVideos: perChannel, maxDurationSeconds: lim.maxVideoSeconds, excludeShorts, minDurationSeconds };
        try {
          const result = parsed.kind === 'playlist'
            ? await resolvePlaylist(parsed, opts)
            : await resolveChannel(parsed, opts);
          expansions.push({ source, videos: result.videos, rejected: result.rejected });
        } catch (error: unknown) {
          if (error instanceof UrlResolveError && error.code !== 'youtube_unavailable') {
            rejected.push({ source, reason: error.code });
            continue;
          }
          throw error;
        }
      }

      const explicit = explicitIds.length
        ? await resolveVideos(explicitIds, { apiKey, maxDurationSeconds: lim.maxVideoSeconds })
        : { videos: [], rejected: [] };

      // Explicit videos first, then each channel/playlist in request order; first wins.
      const seen = new Set<string>();
      const ordered: ExpandedVideo[] = [];
      const candidates: ExpandedVideo[] = [
        ...explicit.videos.map(v => ({ ...v, source: explicitSource.get(v.videoId) ?? v.videoId })),
        ...expansions.flatMap(e => e.videos.map(v => ({ ...v, source: e.source }))),
      ];
      for (const v of candidates) {
        if (!seen.has(v.videoId)) {
          seen.add(v.videoId);
          ordered.push(v);
        }
      }

      const rejectedIds = new Set<string>();
      for (const r of [...explicit.rejected, ...expansions.flatMap(e => e.rejected)]) {
        if (!seen.has(r.videoId) && !rejectedIds.has(r.videoId)) {
          rejectedIds.add(r.videoId);
          rejected.push({ videoId: r.videoId, reason: r.reason });
        }
      }

      // Job caps: video count, then billable minutes. Both drop from the end of the list.
      const videos: ExpandedVideo[] = [];
      let minutes = 0;
      let minuteCapHit = false;
      for (const v of ordered) {
        if (videos.length >= lim.maxVideosPerJob) {
          rejected.push({ videoId: v.videoId, reason: 'job_video_cap' });
          continue;
        }
        const m = billableMinutes(v.durationSeconds);
        if (minuteCapHit || minutes + m > lim.maxMinutesPerJob) {
          minuteCapHit = true;
          rejected.push({ videoId: v.videoId, reason: 'job_minute_cap' });
          continue;
        }
        minutes += m;
        videos.push(v);
      }

      // A channel or playlist that contributed nothing says why (issue #25, D1). Its own
      // per-video rejections, if any, stay listed above.
      const owners = new Set(ordered.map(v => v.source));
      const contributors = new Set(videos.map(v => v.source));
      for (const e of expansions) {
        if (contributors.has(e.source)) continue;
        const reason: EmptySourceReason = e.videos.length === 0
          ? (e.rejected.length === 0 ? 'no_videos' : 'no_eligible_videos')
          : owners.has(e.source) ? 'job_cap' : 'all_duplicates';
        rejected.push({ source: e.source, reason });
      }

      return { videos, rejected };
    } catch (error: unknown) {
      if (error instanceof UrlResolveError) {
        throw youtubeUnavailable(error.message);
      }
      throw error;
    }
  }

  /** youtubeIds from `ids` that already exist in this channel (free in the quote, not re-created). */
  private async existingInChannel(channelId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await Video.findAll({
      where: { channelId, youtubeId: ids },
      attributes: ['youtubeId'],
    });
    return new Set(rows.map(r => r.youtubeId));
  }

  private price(videos: ResolvedVideo[], existing: Set<string>, quality: IngestQuality, pricing: PricingConfig) {
    return priceIngest(
      videos.map(v => ({ youtubeId: v.videoId, durationSeconds: v.durationSeconds, alreadyInCollection: existing.has(v.videoId) })),
      quality,
      pricing
    );
  }

  /**
   * Price a request without charging anything. The expansion is cached in Redis so accept
   * can skip YouTube; with Redis down the quote still comes back, with quote_id null.
   *
   * channel is null when quoting before a collection exists (POST /v1/quote without
   * collection_id, POST /v1/transcribe): nothing is "already in the collection", and the
   * cached quote can be accepted into any collection the same owner holds. accept
   * re-checks what is already there, so the charge can only drop below the quote.
   */
  async quote(principal: ProgrammaticPrincipal, channel: Channel | null, input: IngestSourceInput): Promise<IngestQuote> {
    const lim = limits();
    const { quality } = validateInput(input, lim);
    const expanded = await this.expandSources(input, lim);
    const existing = channel
      ? await this.existingInChannel(channel.id, expanded.videos.map(v => v.videoId))
      : new Set<string>();
    const pricing = loadPricingConfig();
    const priced = this.price(expanded.videos, existing, quality, pricing);

    const quoteId = await this.cacheQuote(principal.keyId, {
      keyId: principal.keyId,
      userId: principal.ownerUserId || null,
      channelId: channel ? channel.id : null,
      quality,
      language: input.language ?? null,
      videos: expanded.videos,
      rejected: expanded.rejected,
      pricing,
    }, lim.quoteTtlSeconds);

    const byId = new Map(expanded.videos.map(v => [v.videoId, v]));
    return {
      quote_id: quoteId,
      videos_accepted: priced.lines.filter(l => !l.free).length,
      videos_already_in_collection: priced.lines.filter(l => l.free).length,
      videos_rejected: rejectedVideoCount(expanded.rejected),
      billed_minutes: priced.billedMinutes,
      price_usd_micros: priced.priceUsdMicros,
      price_usd: microsToUsdString(priced.priceUsdMicros),
      lines: priced.lines.map(line => {
        const v = byId.get(line.youtubeId);
        return v
          ? { ...line, title: v.title, duration_seconds: v.durationSeconds, source: v.source, source_channel_title: v.sourceChannelTitle }
          : line;
      }),
      rejected: expanded.rejected,
      expires_at: quoteId ? new Date(Date.now() + lim.quoteTtlSeconds * 1000).toISOString() : null,
      ...(await this.wallet(principal, priced.priceUsdMicros)),
    };
  }

  /**
   * The keyed owner's wallet and whether it covers `priceUsdMicros`, by debitUsd's own rule
   * (balance >= price, never on payment_required). Exact: no conversion (Issue #34).
   * Nothing for an x402 caller (no owner at quote time, R10) or when the read fails: the quote
   * never fails on it, and transcribe's 402 stays the enforcement point. A per-key spend cap is
   * not reflected here.
   */
  private async wallet(principal: ProgrammaticPrincipal, priceUsdMicros: number): Promise<{ wallet_usd?: string; sufficient_funds?: boolean }> {
    if (principal.authMode === 'x402' || !principal.ownerUserId) return {};
    try {
      const { default: User } = await import('../../db/models/User');
      const user = await User.findByPk(principal.ownerUserId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
      if (!user) return {};
      const balance = user.balanceUsdMicros;
      return {
        wallet_usd: microsToUsdString(balance),
        sufficient_funds: user.subscriptionStatus !== 'payment_required' && balance >= priceUsdMicros,
      };
    } catch (error: unknown) {
      logger.warn(`ingest quote: wallet read failed for user ${principal.ownerUserId}; omitting it: ${error instanceof Error ? error.message : error}`);
      return {};
    }
  }

  private async cacheQuote(keyId: string, entry: CachedQuote, ttlSeconds: number): Promise<string | null> {
    const redis = getRedisClient();
    if (!redis) return null;
    const quoteId = newQuoteId();
    try {
      await redis.set(quoteCacheKey(keyId, quoteId), JSON.stringify(entry), 'EX', ttlSeconds);
      return quoteId;
    } catch (error: unknown) {
      logger.warn(`ingest quote cache unavailable; returning quote_id null: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private async readQuote(principal: ProgrammaticPrincipal, channel: Channel, quoteId: string): Promise<CachedQuote | null> {
    const redis = getRedisClient();
    if (!redis) return null;
    try {
      const raw = await redis.get(quoteCacheKey(principal.keyId, quoteId));
      if (!raw) return null;
      const entry = JSON.parse(raw) as CachedQuote;
      // The key in the cache key already scopes it to this API key; also pin the owner,
      // and the collection when the quote named one, so it cannot be replayed against
      // another target. A collection-less quote (channelId null) may land in any
      // collection of the same owner; accept() has already checked channel ownership.
      // An x402 quote (R10) has no owner: it was priced before anyone paid. Only an x402
      // principal may read one; P3 binds it to the payment by the signed amount and the
      // single-use consumeQuote.
      const ownerMatches = entry.userId === principal.ownerUserId
        || (principal.authMode === 'x402' && entry.userId === null);
      if (entry.keyId !== principal.keyId || !ownerMatches) {
        return null;
      }
      if (entry.channelId !== null && entry.channelId !== channel.id) {
        return null;
      }
      // A quote without its price list cannot be honoured exactly; re-quote instead.
      if (!entry.pricing) {
        return null;
      }
      return entry;
    } catch (error: unknown) {
      logger.warn(`ingest quote cache read failed; re-expanding: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  /**
   * Re-price a cached quote without touching YouTube, for the x402 signed path (T3-P3): the
   * payment names its quote in extra.quote_id, and the binding check needs the price that
   * quote stands for. Same ownership rules as accept's readQuote; only a collection-less
   * quote (POST /v1/transcribe) qualifies. Null when unknown, expired, foreign or unreadable.
   */
  async peekQuote(
    principal: ProgrammaticPrincipal,
    quoteId: string
  ): Promise<{ quoteId: string; priceUsdMicros: number; billedMinutes: number; videosAccepted: number; snapshot: QuoteSnapshot } | null> {
    const redis = getRedisClient();
    if (!redis || !/^qt_[A-Za-z0-9]{24}$/.test(quoteId)) return null;
    try {
      const raw = await redis.get(quoteCacheKey(principal.keyId, quoteId));
      if (!raw) return null;
      const entry = JSON.parse(raw) as CachedQuote;
      const ownerMatches = entry.userId === principal.ownerUserId
        || (principal.authMode === 'x402' && entry.userId === null);
      if (entry.keyId !== principal.keyId || !ownerMatches || entry.channelId !== null || !entry.pricing) {
        return null;
      }
      const priced = this.price(entry.videos, new Set<string>(), entry.quality, entry.pricing);
      return {
        quoteId,
        priceUsdMicros: priced.priceUsdMicros,
        billedMinutes: priced.billedMinutes,
        videosAccepted: priced.lines.filter(l => !l.free).length,
        snapshot: entry,
      };
    } catch (error: unknown) {
      logger.warn(`ingest quote cache read failed: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  /** Whether this quote was already spent (its used marker is live). False when unknown or unreadable. */
  async isQuoteConsumed(principal: ProgrammaticPrincipal, quoteId: string): Promise<boolean> {
    const redis = getRedisClient();
    if (!redis || !/^qt_[A-Za-z0-9]{24}$/.test(quoteId)) return false;
    try {
      return (await redis.get(quoteUsedKey(principal.keyId, quoteId))) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Spend a quote (ruling R10): atomically move it into its used marker, so it can be
   * presented once. True only for the one call that spent it; false when it was already spent
   * or has expired. `claim` (the x402 payment id) owns the marker, for restoreQuote. The x402
   * signed path calls this BEFORE settle, right after it claims the nonce. Throws when Redis is
   * unavailable, so a payment is never bound to a quote whose single use cannot be enforced.
   */
  async consumeQuote(principal: ProgrammaticPrincipal, quoteId: string, claim: string = crypto.randomUUID()): Promise<boolean> {
    const redis = getRedisClient();
    if (!redis) {
      throw new Error('quote store unavailable');
    }
    if (!/^[A-Za-z0-9-]{1,64}$/.test(claim)) {
      throw new Error('quote claim must be an id');
    }
    return this.spendQuoteKeys(quoteCacheKey(principal.keyId, quoteId), quoteUsedKey(principal.keyId, quoteId), claim);
  }

  private spendQuoteKeys(cacheKey: string, usedKey: string, claim: string): Promise<boolean> {
    return spendQuote(cacheKey, usedKey, claim);
  }

  private restoreQuoteKeys(cacheKey: string, usedKey: string, claim: string): Promise<boolean> {
    return restoreSpentQuote(cacheKey, usedKey, claim);
  }

  /**
   * Undo consumeQuote after a DEFINITIVE refusal (settle refused: nothing moved), so the payer
   * can pay the same quote, at the same price, with a new nonce. True when the quote is back;
   * false when the marker is gone, expired or claimed by someone else (nothing changes then).
   * Never called for an unknown outcome or after a settle.
   */
  async restoreQuote(principal: ProgrammaticPrincipal, quoteId: string, claim: string): Promise<boolean> {
    return this.restoreQuoteKeys(quoteCacheKey(principal.keyId, quoteId), quoteUsedKey(principal.keyId, quoteId), claim);
  }

  /**
   * Charge for and start an ingest job. Order matters:
   *   1. same idempotencyKey -> the existing job, unchanged
   *   2. expansion from the quote cache, or a fresh expansion + price
   *   3. checkIngestBudget -> 402 with the quote (nothing persisted)
   *   4. ONE transaction: IngestJob + debitUsd + Video rows
   *   5. after commit: queue each video; any that fail to queue are failed + refunded
   */
  async accept(
    principal: ProgrammaticPrincipal,
    channel: Channel,
    input: AcceptInput,
    idempotencyKey?: string,
    // The x402 signed path passes the quote it read before spending it (T3-P3, R10).
    options: { quote?: QuoteSnapshot } = {}
  ): Promise<IngestJob> {
    if (channel.userId !== principal.ownerUserId) {
      throw problems.forbidden('This API key cannot ingest into that collection.');
    }

    if (idempotencyKey) {
      const prior = await IngestJob.findOne({ where: { userId: principal.ownerUserId, idempotencyKey } });
      if (prior) return prior;
    }

    const lim = limits();
    let expansion: CachedQuote | null = options.quote
      ? { ...options.quote }
      : input.quote_id ? await this.readQuote(principal, channel, input.quote_id) : null;
    if (!expansion) {
      const hasSources = Boolean(input.url || input.urls?.length || input.channel_url || input.channel_urls?.length);
      if (input.quote_id && !hasSources) {
        throw problems.badRequest('quote_id is unknown or has expired; resend the sources to re-quote.', [
          { field: 'quote_id', message: 'unknown or expired' },
        ]);
      }
      const { quality } = validateInput(input, lim);
      const expanded = await this.expandSources(input, lim);
      expansion = {
        keyId: principal.keyId,
        userId: principal.ownerUserId,
        channelId: channel.id,
        quality,
        language: input.language ?? null,
        videos: expanded.videos,
        rejected: expanded.rejected,
        // A fresh expansion (no usable quote) is priced at today's rates.
        pricing: loadPricingConfig(),
      };
    }

    // Price at the QUOTE's rates (or today's, for a fresh expansion), never the live rates
    // on a cache hit. Re-check what is already in the collection now, not at quote time:
    // those lines become free at their quoted charge, so the total can only go down, and a
    // duplicate row would violate videos_channel_youtube_unique. Refunds later use the
    // job's own rate (price / billed minutes), i.e. this same pricing basis.
    const existing = await this.existingInChannel(channel.id, expansion.videos.map(v => v.videoId));
    const priced = this.price(expansion.videos, existing, expansion.quality, expansion.pricing);
    const newVideos = expansion.videos.filter(v => !existing.has(v.videoId));
    const quoteBody = {
      quote_id: input.quote_id ?? null,
      price_usd: microsToUsdString(priced.priceUsdMicros),
      price_usd_micros: priced.priceUsdMicros,
      billed_minutes: priced.billedMinutes,
    };

    if (newVideos.length > 0) {
      const budget = await checkIngestBudget(principal, priced.priceUsdMicros);
      if (!budget.allowed) {
        throw budgetDenialProblem(budget, quoteBody);
      }
    }

    const transaction = await sequelize.transaction();
    let job: IngestJob;
    let microsDebited = 0;
    let createdVideoIds: string[] = [];
    try {
      job = await IngestJob.create({
        userId: principal.ownerUserId,
        channelId: channel.id,
        // Nothing new to process: settle immediately (all rejected -> failed,
        // all already in the collection -> completed).
        status: newVideos.length > 0 ? 'queued' : expansion.videos.length > 0 ? 'completed' : 'failed',
        quality: expansion.quality,
        language: expansion.language,
        videosRequested: expansion.videos.length + rejectedVideoCount(expansion.rejected),
        videosAccepted: newVideos.length,
        videosRejected: rejectedVideoCount(expansion.rejected),
        billedMinutes: priced.billedMinutes,
        priceUsdMicros: priced.priceUsdMicros,
        apiKeyId: attributedKeyId(principal),
        quoteId: input.quote_id ?? null,
        idempotencyKey: idempotencyKey ?? null,
        // RejectedSource is a superset of the model's {videoId, reason}: source-level
        // rejections carry {source, reason}. The column is JSONB, so both shapes store.
        rejected: expansion.rejected as unknown as IngestRejection[],
        error: newVideos.length > 0 ? null : expansion.videos.length > 0 ? null : 'No acceptable videos in the request.',
        completedAt: newVideos.length > 0 ? null : new Date(),
      }, { transaction });

      if (newVideos.length > 0) {
        const debit = await tokenTrackingService.debitUsd(
          principal.ownerUserId,
          priced.priceUsdMicros,
          `ingest:${job.id} (${priced.billedMinutes} min, ${expansion.quality})`,
          attributedKeyId(principal),
          job.id,
          transaction
        );
        microsDebited = debit.alreadyDebited ? 0 : debit.usdMicros;

        const rows = await Video.bulkCreate(newVideos.map(v => ({
          youtubeId: v.videoId,
          title: v.title,
          channelId: channel.id,
          status: 'active' as const,
          processingStatus: 'pending' as const,
          selectedForProcessing: true,
          processingProgress: 0,
          duration: `PT${v.durationSeconds}S`,
          durationSeconds: v.durationSeconds,
          publishedAt: v.publishedAt ? new Date(v.publishedAt) : undefined,
          ingestJobId: job.id,
          sourceYoutubeChannelId: v.sourceChannelId,
          sourceYoutubeChannelTitle: v.sourceChannelTitle,
          language: expansion!.language,
        })), { transaction, returning: true });
        createdVideoIds = rows.map(r => r.id);
      }

      await transaction.commit();
    } catch (error: unknown) {
      await transaction.rollback();
      if (error instanceof InsufficientBalanceError) {
        throw problems.insufficientBalance({
          requiredUsdMicros: error.requiredUsdMicros,
          balanceUsdMicros: error.balanceUsdMicros,
          paymentRequired: error.paymentRequired
        }, quoteBody);
      }
      if (error instanceof UniqueConstraintError && idempotencyKey) {
        // Lost a race on the same idempotency key: the partial UNIQUE index from 015
        // stopped the duplicate; return the winner's job.
        const winner = await IngestJob.findOne({ where: { userId: principal.ownerUserId, idempotencyKey } });
        if (winner) return winner;
      }
      throw error;
    }

    // From here the job, its debit and its Video rows are COMMITTED. Nothing below may
    // throw: a caller seeing an error would treat committed, charged work as rejected
    // (transcribe would even clean up its collection). Post-commit failures are logged and
    // the committed job is returned; the status sinks and a retry with the same
    // Idempotency-Key see the persisted state.
    try {
      if (microsDebited > 0) {
        await tokenTrackingService.broadcastBalanceUpdate(principal.ownerUserId);
        // Key spend counters are per key; a payer has none (F13).
        if (!isSynthesizedPrincipal(principal)) {
          await recordSpendInRedis(principal.keyId, microsDebited);
        }
      }

      if (createdVideoIds.length > 0) {
        await this.publishJobVideos(job.id, createdVideoIds);
      }
    } catch (postCommitError: unknown) {
      logger.error(
        `ingest job ${job.id}: post-commit step failed (job is committed and returned): ` +
        `${postCommitError instanceof Error ? postCommitError.message : postCommitError}`
      );
    }

    try {
      return (await IngestJob.findByPk(job.id)) || job;
    } catch (readError: unknown) {
      logger.warn(
        `ingest job ${job.id}: could not re-read the committed job; returning the in-memory copy: ` +
        `${readError instanceof Error ? readError.message : readError}`
      );
      return job;
    }
  }

  /**
   * Price the creator's selected channel rows (P3-R2, R3). Only pending or failed rows are
   * processable; a completed or in-flight row is listed as not processable, so a mis-click can't
   * pay twice. A NULL or 0 duration is re-fetched from YouTube first: still NULL bills the
   * 1-minute minimum (as /v1); live or upcoming is refused. Cached for the quote TTL.
   */
  async dashboardQuote(userId: string, channel: Channel, videoIds: string[]): Promise<DashboardQuote> {
    const requestedIds = distinctSorted(videoIds);
    const rows = requestedIds.length
      ? await Video.findAll({
        where: { id: requestedIds, channelId: channel.id },
        attributes: ['id', 'youtubeId', 'title', 'durationSeconds', 'processingStatus', 'processingStage'],
      })
      : [];
    const byId = new Map(rows.map(r => [r.id, r]));
    const notProcessable: DashboardQuote['not_processable'] = [];
    const candidates: Video[] = [];
    for (const id of requestedIds) {
      const row = byId.get(id);
      if (!row) {
        notProcessable.push({ video_id: id, title: null, reason: 'not_found' });
      } else if (row.processingStatus === 'completed') {
        notProcessable.push({ video_id: id, title: row.title, reason: 'completed' });
      } else if (row.processingStatus === 'processing' || row.processingStage === WAITING_CACHE_STAGE_NAME) {
        notProcessable.push({ video_id: id, title: row.title, reason: 'in_progress' });
      } else {
        candidates.push(row);
      }
    }

    const live = await this.refreshUnknownDurations(candidates);
    const processable = candidates.filter(row => {
      if (live.has(row.id)) {
        notProcessable.push({ video_id: row.id, title: row.title, reason: 'live' });
        return false;
      }
      return true;
    });

    const pricing = loadPricingConfig();
    const priced = priceIngest(
      processable.map(r => ({ youtubeId: r.id, durationSeconds: r.durationSeconds, alreadyInCollection: false })),
      DASHBOARD_QUALITY,
      pricing
    );
    const lim = limits();
    const entry: CachedDashboardQuote = {
      userId,
      channelId: channel.id,
      requestedIds,
      quality: DASHBOARD_QUALITY,
      pricing,
      priceUsdMicros: priced.priceUsdMicros,
      billedMinutes: priced.billedMinutes,
      videos: processable.map(r => ({ id: r.id, youtubeId: r.youtubeId, durationSeconds: r.durationSeconds ?? null })),
    };
    const quoteId = processable.length > 0 ? await this.cacheDashboardQuote(entry, lim.quoteTtlSeconds) : null;
    const { default: User } = await import('../../db/models/User');
    const owner = await User.findByPk(userId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
    const balance = owner?.balanceUsdMicros ?? 0;
    const lineById = new Map(priced.lines.map(l => [l.youtubeId, l]));
    return {
      quote_id: quoteId,
      quality: DASHBOARD_QUALITY,
      videos: processable.length,
      billed_minutes: priced.billedMinutes,
      price_usd_micros: priced.priceUsdMicros,
      price_usd: microsToUsdString(priced.priceUsdMicros),
      lines: processable.map(r => {
        const line = lineById.get(r.id);
        return {
          video_id: r.id,
          youtube_id: r.youtubeId,
          title: r.title,
          duration_seconds: r.durationSeconds ?? null,
          billed_minutes: line?.minutes ?? 1,
          price_usd: microsToUsdString(line?.usdMicros ?? 0),
        };
      }),
      not_processable: notProcessable,
      balance_usd: microsToUsdString(balance),
      balance_usd_micros: balance,
      sufficient_funds: owner?.subscriptionStatus !== 'payment_required' && balance >= priced.priceUsdMicros,
      expires_at: quoteId ? new Date(Date.now() + lim.quoteTtlSeconds * 1000).toISOString() : null,
    };
  }

  /**
   * Re-fetch the duration of rows that have none (NULL from the "basic" fallback import, or 0,
   * which YouTube reports for live and upcoming videos), and store what YouTube now says.
   * Returns the ids that are live or upcoming (still unprocessable). A row YouTube can't find
   * keeps NULL and bills the minimum. A YouTube outage is a 503: pricing a long video at the
   * minimum would under-quote it.
   */
  private async refreshUnknownDurations(rows: Video[]): Promise<Set<string>> {
    const live = new Set<string>();
    const unknown = rows.filter(r => r.durationSeconds === null || r.durationSeconds === undefined || r.durationSeconds === 0);
    if (unknown.length === 0) return live;
    let resolved: Awaited<ReturnType<typeof resolveVideos>>;
    try {
      resolved = await resolveVideos(unknown.map(r => r.youtubeId), { apiKey: config.youtube.apiKey });
    } catch (error: unknown) {
      if (error instanceof UrlResolveError && error.code === 'youtube_unavailable') {
        throw youtubeUnavailable('Could not read the video lengths from YouTube. Try again in a moment.');
      }
      throw error;
    }
    const byYoutubeId = new Map(resolved.videos.map(v => [v.videoId, v]));
    const liveYoutubeIds = new Set(resolved.rejected.filter(r => r.reason === 'live' || r.reason === 'upcoming').map(r => r.videoId));
    for (const row of unknown) {
      const found = byYoutubeId.get(row.youtubeId);
      if (liveYoutubeIds.has(row.youtubeId) || (found && found.durationSeconds === 0) || (!found && row.durationSeconds === 0)) {
        live.add(row.id);
        continue;
      }
      if (found && found.durationSeconds > 0) {
        await Video.update(
          { durationSeconds: found.durationSeconds, duration: `PT${found.durationSeconds}S` },
          { where: { id: row.id } }
        );
        row.durationSeconds = found.durationSeconds;
      }
    }
    return live;
  }

  private async cacheDashboardQuote(entry: CachedDashboardQuote, ttlSeconds: number): Promise<string | null> {
    const redis = getRedisClient();
    if (!redis) return null;
    const quoteId = newQuoteId();
    try {
      await redis.set(dashQuoteKey(entry.userId, quoteId), JSON.stringify(entry), 'EX', ttlSeconds);
      return quoteId;
    } catch (error: unknown) {
      logger.warn(`dashboard quote cache unavailable; returning quote_id null: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private async readDashboardQuote(userId: string, quoteId: string): Promise<CachedDashboardQuote | null> {
    const redis = getRedisClient();
    if (!redis || !/^qt_[A-Za-z0-9]{24}$/.test(quoteId)) return null;
    try {
      const raw = await redis.get(dashQuoteKey(userId, quoteId));
      if (!raw) return null;
      const entry = JSON.parse(raw) as CachedDashboardQuote;
      return entry.userId === userId && entry.pricing ? entry : null;
    } catch (error: unknown) {
      logger.warn(`dashboard quote cache read failed: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  /**
   * Charge for and start processing the creator's own rows, from a binding dashboard quote
   * (P3-R1, R2). In order:
   *   1. the quote must exist, belong to this user and channel, and name the same selection;
   *      every quoted row must still be pending or failed with the quoted duration. Otherwise
   *      DashboardQuoteConflict with a fresh quote, and nothing is charged;
   *   2. the quote is spent once (the /v1 Lua), so a double click can't charge twice;
   *   3. ONE transaction: IngestJob (no API key) + debitUsd of exactly the quoted amount + the
   *      rows linked to the job and claimed ('processing', stage 'queued'), guarded on their
   *      pending/failed status, so a second quote can't charge them again. A short balance
   *      gives the quote back and throws DashboardInsufficientBalance;
   *   4. after commit, publishJobVideos (queue failures are failed and refunded).
   * A reprocessed failed video is a new job and a new charge, as on /v1.
   */
  async acceptExisting(userId: string, channel: Channel, videoIds: string[], quoteId: string): Promise<IngestJob> {
    if (channel.userId !== userId) {
      throw problems.forbidden('That channel is not yours.');
    }
    const requestedIds = distinctSorted(videoIds);
    const fresh = async (message: string) => new DashboardQuoteConflict(await this.dashboardQuote(userId, channel, requestedIds), message);

    const entry = typeof quoteId === 'string' ? await this.readDashboardQuote(userId, quoteId) : null;
    if (!entry) {
      throw await fresh('The quote has expired. Review the new price.');
    }
    if (entry.channelId !== channel.id || entry.requestedIds.join(',') !== requestedIds.join(',')) {
      throw await fresh('The selection changed since the quote. Review the new price.');
    }
    if (entry.videos.length === 0 || entry.priceUsdMicros <= 0) {
      throw await fresh('Nothing in this selection can be processed.');
    }

    const quotedIds = entry.videos.map(v => v.id);
    const current = await Video.findAll({
      where: { id: quotedIds, channelId: channel.id },
      attributes: ['id', 'durationSeconds', 'processingStatus', 'processingStage'],
    });
    const currentById = new Map(current.map(r => [r.id, r]));
    const unchanged = entry.videos.every(v => {
      const row = currentById.get(v.id);
      return row
        && (PROCESSABLE_STATUSES as readonly string[]).includes(row.processingStatus)
        && row.processingStage !== WAITING_CACHE_STAGE_NAME
        && (row.durationSeconds ?? null) === v.durationSeconds;
    });
    if (!unchanged) {
      throw await fresh('Some videos changed since the quote. Review the new price.');
    }

    const claim = crypto.randomUUID();
    const cacheKey = dashQuoteKey(userId, quoteId);
    const usedKey = dashQuoteUsedKey(userId, quoteId);
    if (!(await this.spendQuoteKeys(cacheKey, usedKey, claim))) {
      throw await fresh('That quote was already used. Review the new price.');
    }
    const giveBack = async () => {
      try {
        await this.restoreQuoteKeys(cacheKey, usedKey, claim);
      } catch (restoreError: unknown) {
        logger.warn(`dashboard quote ${quoteId}: could not restore after a refusal: ${restoreError instanceof Error ? restoreError.message : restoreError}`);
      }
    };

    const transaction = await sequelize.transaction();
    let job: IngestJob;
    try {
      job = await IngestJob.create({
        userId,
        channelId: channel.id,
        status: 'queued',
        quality: entry.quality,
        language: null,
        videosRequested: entry.videos.length,
        videosAccepted: entry.videos.length,
        videosRejected: 0,
        billedMinutes: entry.billedMinutes,
        priceUsdMicros: entry.priceUsdMicros,
        apiKeyId: null,
        quoteId,
        rejected: [],
      }, { transaction });

      // The claim (#34 R20), before the debit and in its transaction: the rows stop being
      // processable ('processing', stage 'queued'). Another quote for the same video matches no
      // row here, rolls back without a debit and gets a fresh quote (409).
      const [linked] = await Video.update(
        {
          ingestJobId: job.id,
          processingStatus: 'processing',
          processingProgress: 0,
          processingError: null,
          processingStage: 'queued',
          processingLastUpdated: new Date(),
          selectedForProcessing: true,
        },
        {
          where: { id: quotedIds, channelId: channel.id, processingStatus: [...PROCESSABLE_STATUSES] },
          transaction,
        }
      );
      if (linked !== quotedIds.length) {
        throw new DashboardRowsMoved();
      }

      await tokenTrackingService.debitUsd(
        userId,
        entry.priceUsdMicros,
        `ingest:${job.id} (${entry.billedMinutes} min, ${entry.quality}, dashboard)`,
        null,
        job.id,
        transaction
      );
      await transaction.commit();
    } catch (error: unknown) {
      await transaction.rollback();
      await giveBack();
      if (error instanceof InsufficientBalanceError) {
        throw new DashboardInsufficientBalance(
          await this.dashboardQuote(userId, channel, requestedIds),
          error.requiredUsdMicros,
          error.balanceUsdMicros,
          error.paymentRequired
        );
      }
      if (error instanceof DashboardRowsMoved) {
        throw await fresh('Some videos started processing since the quote. Review the new price.');
      }
      throw error;
    }

    try {
      await tokenTrackingService.broadcastBalanceUpdate(userId);
    } catch (broadcastError: unknown) {
      logger.warn(`dashboard ingest ${job.id}: balance broadcast failed: ${broadcastError instanceof Error ? broadcastError.message : broadcastError}`);
    }
    await this.publishJobVideos(job.id, quotedIds);
    try {
      return (await IngestJob.findByPk(job.id)) || job;
    } catch {
      return job;
    }
  }

  /**
   * After a job's debit and rows are COMMITTED: mark it processing, then publish each video into
   * the existing pipeline; a video that cannot be queued is failed and refunded through
   * onVideoTerminal. Never throws (the caller's work is committed and charged). Shared by
   * accept() and acceptExisting().
   */
  private async publishJobVideos(jobId: string, videoIds: string[]): Promise<void> {
    // Cosmetic (queued -> processing); a failure here must not stop the videos from
    // being published, or committed, charged work would never run.
    try {
      await IngestJob.update({ status: 'processing' }, { where: { id: jobId, status: 'queued' } });
    } catch (statusError: unknown) {
      logger.warn(
        `ingest job ${jobId}: could not mark processing; publishing anyway: ` +
        `${statusError instanceof Error ? statusError.message : statusError}`
      );
    }
    for (const videoId of videoIds) {
      let queued = 0;
      let reason = 'not published';
      try {
        queued = await videoProcessorService.queueVideosForProcessing([videoId]);
      } catch (error: unknown) {
        reason = error instanceof Error ? error.message : String(error);
      }
      if (queued === 0) {
        logger.error(`ingest job ${jobId}: failed to queue video ${videoId}: ${reason}`);
        // The job is already committed and charged: never throw out of here, or the
        // caller would see an error for a job that exists. Refund failures are logged.
        try {
          await Video.update(
            { processingStatus: 'failed', processingError: `Failed to queue for processing: ${reason}` },
            { where: { id: videoId } }
          );
          await this.onVideoTerminal(videoId, 'failed', `Failed to queue for processing: ${reason}`);
        } catch (refundError: unknown) {
          logger.error(
            `ingest job ${jobId}: could not fail/refund unqueued video ${videoId}: ` +
            `${refundError instanceof Error ? refundError.message : refundError}`
          );
        }
      }
    }
  }

  /**
   * The job a previous request with this Idempotency-Key created, if any (owner-scoped,
   * like accept's own replay check). Lets POST /v1/transcribe replay without creating a
   * second collection.
   */
  async findByIdempotencyKey(principal: ProgrammaticPrincipal, idempotencyKey: string): Promise<IngestJob | null> {
    return IngestJob.findOne({ where: { userId: principal.ownerUserId, idempotencyKey } });
  }

  /**
   * Issue #34 R22: which attempt a FINAL failure report of a video belongs to. An ingest video's
   * attempt starts when its job is created (the debit and the claim commit with it), so a report
   * older than the job is from an earlier attempt ('stale': change nothing). A report without a
   * timestamp may still fail the row but is never refunded ('unattributed'). A video outside an
   * ingest job carries no charge: 'current'. Also returns the job read, which identifies the attempt:
   * the caller pins its failure write to it and hands it to onVideoTerminal.
   */
  async videoFailureAttempt(
    videoId: string,
    timestamp: unknown
  ): Promise<{ attempt: 'current' | 'stale' | 'unattributed'; ingestJobId: string | null }> {
    const video = await Video.findByPk(videoId, { attributes: ['id', 'ingestJobId'] });
    const ingestJobId = video?.ingestJobId ?? null;
    if (!ingestJobId) return { attempt: 'current', ingestJobId };
    if (!messageTime(timestamp)) return { attempt: 'unattributed', ingestJobId };
    const job = await IngestJob.findByPk(ingestJobId, { attributes: ['id', 'createdAt'] });
    return { attempt: job && isFromEarlierAttempt(timestamp, job.createdAt) ? 'stale' : 'current', ingestJobId };
  }

  /**
   * Status-sink hook: a video reached completed (memory import only) or failed (either
   * sink). No-op for videos that are not part of an ingest job. Under the job row lock it
   * (1) refunds a failed video exactly once and (2) RECOUNTS completed/failed from the
   * Video rows rather than incrementing, so a repeated report is harmless. For an ingest
   * video, processingStatus 'completed' is written ONLY by the memory import:
   * videoProcStatusSubscriber stores a transcriptor completion as 'processing' and never
   * overwrites an imported row. So the count of 'completed' rows is the count of
   * imported videos, and a job cannot settle before every import has finished.
   */
  async onVideoTerminal(
    videoId: string,
    status: 'completed' | 'failed',
    error?: string,
    // Issue #34 R22: refund false when the failure can't be tied to this attempt (no timestamp):
    // recount only. ingestJobId: the attempt the caller's failure write was pinned to; a job claimed
    // since then is never the one refunded.
    options: { refund?: boolean; ingestJobId?: string | null } = {}
  ): Promise<void> {
    const video = await Video.findByPk(videoId, { attributes: ['id', 'ingestJobId', 'durationSeconds'] });
    const ingestJobId = options.ingestJobId !== undefined ? options.ingestJobId : video?.ingestJobId;
    if (!video || !ingestJobId) return;

    const transaction = await sequelize.transaction();
    let refunded = false;
    let ownerUserId: string | null = null;
    try {
      const job = await IngestJob.findByPk(ingestJobId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!job) {
        await transaction.commit();
        return;
      }
      ownerUserId = job.userId;

      if (status === 'failed' && options.refund !== false) {
        const lineMicros = refundLineMicros(job, video.durationSeconds);
        if (lineMicros > 0) {
          const refund = await tokenTrackingService.refundIngest(job.userId, lineMicros, job.id, video.id, transaction);
          if (refund) {
            refunded = true;
            job.creditedUsdMicros = Number(job.creditedUsdMicros) + refund.usdMicros;
          }
        }
      }

      const [completed, failed] = await Promise.all([
        Video.count({ where: { ingestJobId: job.id, processingStatus: 'completed' }, transaction }),
        Video.count({ where: { ingestJobId: job.id, processingStatus: 'failed' }, transaction }),
      ]);
      job.videosCompleted = completed;
      job.videosFailed = failed;
      if (job.videosAccepted > 0 && completed + failed >= job.videosAccepted) {
        const settled: IngestJobStatus = failed === 0 ? 'completed' : completed === 0 ? 'failed' : 'partial';
        job.status = settled;
        job.completedAt = job.completedAt || new Date();
      }
      if (status === 'failed' && error && !job.error) {
        job.error = error.slice(0, 2000);
      }
      await job.save({ transaction });
      await transaction.commit();
    } catch (err: unknown) {
      await transaction.rollback();
      throw err;
    }

    if (refunded && ownerUserId) {
      await tokenTrackingService.broadcastBalanceUpdate(ownerUserId);
    }
  }

  /**
   * Each refunded video of a job, with why and how much (issue #25, D6), from its refund rows
   * and video rows. Nothing to read when nothing was credited.
   */
  async jobCredits(job: IngestJob): Promise<JobCredit[]> {
    if (!(Number(job.creditedUsdMicros) > 0)) return [];
    // Imported lazily, like the other reads here that only some callers need.
    const { default: TokenTransaction } = await import('../../db/models/TokenTransaction');
    const refunds = await TokenTransaction.findAll({
      where: { ingestJobId: job.id, transactionType: 'refund' },
      attributes: ['description', 'createdAt'],
      order: [['createdAt', 'ASC']],
    });
    const videoIds = refunds
      .map(r => r.description ?? '')
      .filter(d => d.startsWith(REFUND_DESCRIPTION_PREFIX))
      .map(d => d.slice(REFUND_DESCRIPTION_PREFIX.length));
    if (videoIds.length === 0) return [];
    const videos = await Video.findAll({
      where: { id: videoIds },
      attributes: ['id', 'youtubeId', 'durationSeconds', 'processingStatus', 'processingError', 'processingStage'],
    });
    const { STALE_IMPORT_MESSAGE_PREFIX, STALE_PROCESSING_MESSAGE_PREFIX } = await import('../transcription/staleVideoSweep');
    const timeoutPrefixes = [STALE_IMPORT_MESSAGE_PREFIX, STALE_PROCESSING_MESSAGE_PREFIX];
    return videoIds.map((id): JobCredit => {
      const video = videos.find(v => v.id === id);
      if (!video) {
        logger.warn(`ingest job ${job.id}: refunded video ${id} no longer exists; its credit is listed as unknown`);
        return { source_id: id, youtube_id: null, reason: 'unknown', detail: null, usd: null, usd_micros: null };
      }
      const micros = refundLineMicros(job, video.durationSeconds);
      // Refunded, then imported late (#19 R1): the refund stays, and the failure it paid for is gone.
      const completed = video.processingStatus === 'completed';
      return {
        source_id: video.id,
        youtube_id: video.youtubeId,
        reason: completed ? 'completed_after_refund' : creditReason(video.processingError, video.processingStage, timeoutPrefixes),
        detail: !completed && video.processingError ? video.processingError.slice(0, 200) : null,
        usd: microsToUsdString(micros),
        usd_micros: micros,
      };
    });
  }

  /** A job, only if it belongs to the principal's owner (P3's GET /v1/jobs/{id}). */
  async getJob(principal: ProgrammaticPrincipal, jobId: string): Promise<IngestJob | null> {
    const job = await IngestJob.findByPk(jobId);
    if (!job || job.userId !== principal.ownerUserId) return null;
    // A channel-scoped principal (a scoped key, or a collection token, T3) reads only the
    // jobs of collections it is scoped to, never the owner's other jobs.
    if (!principal.allChannels && !principal.allowedChannelIds.includes(job.channelId)) return null;
    return job;
  }
}

export const ingestJobService = new IngestJobService();

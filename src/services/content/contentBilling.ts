import crypto from 'crypto';
import sequelize from '../../config/db';
import { config } from '../../config/environment';
import { logger } from '../../config/logger';
import ContentSource from '../../db/models/ContentSource';
import TokenTransaction from '../../db/models/TokenTransaction';
import Upload from '../../db/models/Upload';
import User from '../../db/models/User';
import { InsufficientBalanceError, tokenTrackingService } from '../billing/tokenTrackingService';
import { getQuote, newQuoteId, putQuote, quoteTtlSeconds, restoreSpentQuote, spendQuote } from '../ingest/quoteStore';
import { loadPricingConfig, microsToUsdString, PricingConfig, priceIngest } from '../pricing/pricingService';
import { resolveVideos, UrlResolveError } from '../youtube/urlResolver';

/**
 * Widget content charging (Issue #34 P3-R13). Adding a YouTube video or a media file to a widget
 * transcribes it, so it is charged like dashboard ingest: a binding quote (standard quality), the
 * debit before the job is published, and one refund if that attempt fails. The duration comes from
 * YouTube server-side (never the client's) or, for media, from the probe at /api/uploads (refused
 * when unreadable, R6). Retrying a YouTube or media source is a new attempt and a new charge.
 * Documents and URLs are free, as are their retries.
 *
 * Each attempt is keyed content:<contentSourceId>:<quoteId> on its debit and its refund.
 */

const QUALITY = 'standard' as const;
const DOCUMENT_FORMATS = ['pdf', 'docx', 'doc', 'txt'];

export const CONTENT_UNREADABLE_MESSAGE = "We couldn't read this file's length. Try MP3, M4A, MP4 or MOV.";

export type ContentTarget = { kind: 'youtube'; youtubeVideoId: string } | { kind: 'upload'; gcsPath: string };

export interface ContentQuote {
  quote_id: string | null;
  free: boolean;
  duration_seconds: number | null;
  billed_minutes: number;
  price_usd_micros: number;
  price_usd: string;
  balance_usd_micros: number;
  sufficient_funds: boolean;
  expires_at: string | null;
}

interface CachedContentQuote {
  userId: string;
  widgetId: string;
  target: ContentTarget;
  durationSeconds: number;
  billedMinutes: number;
  priceUsdMicros: number;
  pricing: PricingConfig;
}

/** The content can't be priced or processed (live video, unknown length, not on YouTube). */
export class ContentNotPriceable extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ContentNotPriceable';
  }
}

export class ContentQuoteConflict extends Error {
  constructor(public readonly quote: ContentQuote, message: string) {
    super(message);
    this.name = 'ContentQuoteConflict';
  }
}

/** The source is not in the state this attempt expects (already being processed): 409, nothing charged. */
export class ContentAlreadyProcessing extends Error {
  constructor() {
    super('This content is already being processed.');
    this.name = 'ContentAlreadyProcessing';
  }
}

export class ContentInsufficientBalance extends Error {
  constructor(
    public readonly quote: ContentQuote,
    public readonly requiredUsdMicros: number,
    public readonly balanceUsdMicros: number,
    public readonly paymentRequired: boolean
  ) {
    super('insufficient balance');
    this.name = 'ContentInsufficientBalance';
  }
}

export function isDocumentFormat(format: string | null | undefined): boolean {
  return DOCUMENT_FORMATS.includes((format || '').toLowerCase().replace(/^\./, ''));
}

/** The paid target of an existing source, or null when it is free (a URL or a document). */
export function contentTarget(source: Pick<ContentSource, 'sourceType' | 'metadata'>): ContentTarget | null {
  const meta = (source.metadata || {}) as { youtubeVideoId?: string; gcsPath?: string; format?: string };
  if (source.sourceType === 'youtube' && meta.youtubeVideoId) return { kind: 'youtube', youtubeVideoId: meta.youtubeVideoId };
  if (source.sourceType === 'upload' && meta.gcsPath && !isDocumentFormat(meta.format)) return { kind: 'upload', gcsPath: meta.gcsPath };
  return null;
}

function quoteKey(userId: string, quoteId: string): string {
  return `dash:content-quote:${userId}:${quoteId}`;
}

function quoteUsedKey(userId: string, quoteId: string): string {
  return `dash:content-quote-used:${userId}:${quoteId}`;
}

function sameTarget(a: ContentTarget, b: ContentTarget): boolean {
  return a.kind === b.kind && (a.kind === 'youtube'
    ? a.youtubeVideoId === (b as { youtubeVideoId: string }).youtubeVideoId
    : a.gcsPath === (b as { gcsPath: string }).gcsPath);
}

/** The length in seconds, from YouTube (server-side) or the upload's probe. */
async function durationOf(userId: string, target: ContentTarget): Promise<number> {
  if (target.kind === 'youtube') {
    let resolved: Awaited<ReturnType<typeof resolveVideos>>;
    try {
      resolved = await resolveVideos([target.youtubeVideoId], { apiKey: config.youtube.apiKey });
    } catch (error: unknown) {
      if (error instanceof UrlResolveError && error.code === 'youtube_unavailable') {
        throw new ContentNotPriceable(503, 'Could not read the video length from YouTube. Try again in a moment.');
      }
      throw error;
    }
    const video = resolved.videos[0];
    if (video && video.durationSeconds > 0) return video.durationSeconds;
    const reason = resolved.rejected[0]?.reason;
    if (reason === 'live' || reason === 'upcoming' || (video && video.durationSeconds === 0)) {
      throw new ContentNotPriceable(400, 'This video is live or upcoming and cannot be transcribed yet.');
    }
    throw new ContentNotPriceable(400, reason === 'private' ? 'This video is private and cannot be transcribed.' : 'This video could not be found on YouTube.');
  }
  // Media: the caller's own upload of that file, probed at upload time (R6).
  const upload = await Upload.findOne({ where: { userId, filePath: target.gcsPath }, attributes: ['id', 'durationSeconds'] });
  if (!upload || !(typeof upload.durationSeconds === 'number' && upload.durationSeconds > 0)) {
    throw new ContentNotPriceable(422, CONTENT_UNREADABLE_MESSAGE);
  }
  return upload.durationSeconds;
}

async function wallet(userId: string): Promise<{ balance: number; paymentRequired: boolean }> {
  const user = await User.findByPk(userId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
  return { balance: user?.balanceUsdMicros ?? 0, paymentRequired: user?.subscriptionStatus === 'payment_required' };
}

/** A binding price for adding (or retrying) this content in this widget. Free targets are null. */
export async function quoteContent(userId: string, widgetId: string, target: ContentTarget | null): Promise<ContentQuote> {
  const { balance, paymentRequired } = await wallet(userId);
  if (!target) {
    return {
      quote_id: null, free: true, duration_seconds: null, billed_minutes: 0, price_usd_micros: 0, price_usd: '0.00',
      balance_usd_micros: balance, sufficient_funds: true, expires_at: null,
    };
  }
  const durationSeconds = await durationOf(userId, target);
  const pricing = loadPricingConfig();
  const priced = priceIngest([{ youtubeId: 'content', durationSeconds, alreadyInCollection: false }], QUALITY, pricing);
  const ttl = quoteTtlSeconds();
  const quoteId = newQuoteId();
  const entry: CachedContentQuote = {
    userId, widgetId, target, durationSeconds,
    billedMinutes: priced.billedMinutes, priceUsdMicros: priced.priceUsdMicros, pricing,
  };
  const stored = await putQuote(quoteKey(userId, quoteId), entry, ttl);
  return {
    quote_id: stored ? quoteId : null,
    free: false,
    duration_seconds: durationSeconds,
    billed_minutes: priced.billedMinutes,
    price_usd_micros: priced.priceUsdMicros,
    price_usd: microsToUsdString(priced.priceUsdMicros),
    balance_usd_micros: balance,
    sufficient_funds: !paymentRequired && balance >= priced.priceUsdMicros,
    expires_at: stored ? new Date(Date.now() + ttl * 1000).toISOString() : null,
  };
}

/**
 * Debit the quoted price for one attempt on this content source, before it is published, and claim
 * the source in the same transaction (R20/R21): the row is locked and must be in `expectedStatus`
 * ('pending' for a new source, 'failed' for a retry); it becomes this attempt (pending,
 * processing_started_at = now, metadata.currentAttemptKey = the key). Returns the attempt key.
 * Throws ContentQuoteConflict (fresh quote), ContentInsufficientBalance or ContentAlreadyProcessing;
 * nothing is charged or changed then.
 */
export async function chargeContentAttempt(
  userId: string,
  widgetId: string,
  contentSourceId: string,
  target: ContentTarget,
  quoteId: unknown,
  expectedStatus: 'pending' | 'failed' = 'pending'
): Promise<string> {
  const fresh = async (message: string) => new ContentQuoteConflict(await quoteContent(userId, widgetId, target), message);
  if (typeof quoteId !== 'string' || !/^qt_[A-Za-z0-9]{24}$/.test(quoteId)) {
    throw await fresh('Confirm the price before adding this.');
  }
  const entry = await getQuote<CachedContentQuote>(quoteKey(userId, quoteId));
  if (!entry || entry.userId !== userId || entry.widgetId !== widgetId || !sameTarget(entry.target, target)) {
    throw await fresh('The quote has expired. Review the new price.');
  }
  const claim = crypto.randomUUID();
  const cacheKey = quoteKey(userId, quoteId);
  const usedKey = quoteUsedKey(userId, quoteId);
  if (!(await spendQuote(cacheKey, usedKey, claim))) {
    throw await fresh('That quote was already used. Review the new price.');
  }
  const key = `content:${contentSourceId}:${quoteId}`;
  const transaction = await sequelize.transaction();
  try {
    const source = await ContentSource.findByPk(contentSourceId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!source || source.processingStatus !== expectedStatus) {
      throw new ContentAlreadyProcessing();
    }
    await tokenTrackingService.debitUsd(
      userId,
      entry.priceUsdMicros,
      `widget content ${contentSourceId} (${entry.billedMinutes} min, ${QUALITY})`,
      null,
      null,
      transaction,
      'ingest',
      key
    );
    await source.update({
      processingStatus: 'pending',
      processingProgress: 0,
      processingError: null,
      processingStage: null,
      processingStartedAt: new Date(),
      metadata: { ...source.metadata, currentAttemptKey: key },
    }, { transaction });
    await transaction.commit();
  } catch (error: unknown) {
    await transaction.rollback();
    await restoreSpentQuote(cacheKey, usedKey, claim).catch(() => undefined);
    if (error instanceof InsufficientBalanceError) {
      throw new ContentInsufficientBalance(
        await quoteContent(userId, widgetId, target),
        error.requiredUsdMicros,
        error.balanceUsdMicros,
        error.paymentRequired
      );
    }
    throw error;
  }
  await tokenTrackingService.broadcastBalanceUpdate(userId).catch(() => undefined);
  return key;
}

/**
 * Refund this content source's latest charged attempt, once. Called on every failed status (and
 * when publishing fails); a free or already-refunded source refunds nothing. Never throws.
 */
export async function refundContentAttempt(contentSourceId: string, reason: string, attemptKey: string | null | undefined): Promise<boolean> {
  try {
    // R22: exactly the attempt named by its key (metadata.currentAttemptKey), never "the latest".
    if (!attemptKey || !attemptKey.startsWith(`content:${contentSourceId}:`)) {
      logger.warn(`content source ${contentSourceId}: no attempt key, nothing refunded`);
      return false;
    }
    const debit = await TokenTransaction.findOne({ where: { transactionType: 'ingest', idempotencyKey: attemptKey } });
    if (!debit || !debit.idempotencyKey) return false;
    const usdMicros = Math.abs(debit.amountUsdMicros ?? 0);
    if (usdMicros <= 0) return false;
    const result = await tokenTrackingService.creditBalance(
      debit.userId,
      usdMicros,
      'refund',
      `Refund: widget content processing failed (${reason.slice(0, 120)})`,
      { idempotencyKey: debit.idempotencyKey }
    );
    if (!result.alreadyCredited) {
      logger.info(`content ${contentSourceId}: refunded ${usdMicros} USD micros for attempt ${debit.idempotencyKey}`);
    }
    return !result.alreadyCredited;
  } catch (error: unknown) {
    logger.error(`content ${contentSourceId}: refund failed: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

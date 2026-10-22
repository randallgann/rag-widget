import crypto from 'crypto';
import path from 'path';
import { Op, Transaction, WhereOptions } from 'sequelize';
import sequelize from '../../config/db';
import { logger } from '../../config/logger';
import TokenTransaction from '../../db/models/TokenTransaction';
import Upload from '../../db/models/Upload';
import User from '../../db/models/User';
import { InsufficientBalanceError, tokenTrackingService } from '../billing/tokenTrackingService';
import { getQuote, newQuoteId, putQuote, quoteTtlSeconds, restoreSpentQuote, spendQuote } from '../ingest/quoteStore';
import { IngestQuality, loadPricingConfig, microsToUsdString, PricingConfig, priceIngest } from '../pricing/pricingService';
import { DOCUMENT_FORMATS } from './uploadLimits';

/**
 * Media upload charging (Issue #34 P3-R6). A media upload is transcribed at the dashboard ingest
 * rate for its probed length: `fast` is standard, `accurate` is Whisper. The price is a binding
 * quote; processing debits it before anything is published, and a failed processing attempt is
 * refunded once. Documents (pdf, docx, txt) are never charged. A media upload whose length could
 * not be read is refused (it never gets a price).
 *
 * Each processing attempt has its own key, upload:<uploadId>:<quoteId>, on both its debit and
 * its refund (the ledger's unique (transaction_type, idempotency_key) index makes both once-only),
 * so reprocessing charges again and a repeated failure report refunds nothing more.
 */

// One list for what is a document (Issue #43): uploadLimits.
export { DOCUMENT_FORMATS };

export const UNREADABLE_DURATION_MESSAGE = "We couldn't read this file's length. Try MP3, M4A, MP4 or MOV.";

export type UploadModelType = 'fast' | 'accurate';

export interface UploadQuote {
  quote_id: string | null;
  free: boolean;
  quality: IngestQuality | null;
  duration_seconds: number | null;
  billed_minutes: number;
  price_usd_micros: number;
  price_usd: string;
  balance_usd_micros: number;
  sufficient_funds: boolean;
  expires_at: string | null;
}

interface CachedUploadQuote {
  userId: string;
  uploadId: string;
  quality: IngestQuality;
  durationSeconds: number;
  billedMinutes: number;
  priceUsdMicros: number;
  pricing: PricingConfig;
}

/** The length is unknown, so it can't be priced: processing is refused. */
export class UploadDurationUnreadable extends Error {
  constructor() {
    super(UNREADABLE_DURATION_MESSAGE);
    this.name = 'UploadDurationUnreadable';
  }
}

/** The quote is gone, spent or no longer true (model changed): show `quote`; nothing was charged. */
export class UploadQuoteConflict extends Error {
  constructor(public readonly quote: UploadQuote, message: string) {
    super(message);
    this.name = 'UploadQuoteConflict';
  }
}

export class UploadInsufficientBalance extends Error {
  constructor(
    public readonly quote: UploadQuote,
    public readonly requiredUsdMicros: number,
    public readonly balanceUsdMicros: number,
    public readonly paymentRequired: boolean
  ) {
    super('insufficient balance');
    this.name = 'UploadInsufficientBalance';
  }
}

export function isDocumentUpload(upload: Pick<Upload, 'format'>): boolean {
  return DOCUMENT_FORMATS.includes((upload.format || '').toLowerCase());
}

export function isDocumentFilename(filename: string): boolean {
  return DOCUMENT_FORMATS.includes(path.extname(filename).toLowerCase().replace('.', ''));
}

export function uploadQuality(modelType: unknown): IngestQuality {
  return modelType === 'accurate' ? 'whisper' : 'standard';
}

function uploadQuoteKey(userId: string, quoteId: string): string {
  return `dash:upload-quote:${userId}:${quoteId}`;
}

function uploadQuoteUsedKey(userId: string, quoteId: string): string {
  return `dash:upload-quote-used:${userId}:${quoteId}`;
}

function attemptKey(uploadId: string, quoteId: string): string {
  return `upload:${uploadId}:${quoteId}`;
}

async function wallet(userId: string): Promise<{ balance: number; paymentRequired: boolean }> {
  const user = await User.findByPk(userId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
  return { balance: user?.balanceUsdMicros ?? 0, paymentRequired: user?.subscriptionStatus === 'payment_required' };
}

/** Price processing this upload with the chosen model. Documents are free; an unreadable length throws. */
export async function quoteUpload(userId: string, upload: Upload, modelType: unknown): Promise<UploadQuote> {
  const { balance, paymentRequired } = await wallet(userId);
  if (isDocumentUpload(upload)) {
    return {
      quote_id: null, free: true, quality: null, duration_seconds: null, billed_minutes: 0,
      price_usd_micros: 0, price_usd: '0.00', balance_usd_micros: balance, sufficient_funds: true, expires_at: null,
    };
  }
  if (!(typeof upload.durationSeconds === 'number' && upload.durationSeconds > 0)) {
    throw new UploadDurationUnreadable();
  }
  const quality = uploadQuality(modelType);
  const pricing = loadPricingConfig();
  const priced = priceIngest([{ youtubeId: upload.id, durationSeconds: upload.durationSeconds, alreadyInCollection: false }], quality, pricing);
  const ttl = quoteTtlSeconds();
  const quoteId = newQuoteId();
  const entry: CachedUploadQuote = {
    userId, uploadId: upload.id, quality, durationSeconds: upload.durationSeconds,
    billedMinutes: priced.billedMinutes, priceUsdMicros: priced.priceUsdMicros, pricing,
  };
  const stored = await putQuote(uploadQuoteKey(userId, quoteId), entry, ttl);
  return {
    quote_id: stored ? quoteId : null,
    free: false,
    quality,
    duration_seconds: upload.durationSeconds,
    billed_minutes: priced.billedMinutes,
    price_usd_micros: priced.priceUsdMicros,
    price_usd: microsToUsdString(priced.priceUsdMicros),
    balance_usd_micros: balance,
    sufficient_funds: !paymentRequired && balance >= priced.priceUsdMicros,
    expires_at: stored ? new Date(Date.now() + ttl * 1000).toISOString() : null,
  };
}

/**
 * Debit exactly the quoted price for this processing attempt, before it is published. Returns the
 * attempt key. Throws UploadQuoteConflict (fresh quote) or UploadInsufficientBalance; nothing is
 * charged then. With `transaction` (R20b: the caller's, holding the upload row lock and the claim)
 * the debit commits or rolls back with the claim; without one it runs in its own.
 */
export async function chargeUploadAttempt(
  userId: string,
  upload: Upload,
  modelType: unknown,
  quoteId: unknown,
  outerTransaction?: Transaction
): Promise<string> {
  const fresh = async (message: string) => new UploadQuoteConflict(await quoteUpload(userId, upload, modelType), message);
  if (typeof quoteId !== 'string' || !/^qt_[A-Za-z0-9]{24}$/.test(quoteId)) {
    throw await fresh('Confirm the price before processing.');
  }
  const entry = await getQuote<CachedUploadQuote>(uploadQuoteKey(userId, quoteId));
  if (!entry || entry.userId !== userId || entry.uploadId !== upload.id) {
    throw await fresh('The quote has expired. Review the new price.');
  }
  if (entry.quality !== uploadQuality(modelType) || entry.durationSeconds !== upload.durationSeconds) {
    throw await fresh('The model changed since the quote. Review the new price.');
  }

  const claim = crypto.randomUUID();
  const cacheKey = uploadQuoteKey(userId, quoteId);
  const usedKey = uploadQuoteUsedKey(userId, quoteId);
  if (!(await spendQuote(cacheKey, usedKey, claim))) {
    throw await fresh('That quote was already used. Review the new price.');
  }

  const key = attemptKey(upload.id, quoteId);
  const transaction = outerTransaction ?? await sequelize.transaction();
  try {
    await tokenTrackingService.debitUsd(
      userId,
      entry.priceUsdMicros,
      `upload:${upload.id} (${entry.billedMinutes} min, ${entry.quality})`,
      null,
      null,
      transaction,
      'ingest',
      key
    );
    if (!outerTransaction) await transaction.commit();
  } catch (error: unknown) {
    if (!outerTransaction) await transaction.rollback();
    await restoreSpentQuote(cacheKey, usedKey, claim).catch(() => undefined);
    if (error instanceof InsufficientBalanceError) {
      throw new UploadInsufficientBalance(
        await quoteUpload(userId, upload, modelType),
        error.requiredUsdMicros,
        error.balanceUsdMicros,
        error.paymentRequired
      );
    }
    throw error;
  }
  if (!outerTransaction) {
    await tokenTrackingService.broadcastBalanceUpdate(userId).catch(() => undefined);
  }
  return key;
}

/**
 * Refund the upload's latest charged processing attempt, once. Called on every failed terminal
 * status (and when publishing fails). A document, an unpaid upload, or an attempt already refunded
 * refunds nothing. Never throws: a status sink must not fail on it.
 */
export async function refundUploadAttempt(
  uploadId: string,
  reason: string,
  attemptKey?: string | null,
  attemptStartedAt?: Date | null
): Promise<boolean> {
  try {
    // R22: exactly the attempt that failed. Its key when the caller has it; else the first debit
    // at or after that attempt's processing_started_at (the claim stamps it under the row lock
    // before debiting, so earlier attempts' debits are older and later ones come after it). The
    // start is the one the caller read with the failure, never re-read: a retry claimed since then
    // must not redirect the refund to itself. Never guessed.
    let where: WhereOptions;
    if (attemptKey) {
      if (!attemptKey.startsWith(`upload:${uploadId}:`)) return false;
      where = { transactionType: 'ingest', idempotencyKey: attemptKey };
    } else {
      const startedAt = attemptStartedAt !== undefined
        ? attemptStartedAt
        : (await Upload.findByPk(uploadId, { attributes: ['id', 'processingStartedAt'] }))?.processingStartedAt;
      if (!startedAt) {
        logger.warn(`upload ${uploadId}: no attempt start recorded, nothing refunded`);
        return false;
      }
      where = {
        transactionType: 'ingest',
        idempotencyKey: { [Op.like]: `upload:${uploadId}:%` },
        createdAt: { [Op.gte]: startedAt },
      };
    }
    const debit = await TokenTransaction.findOne({ where, order: [['createdAt', 'ASC']] });
    if (!debit || !debit.idempotencyKey) return false;
    const usdMicros = Math.abs(debit.amountUsdMicros ?? 0);
    if (usdMicros <= 0) return false;
    const result = await tokenTrackingService.creditBalance(
      debit.userId,
      usdMicros,
      'refund',
      `Refund: upload processing failed (${reason.slice(0, 120)})`,
      { idempotencyKey: debit.idempotencyKey }
    );
    if (!result.alreadyCredited) {
      logger.info(`upload ${uploadId}: refunded ${usdMicros} USD micros for attempt ${debit.idempotencyKey}`);
    }
    return !result.alreadyCredited;
  } catch (error: unknown) {
    logger.error(`upload ${uploadId}: refund failed: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

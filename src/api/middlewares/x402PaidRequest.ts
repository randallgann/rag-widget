import { Request, Response, NextFunction } from 'express';
import { UniqueConstraintError } from 'sequelize';
import { encodePaymentResponseHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements, SettleResponse } from '@x402/core/types';
import sequelize from '../../config/db';
import { logger } from '../../config/logger';
import { getRedisClient } from '../../config/redis';
import { X402Config } from '../../config/x402';
import Channel from '../../db/models/Channel';
import IngestJob from '../../db/models/IngestJob';
import Video from '../../db/models/Video';
import X402Payment from '../../db/models/X402Payment';
import { ProblemError, problems, sendProblem } from './problemDetails';
import { Eligible, priceQuery, priceSearch, sendPaymentRequired, unavailable, X402_QUOTE_PRINCIPAL } from './x402Payment';
import { mapJob } from '../controllers/v1/mappers';
import { microsToUsdString } from '../../services/pricing/pricingService';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';
import { ensurePayerUser } from '../../services/x402/payerIdentity';
import { x402Ledger } from '../../services/x402/x402Ledger';
import { touchAccess } from '../../services/x402/collectionAccess';
import {
  classifyVerifyFailure,
  classifySettleRefusal,
  logPaymentFailure,
  nonceOf,
  SettleClassification,
} from '../../services/x402/x402Outcomes';
import type { ProgrammaticPrincipal } from '../../types/programmaticApi';
import type { QuoteSnapshot } from '../../services/ingest/ingestJobService';
import type { PreparedSearch } from '../../services/search/searchService';
import type { SearchRestriction } from '../../services/search/houseCollections';

/**
 * The paid half of the x402 rail (T3-P3, T3_BASELINE.md section 10), in this order and no
 * other. Money moves only at step 6, and nothing is created unless it moved:
 *
 *   0. decode PAYMENT-SIGNATURE; it must carry an EIP-3009 nonce and payer (else 400)
 *   1. replay guard: a nonce already on file -> 409 with that payment's facts, before any
 *      facilitator call. Never 402: a 402 makes the client sign a NEW nonce (a second charge).
 *   2. binding (R10): the signed requirements must equal ours, rebuilt from the price of the
 *      quote the payment names (transcribe) or the flat fee (query) -> else a fresh 402
 *   3. verify: invalid -> fresh 402; the facilitator failing -> 503 (Retry-After 30); the
 *      payer is the address the facilitator recovered, and must be authorization.from
 *   4. the payer's shadow user (P1 ensurePayerUser) and principal (R1)
 *   5. cheap pre-validation BEFORE settle: the body; for a query the payer must own the
 *      collection (403) unless it is PUBLIC (TC1; then session_id is refused, 400), and it must
 *      hold a completed video (409); the quote store must be up. A search (TC3) is the same
 *      check on its house collection, after its body and filters (400); a filter that matches
 *      nothing answers 200 answer:null here, before the nonce is claimed: nothing is charged
 *   -- the nonce is CLAIMED: a `verified` ledger row (UNIQUE (network, nonce)). A concurrent
 *      copy of the same payment loses the insert and gets 409, so one nonce is never settled
 *      twice. Then the QUOTE is spent (atomic consumeQuote): a second payment for the same
 *      quote, under any nonce, gets 409, so one quote is never settled twice either.
 *   6. settle (the SDK retries settlement_pending once, inside): refused -> ledger failed +
 *      the quote restored (same price and expiry, a new nonce may pay it) + fresh 402 with
 *      PAYMENT-RESPONSE success:false; unknown -> ledger unknown + 502 with the facts (R8),
 *      the quote stays spent. Nothing is created in either case.
 *   7. settled -> ONE transaction: ledger settled + creditUsd to the shadow wallet (R2).
 *      From here the money is the payer's wallet credit whatever happens next.
 *   8. the existing code: createCollectionRow + ingestJobService.accept (idempotency key =
 *      the nonce, built from the quote snapshot read before it was spent), or
 *      v1QueryService.query (flat fee; a search through searchService.runSearch), both debiting that credit. A failure
 *      here -> ledger credited + 500 with credited_usd. NEVER a 402 after settle.
 *   9. PAYMENT-RESPONSE + 202 (job + collection_token + payment) / 200 (answer + payment).
 */

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const RETRY_AFTER_SECONDS = 30;

interface Context {
  config: X402Config;
  eligible: Eligible;
  signature: string;
}

interface Bound {
  requirements: PaymentRequirements;
  priceUsdMicros: number;
  quoteId: string | null;
  /** The cached quote as read before it is spent: accept() builds the job from it (R10). */
  snapshot: QuoteSnapshot | null;
}

function payerPrincipalFor(userId: string): ProgrammaticPrincipal {
  return {
    authMode: 'x402',
    keyId: 'x402',
    publicKeyId: 'x402',
    ownerUserId: userId,
    scopes: ['read', 'write', 'query'],
    allChannels: true,
    allowedChannelIds: [],
    rateLimitPerMinute: 30,
    budgetUsdMicrosPeriod: null,
  };
}

/**
 * The signed EIP-3009 window (unix seconds as decimal strings), kept on the ledger row so
 * reconciliation can tell "may still settle" from "can no longer settle" (R16). Only these
 * two numbers: never the signature or any other authorization field.
 */
function authorizationWindow(payload: PaymentPayload): { valid_after: string; valid_before: string } | null {
  const auth = (payload.payload as { authorization?: { validAfter?: unknown; validBefore?: unknown } } | undefined)?.authorization;
  const after = String(auth?.validAfter ?? '');
  const before = String(auth?.validBefore ?? '');
  return /^\d{1,12}$/.test(after) && /^\d{1,12}$/.test(before) ? { valid_after: after, valid_before: before } : null;
}

function authorizationFrom(payload: PaymentPayload): string | null {
  const from = (payload.payload as { authorization?: { from?: unknown } } | undefined)?.authorization?.from;
  return typeof from === 'string' && ADDRESS.test(from) ? from : null;
}

/** Which requirement field differs, for the 402's error text (never a value). */
function mismatchedField(ours: PaymentRequirements, accepted: unknown): string {
  const a = (accepted ?? {}) as Record<string, unknown>;
  for (const field of ['network', 'scheme', 'asset', 'payTo', 'amount', 'maxTimeoutSeconds'] as const) {
    if (String(a[field] ?? '').toLowerCase() !== String(ours[field]).toLowerCase()) return field;
  }
  return 'extra';
}

function sendQuoteSpent(res: Response, quoteId: string): void {
  sendProblem(res, new ProblemError({
    status: 409,
    title: 'Conflict',
    detail: 'This quote was already paid for; request a new quote.',
    typeSlug: 'x402-quote-replay',
    extensions: { quote_id: quoteId },
  }));
}

function paymentFacts(row: Pick<X402Payment, 'id' | 'status' | 'txHash' | 'nonce' | 'payTo' | 'amountAtomic'>): Record<string, unknown> {
  // payment_status, not status: problem+json's own `status` member is the HTTP code.
  return {
    payment_id: row.id,
    payment_status: row.status,
    ...(row.txHash ? { tx_hash: row.txHash } : {}),
    authorization_nonce: row.nonce,
    pay_to: row.payTo,
    amount_atomic: String(row.amountAtomic),
  };
}

async function sendReplay(res: Response, row: X402Payment): Promise<void> {
  const facts = paymentFacts(row);
  if (row.ingestJobId) {
    facts.job_id = row.ingestJobId;
    const job = await IngestJob.findByPk(row.ingestJobId, { attributes: ['id', 'channelId'] }).catch(() => null);
    if (job) facts.collection_id = job.channelId;
  }
  sendProblem(res, new ProblemError({
    status: 409,
    title: 'Conflict',
    detail: 'This payment authorization was already presented.',
    typeSlug: 'x402-replay',
    extensions: facts,
  }));
}

/** Step 2: rebuild our requirements for what this payment claims to pay for, and match. */
async function bind(req: Request, ctx: Context, payload: PaymentPayload): Promise<Bound | { failed: string } | { spentQuote: string }> {
  const protocol = await import('../../services/x402/x402Protocol');
  const acceptedExtra = ((payload.accepted ?? {}) as { extra?: Record<string, unknown> }).extra ?? {};
  let priceUsdMicros: number;
  let quoteId: string | null = null;
  let snapshot: QuoteSnapshot | null = null;
  if (ctx.eligible.kind === 'transcribe') {
    const presented = acceptedExtra.quote_id;
    if (typeof presented !== 'string') return { failed: 'extra.quote_id is missing' };
    const { ingestJobService } = await import('../../services/ingest/ingestJobService');
    const quotePrincipal = { ...X402_QUOTE_PRINCIPAL, allowedChannelIds: [] };
    const quote = await ingestJobService.peekQuote(quotePrincipal, presented);
    if (!quote) {
      // A spent quote is a replay (409, R10); an unknown or expired one gets a fresh 402.
      if (await ingestJobService.isQuoteConsumed(quotePrincipal, presented)) return { spentQuote: presented };
      return { failed: 'the quote is unknown or has expired; pay the new quote' };
    }
    priceUsdMicros = quote.priceUsdMicros;
    quoteId = quote.quoteId;
    snapshot = quote.snapshot;
  } else if (ctx.eligible.kind === 'search') {
    priceUsdMicros = (await priceSearch(ctx.eligible.slug)).priceUsdMicros;
  } else {
    priceUsdMicros = (await priceQuery(ctx.eligible.collectionId)).priceUsdMicros;
  }
  const expires = acceptedExtra.quote_expires_at;
  const requirements = await protocol.buildRequirements({
    priceUsdMicros,
    quoteId,
    // Informational (unsigned); echoed only when it is a timestamp, so the match stays exact.
    quoteExpiresAt: quoteId && typeof expires === 'string' && expires.length <= 40 && !Number.isNaN(Date.parse(expires)) ? expires : null,
  }, ctx.config);
  const matched = await protocol.findMatching([requirements], payload, ctx.config);
  if (!matched) return { failed: `${mismatchedField(requirements, payload.accepted)} does not match the price` };
  return { requirements, priceUsdMicros, quoteId, snapshot };
}

function logLine(ctx: Context, requirements: PaymentRequirements | null, payload: PaymentPayload, resource: string) {
  return {
    network: ctx.config.network,
    resource,
    payTo: ctx.config.payTo,
    amountAtomic: requirements?.amount ?? null,
    paymentPayload: payload,
  };
}

export async function handleSignedPayment(req: Request, res: Response, _next: NextFunction, ctx: Context): Promise<void> {
  const { config, eligible, signature } = ctx;
  const protocol = await import('../../services/x402/x402Protocol');
  const resource = `${config.publicOrigin}${req.originalUrl}`;

  // 0. Decode.
  const payload = protocol.decodeSignature(signature);
  if (!payload) {
    return sendProblem(res, problems.badRequest('PAYMENT-SIGNATURE is not a valid x402 payment.'));
  }
  const nonce = nonceOf(payload);
  const from = authorizationFrom(payload);
  if (!nonce || !from) {
    return sendProblem(res, problems.badRequest('PAYMENT-SIGNATURE carries no EIP-3009 authorization (nonce and payer).'));
  }

  // 1. Replay guard: before any facilitator call.
  const prior = await x402Ledger.findByNonce(config.network, nonce);
  if (prior) {
    return sendReplay(res, prior);
  }

  // 2. Binding.
  const bound = await bind(req, ctx, payload);
  if ('spentQuote' in bound) {
    return sendQuoteSpent(res, bound.spentQuote);
  }
  if ('failed' in bound) {
    logPaymentFailure({ event: 'x402-verify-failed', cause: 'buyer', category: 'binding', ...logLine(ctx, null, payload, resource), payer: from });
    return sendPaymentRequired(req, res, config, eligible, `Payment does not match: ${bound.failed}.`);
  }
  const { requirements, priceUsdMicros, quoteId, snapshot } = bound;
  req.x402 = { requirements, payload, quote: null, resourceUrl: resource };

  // 3. Verify.
  const verified = (await protocol.verify(payload, requirements, config, signature)).classification;
  if (verified.answer === 'invalid') {
    logPaymentFailure({
      event: 'x402-verify-failed', ...classifyVerifyFailure(verified), ...logLine(ctx, requirements, payload, resource),
      payer: verified.payer ?? from, httpStatus: verified.httpStatus, reason: verified.reason,
    });
    return sendPaymentRequired(req, res, config, eligible, `Payment was not accepted: ${verified.reason ?? 'invalid'}.`);
  }
  if (verified.answer !== 'valid') {
    logPaymentFailure({
      event: 'x402-verify-failed', ...classifyVerifyFailure(verified), ...logLine(ctx, requirements, payload, resource),
      payer: from, httpStatus: verified.httpStatus, reason: verified.reason,
    });
    return sendProblem(res, unavailable('payment facilitator unavailable; nothing was charged', RETRY_AFTER_SECONDS));
  }
  if (!verified.payer) {
    // The facilitator verified but did not say whom it recovered: the payer cannot be confirmed.
    logPaymentFailure({ event: 'x402-verify-failed', cause: 'facilitator', category: 'no-payer', ...logLine(ctx, requirements, payload, resource), payer: from });
    return sendProblem(res, unavailable('payment facilitator did not identify the payer; nothing was charged', RETRY_AFTER_SECONDS));
  }
  if (verified.payer.toLowerCase() !== from.toLowerCase()) {
    logPaymentFailure({ event: 'x402-verify-failed', cause: 'buyer', category: 'payer-mismatch', ...logLine(ctx, requirements, payload, resource), payer: from });
    return sendPaymentRequired(req, res, config, eligible, 'Payment was not accepted: the signer is not authorization.from.');
  }

  // 4. Payer.
  const payerUser = await ensurePayerUser(config.network, verified.payer);
  const payer = payerPrincipalFor(payerUser.id);

  // 5. Pre-validation, before any money moves.
  const controller = await import('../controllers/v1/v1CollectionController');
  let title = '';
  let query: { query: string; session_id?: string } | null = null;
  let collection: Channel | null = null;
  let search: { prepared: PreparedSearch; restriction: SearchRestriction | null } | null = null;
  try {
    if (eligible.kind === 'transcribe') {
      title = controller.transcribeTitle((req.body ?? {}) as Record<string, unknown>);
      if (!getRedisClient()) throw unavailable('quote store unavailable; nothing was charged', RETRY_AFTER_SECONDS);
    } else if (eligible.kind === 'search') {
      const searchService = await import('../../services/search/searchService');
      const prepared = await searchService.prepareSearch(eligible.slug, req.body);
      collection = prepared.collection;
      if (collection.userId !== payerUser.id && collection.visibility !== 'public') {
        throw problems.forbidden('This search is not public yet.');
      }
      const ready = await Video.count({ where: { channelId: collection.id, processingStatus: 'completed' } });
      if (ready === 0) throw problems.conflict('The collection is not ready: it has no completed video yet.');
      const restriction = await searchService.resolveSearch(prepared);
      if (searchService.isEmptyMatch(restriction)) {
        // Nothing to ask: answered before the nonce is claimed or anything settles.
        res.status(200).json(searchService.emptySearchResult());
        return;
      }
      search = { prepared, restriction };
    } else {
      query = controller.validateCollectionQueryBody(req.body);
      collection = await Channel.findOne({ where: { id: eligible.collectionId } });
      if (!collection || collection.kind !== 'collection') throw problems.notFound(`Collection '${eligible.collectionId}' does not exist.`);
      if (collection.userId !== payerUser.id && collection.visibility !== 'public') {
        throw problems.forbidden('This collection is not owned by the paying address.');
      }
      const { refusePublicSession } = await import('../../services/v1/publicCollection');
      refusePublicSession(collection, query.session_id);
      const ready = await Video.count({ where: { channelId: collection.id, processingStatus: 'completed' } });
      if (ready === 0) throw problems.conflict('The collection is not ready: it has no completed video yet.');
    }
  } catch (error: unknown) {
    if (error instanceof ProblemError) return sendProblem(res, error);
    throw error;
  }

  // Claim the nonce: one payment row per (network, nonce), before settle.
  let payment: X402Payment;
  try {
    payment = await x402Ledger.recordVerified({
      payerUserId: payerUser.id,
      network: config.network,
      payerAddress: verified.payer,
      asset: requirements.asset,
      amountAtomic: requirements.amount,
      payTo: requirements.payTo,
      resource,
      quoteId,
      nonce,
      rawRequirements: { ...(requirements as unknown as Record<string, unknown>), authorization_window: authorizationWindow(payload) },
    });
  } catch (error: unknown) {
    if (error instanceof UniqueConstraintError) {
      const winner = await x402Ledger.findByNonce(config.network, nonce);
      if (winner) return sendReplay(res, winner);
    }
    logger.error(`x402: could not record a verified payment: ${error instanceof Error ? error.name : 'error'}`);
    return sendProblem(res, unavailable('payment ledger unavailable; nothing was charged', RETRY_AFTER_SECONDS));
  }

  // Spend the quote in the same pre-settle step (R10): exactly one payment can ever settle a
  // quote, whatever its nonce. A spent quote -> 409; no quote store -> 503; nothing moved.
  if (quoteId) {
    const { ingestJobService } = await import('../../services/ingest/ingestJobService');
    let spent: boolean;
    try {
      spent = await ingestJobService.consumeQuote(payer, quoteId, payment.id);
    } catch {
      await x402Ledger.markFailed(payment.id, 'quote store unavailable before settle').catch(() => false);
      return sendProblem(res, unavailable('quote store unavailable; nothing was charged', RETRY_AFTER_SECONDS));
    }
    if (!spent) {
      await x402Ledger.markFailed(payment.id, 'quote already paid for').catch(() => false);
      return sendQuoteSpent(res, quoteId);
    }
  }

  // 6. Settle: money moves here.
  const settled = await protocol.settle(payload, requirements, config, signature);
  const outcome: SettleClassification = settled.classification;
  if (outcome.kind === 'refused') {
    await x402Ledger.markFailed(payment.id, outcome.reason).catch(() => false);
    if (quoteId) {
      // Definitive refusal, nothing moved: the quote is the payer's again, same price and
      // expiry, for a new nonce (R10 addendum). This nonce stays claimed (failed): its replay
      // is still 409. A restore failure leaves the quote spent, which is the safe side.
      const { ingestJobService } = await import('../../services/ingest/ingestJobService');
      await ingestJobService.restoreQuote(payer, quoteId, payment.id).catch(() => {
        logger.warn(`x402: quote ${quoteId} could not be restored after a refused settle`);
      });
    }
    logPaymentFailure({
      event: 'x402-settle-failed', ...classifySettleRefusal(outcome), ...logLine(ctx, requirements, payload, resource),
      payer: verified.payer, httpStatus: outcome.httpStatus, reason: outcome.reason,
    });
    const response: SettleResponse = { success: false, errorReason: outcome.reason, transaction: '', network: config.network as SettleResponse['network'] };
    return sendPaymentRequired(req, res, config, eligible, `Payment was refused: ${outcome.reason}. Nothing was charged.`, {
      'PAYMENT-RESPONSE': encodePaymentResponseHeader(response),
    });
  }
  if (outcome.kind === 'unknown') {
    await x402Ledger.markUnknown(payment.id, { txHash: outcome.transaction, error: outcome.reason }).catch(() => false);
    logPaymentFailure({
      event: 'x402-settle-unknown', cause: 'facilitator', category: 'settle-unknown', ...logLine(ctx, requirements, payload, resource),
      payer: verified.payer, httpStatus: outcome.httpStatus, reason: outcome.reason, transaction: outcome.transaction,
    });
    return sendProblem(res, new ProblemError({
      status: 502,
      title: 'Bad gateway',
      detail: 'Settlement result unknown; do not pay again.',
      typeSlug: 'x402-settle-unknown',
      extensions: {
        ...paymentFacts({ ...payment.get(), status: 'unknown', txHash: outcome.transaction }),
        check: 'Look up the transaction (or the nonce on the USDC contract) before paying again; presenting the same PAYMENT-SIGNATURE again is safe.',
      },
    }));
  }

  // 7. Ledger settled + credit, in one transaction.
  const txHash = outcome.transaction;
  try {
    await sequelize.transaction(async (t) => {
      if (!(await x402Ledger.markSettled(payment.id, txHash, t))) {
        throw new Error('x402 payment was not in the verified state');
      }
      await tokenTrackingService.creditUsd(payerUser.id, priceUsdMicros, `x402:${payment.id}`, payment.id, t);
    });
  } catch (error: unknown) {
    // The money moved but is not recorded as credit. Mark the row unknown (with the hash) so
    // reconciliation (src/scripts/x402-reconcile-credit.ts) can credit it, and say so.
    await x402Ledger.markUnknown(payment.id, { txHash, error: 'settled; ledger or credit failed' }).catch(() => false);
    logPaymentFailure({
      event: 'x402-ledger-failed', cause: 'ours', category: 'credit-failed', ...logLine(ctx, requirements, payload, resource),
      payer: verified.payer, transaction: txHash,
    });
    logger.error(`x402: payment ${payment.id} settled but could not be credited: ${error instanceof Error ? error.name : 'error'}`);
    return sendProblem(res, new ProblemError({
      status: 500,
      title: 'Internal server error',
      detail: 'Payment settled but could not be recorded; do not pay again. It will be reconciled.',
      typeSlug: 'x402-unrecorded',
      extensions: { ...paymentFacts({ ...payment.get(), status: 'unknown', txHash }) },
    }));
  }

  const paymentBody = { id: payment.id, network: config.network, tx_hash: txHash, amount_atomic: requirements.amount, payer: verified.payer };
  const paymentResponse = settled.outcome && 'result' in settled.outcome ? settled.outcome.result : null;
  const credited = () => sendProblem(res, new ProblemError({
    status: 500,
    title: 'Internal server error',
    detail: 'Payment settled but the request could not be completed; the amount is credited to your wallet.',
    typeSlug: 'x402-credited',
    extensions: { payment_id: payment.id, tx_hash: txHash, credited_usd: microsToUsdString(priceUsdMicros) },
  }));
  const keepCredit = async (error: unknown) => {
    await x402Ledger.markCredited(payment.id, undefined, null, 'request failed after settle').catch(() => false);
    logPaymentFailure({
      event: 'x402-job-failed', cause: 'ours', category: eligible.kind, ...logLine(ctx, requirements, payload, resource),
      payer: verified.payer, transaction: txHash,
    });
    logger.error(`x402: payment ${payment.id} credited; ${eligible.kind} failed: ${error instanceof Error ? error.message : 'error'}`);
  };

  // 8 + 9. The existing code, debiting the credit.
  if (eligible.kind === 'transcribe') {
    let created: Channel | null = null;
    let collectionToken: string | null = null;
    let job: IngestJob;
    try {
      const row = await controller.createCollectionRow(payer, title);
      created = row.collection;
      collectionToken = row.collectionToken;
      const { ingestJobService } = await import('../../services/ingest/ingestJobService');
      job = await ingestJobService.accept(payer, created, { quote_id: quoteId! }, nonce, { quote: snapshot! });
    } catch (error: unknown) {
      if (created) await controller.cleanupQuietly(created, 'x402 job could not be created after settle');
      await keepCredit(error);
      return credited();
    }
    if (job.channelId !== created.id) {
      // The nonce already had a job (idempotency key): answer with it, drop our empty collection.
      await controller.cleanupQuietly(created, 'superseded by the job of the same nonce');
      collectionToken = null;
    }
    try {
      await IngestJob.update({ x402PaymentId: payment.id }, { where: { id: job.id } });
      await x402Ledger.linkJob(payment.id, job.id);
    } catch (error: unknown) {
      logger.warn(`x402: job ${job.id} could not be linked to payment ${payment.id}: ${error instanceof Error ? error.name : 'error'}`);
    }
    await touchAccess(job.channelId);
    if (paymentResponse) res.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader(paymentResponse));
    // The job's credits, like every job body (issue #25): accept refunds an unqueued video before it returns. Money has
    // moved, so a failed read leaves them empty rather than failing the 202.
    let credits: unknown[] = [];
    try {
      const { ingestJobService } = await import('../../services/ingest/ingestJobService');
      credits = await ingestJobService.jobCredits(job);
    } catch (error: unknown) {
      logger.warn(`x402: credits of job ${job.id} could not be read; answering with none: ${error instanceof Error ? error.message : 'error'}`);
    }
    res.status(202).json({ ...mapJob(job, credits), ...(collectionToken ? { collection_token: collectionToken } : {}), payment: paymentBody });
    return;
  }

  let result: unknown;
  try {
    // A public collection bills the payer the public fee the credit just covered (TC1 D3).
    const caller = { kind: 'payer' as const, ip: req.ip, payerAddress: verified.payer, x402PaymentId: payment.id };
    if (search) {
      const { runSearch } = await import('../../services/search/searchService');
      result = await runSearch(search.prepared, search.restriction, payer, caller);
    } else {
      const { v1QueryService } = await import('../../services/v1/v1QueryService');
      result = await v1QueryService.query({
        principal: payer,
        channel: collection!,
        question: query!.query,
        sessionId: query!.session_id,
        route: 'collection',
        caller,
      });
    }
  } catch (error: unknown) {
    await keepCredit(error);
    return credited();
  }
  await touchAccess(collection!.id);
  if (paymentResponse) res.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader(paymentResponse));
  res.status(200).json({ ...(result as Record<string, unknown>), payment: paymentBody });
}

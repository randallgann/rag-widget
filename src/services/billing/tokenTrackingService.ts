import { Op, Transaction } from 'sequelize';
import sequelize from '../../config/db';
import User from '../../db/models/User';
import TokenTransaction from '../../db/models/TokenTransaction';
import { logger } from '../../config/logger';
import { microsToUsdString } from '../pricing/pricingService';

/**
 * The prepaid wallet (Issue #34): one balance in USD micros (1 USD = 1,000,000) on
 * users.balance_usd_micros, and a ledger (token_transactions) whose amount_usd_micros records
 * every credit (positive) and debit (negative) exactly. Nothing converts to or from tokens: a
 * $0.02 fee is 20,000 micros off the balance. The class keeps its historical name.
 *
 * subscription_status 'payment_required' is the debt flag: a user carrying it is refused every
 * debit, and ANY credit that leaves the balance above zero clears it (clearPaymentRequiredIfFunded).
 */

/** New accounts start with $5 (owner D4). */
export const SIGNUP_CREDIT_USD_MICROS = 5_000_000;

/** The demo account owns the public demo widget; it never gets a starting balance (R1). */
const DEMO_ACCOUNT_ID = process.env.DEMO_ACCOUNT_ID || '00000000-0000-0000-0000-000000000001';

/**
 * A signup grant's outcome. 'has_marker': the account already has a signup_credit (granted, or
 * topped up by migration 020) or a balance_conversion row (it existed before 020), so it is owed
 * nothing. 'not_eligible': an x402 payer's shadow account or the demo account.
 */
export interface SignupCreditResult {
  outcome: 'granted' | 'has_marker' | 'not_eligible' | 'user_not_found';
  usdMicros: number;
  balanceUsdMicros: number;
}

export interface WalletBalance {
  balanceUsdMicros: number;
  subscriptionStatus: string;
}

export class InsufficientBalanceError extends Error {
  public requiredUsdMicros: number;
  public balanceUsdMicros: number;
  /** True when the account carries the payment_required debt flag. */
  public paymentRequired: boolean;

  constructor(details: { requiredUsdMicros: number; balanceUsdMicros: number; paymentRequired: boolean }) {
    super(
      `This costs $${microsToUsdString(details.requiredUsdMicros)}; your balance is $${microsToUsdString(details.balanceUsdMicros)}.`
    );
    this.name = 'InsufficientBalanceError';
    this.requiredUsdMicros = details.requiredUsdMicros;
    this.balanceUsdMicros = details.balanceUsdMicros;
    this.paymentRequired = details.paymentRequired;
  }
}

export interface IngestDebitResult {
  /** USD micros deducted (the job's price). */
  usdMicros: number;
  /** True when this job was already debited; nothing was deducted this time. */
  alreadyDebited: boolean;
  tokenTransactionId: string;
}

export interface IngestRefundResult {
  usdMicros: number;
  tokenTransactionId: string;
}

export interface X402CreditResult {
  /** USD micros credited (the settled payment). */
  usdMicros: number;
  /** True when this payment was already credited; nothing was added this time. */
  alreadyCredited: boolean;
  tokenTransactionId: string;
}

export type CreditType = 'signup_credit' | 'topup' | 'subscription_grant' | 'subscription_renewal' | 'purchase' | 'refund';

export interface CreditResult {
  usdMicros: number;
  /** True when a row with the same idempotency handle already existed; nothing was added. */
  alreadyCredited: boolean;
  balanceUsdMicros: number;
  tokenTransactionId: string;
}

export type FeeType = 'chat_fee' | 'widget_fee';

export interface FeeChargeParams {
  feeType: FeeType;
  usdMicros: number;
  /** One fee per key (e.g. the chat-copilot message id). null = no idempotency. */
  idempotencyKey: string | null;
  description: string;
  chatSessionId?: string | null;
  widgetId?: string | null;
  /** Recorded unpriced, for a later cost analysis (§1.4). */
  modelId?: string | null;
  actualTokensUsed?: number | null;
  /**
   * A widget fee's daily cap (Issue #34 R19): with the owner row locked, the widget's net spend
   * since `capSince` (its widget_fee debits less their refunds) plus this fee must stay within
   * it, or nothing is debited ('cap_reached'). Requires widgetId.
   */
  capUsdMicros?: number;
  capSince?: Date;
  /** Refuse (debit nothing) on payment_required too, as a reservation must (R19). */
  refuseWhenPaymentRequired?: boolean;
}

export interface FeeChargeResult {
  outcome: 'charged' | 'already_charged' | 'short_balance' | 'cap_reached' | 'user_not_found';
  usdMicros: number;
  balanceUsdMicros: number;
  tokenTransactionId: string | null;
}

/**
 * A credit that leaves the balance above zero clears the debt flag, so a paying user is never
 * left blocked (§1.1.3). Call with the locked user, after its balance was raised.
 */
export async function clearPaymentRequiredIfFunded(user: User, transaction: Transaction): Promise<void> {
  if (user.subscriptionStatus === 'payment_required' && user.balanceUsdMicros > 0) {
    await user.update({ subscriptionStatus: 'none' }, { transaction });
    logger.info(`Cleared payment_required for user ${user.id}: balance is $${microsToUsdString(user.balanceUsdMicros)}`);
  }
}

function assertPositiveMicros(name: string, usdMicros: number): void {
  if (!Number.isSafeInteger(usdMicros) || usdMicros <= 0) {
    throw new Error(`${name} needs a positive whole number of USD micros, got ${usdMicros}`);
  }
}

export class TokenTrackingService {
  /**
   * Debit a priced charge on the CALLER's transaction: a Transcription API ingest job (T1, so the
   * job row, the debit and the Video rows commit or roll back together) or a flat query fee
   * (transactionType 'consumption'). Locks the user row (SELECT ... FOR UPDATE).
   *
   * Idempotent per job: if an 'ingest' row for ingestJobId already exists it is returned and
   * nothing is deducted. With no job id every call debits. Throws InsufficientBalanceError (the
   * caller rolls back and answers 402) when the account carries payment_required or the balance
   * is short. Does not broadcast; call broadcastBalanceUpdate after commit.
   */
  async debitUsd(
    userId: string,
    usdMicros: number,
    description: string,
    apiKeyId: string | null,
    ingestJobId: string | null,
    transaction: Transaction,
    transactionType: 'ingest' | 'consumption' = 'ingest',
    // Paid work with no ingest job (an upload or widget-content attempt, Issue #34 P3): one debit per key.
    idempotencyKey: string | null = null
  ): Promise<IngestDebitResult> {
    assertPositiveMicros('debitUsd', usdMicros);
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const existing = ingestJobId
      ? await TokenTransaction.findOne({ where: { ingestJobId, transactionType }, transaction })
      : idempotencyKey
        ? await TokenTransaction.findOne({ where: { transactionType, idempotencyKey }, transaction })
        : null;
    if (existing) {
      return {
        usdMicros: -(existing.amountUsdMicros ?? 0),
        alreadyDebited: true,
        tokenTransactionId: existing.id
      };
    }

    const balance = user.balanceUsdMicros;
    if (user.subscriptionStatus === 'payment_required' || balance < usdMicros) {
      throw new InsufficientBalanceError({
        requiredUsdMicros: usdMicros,
        balanceUsdMicros: balance,
        paymentRequired: user.subscriptionStatus === 'payment_required'
      });
    }

    await user.update({ balanceUsdMicros: balance - usdMicros }, { transaction });
    const record = await TokenTransaction.create({
      userId,
      transactionType,
      tokens: null,
      amountUsdMicros: -usdMicros,
      description,
      apiKeyId: apiKeyId || null,
      ingestJobId,
      idempotencyKey
    }, { transaction });

    logger.info(`Debited ${transactionType} ${ingestJobId ?? idempotencyKey ?? description}: ${usdMicros} USD micros from user ${userId}`);
    return { usdMicros, alreadyDebited: false, tokenTransactionId: record.id };
  }

  /**
   * Refund one failed video of an ingest job, on the caller's transaction. Exactly once per
   * (job, video): a second call finds the 'ingest-refund:<videoId>' row and returns null. Capped
   * so a job's refunds can never exceed what the job was debited. Exact micros, nothing rounds.
   */
  async refundIngest(
    userId: string,
    usdMicros: number,
    ingestJobId: string,
    videoId: string,
    transaction: Transaction
  ): Promise<IngestRefundResult | null> {
    const description = `ingest-refund:${videoId}`;
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const already = await TokenTransaction.findOne({
      where: { ingestJobId, transactionType: 'refund', description },
      transaction
    });
    if (already) {
      return null;
    }

    const debit = await TokenTransaction.findOne({
      where: { ingestJobId, transactionType: 'ingest' },
      transaction
    });
    if (!debit) {
      return null;
    }
    const refundedSoFar = Number(await TokenTransaction.sum('amountUsdMicros', {
      where: { ingestJobId, transactionType: 'refund' },
      transaction
    })) || 0;
    const refund = Math.min(usdMicros, Math.max(0, -(debit.amountUsdMicros ?? 0) - refundedSoFar));
    if (refund <= 0) {
      return null;
    }

    await user.update({ balanceUsdMicros: user.balanceUsdMicros + refund }, { transaction });
    await clearPaymentRequiredIfFunded(user, transaction);
    const record = await TokenTransaction.create({
      userId,
      transactionType: 'refund',
      tokens: null,
      amountUsdMicros: refund,
      description,
      apiKeyId: debit.apiKeyId,
      ingestJobId
    }, { transaction });

    logger.info(`Refunded ${refund} USD micros to user ${userId} for failed video ${videoId} of ingest job ${ingestJobId}`);
    return { usdMicros: refund, tokenTransactionId: record.id };
  }

  /**
   * Credit a settled x402 payment to the payer's shadow wallet (T3, ruling R2), on the CALLER's
   * transaction, so the ledger row, the credit and the debit that follows commit or roll back
   * together. Exact micros: a settled payment credits exactly what the job or query it pays for
   * debits.
   *
   * Idempotent per payment: if an 'x402_credit' row for x402PaymentId already exists it is
   * returned and nothing is added. Credits never leave the shadow wallet (there are no on-chain
   * refunds). Does not broadcast.
   */
  async creditUsd(
    userId: string,
    usdMicros: number,
    description: string,
    x402PaymentId: string,
    transaction: Transaction
  ): Promise<X402CreditResult> {
    assertPositiveMicros('creditUsd', usdMicros);
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const existing = await TokenTransaction.findOne({
      where: { x402PaymentId, transactionType: 'x402_credit' },
      transaction
    });
    if (existing) {
      return { usdMicros: existing.amountUsdMicros ?? 0, alreadyCredited: true, tokenTransactionId: existing.id };
    }

    await user.update({ balanceUsdMicros: user.balanceUsdMicros + usdMicros }, { transaction });
    await clearPaymentRequiredIfFunded(user, transaction);
    const record = await TokenTransaction.create({
      userId,
      transactionType: 'x402_credit',
      tokens: null,
      amountUsdMicros: usdMicros,
      description,
      x402PaymentId
    }, { transaction });

    logger.info(`Credited x402 payment ${x402PaymentId}: ${usdMicros} USD micros to user ${userId}`);
    return { usdMicros, alreadyCredited: false, tokenTransactionId: record.id };
  }

  /**
   * Add money to a wallet: the $5 signup credit, a top-up, or a (legacy) subscription grant, which
   * is ADDED, never set, so nothing is overwritten. Clears payment_required when the balance ends
   * above zero. Idempotent on stripeCheckoutSessionId, stripeChargeId or idempotencyKey when one is
   * given. Runs on the caller's transaction, or its own.
   */
  async creditBalance(
    userId: string,
    usdMicros: number,
    creditType: CreditType,
    description: string,
    options: {
      stripeChargeId?: string | null;
      stripeCheckoutSessionId?: string | null;
      idempotencyKey?: string | null;
      /** A widget fee's refund carries its widget, so the widget's daily net stays right. */
      widgetId?: string | null;
      transaction?: Transaction;
    } = {}
  ): Promise<CreditResult> {
    assertPositiveMicros('creditBalance', usdMicros);
    const own = !options.transaction;
    const transaction = options.transaction ?? await sequelize.transaction();
    try {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        throw new Error(`User ${userId} not found`);
      }

      const handle = options.stripeCheckoutSessionId
        ? { stripeCheckoutSessionId: options.stripeCheckoutSessionId }
        : options.stripeChargeId
          ? { stripeChargeId: options.stripeChargeId }
          : options.idempotencyKey
            ? { transactionType: creditType, idempotencyKey: options.idempotencyKey }
            : null;
      const existing = handle ? await TokenTransaction.findOne({ where: handle, transaction }) : null;
      if (existing) {
        if (own) await transaction.commit();
        return {
          usdMicros: existing.amountUsdMicros ?? 0,
          alreadyCredited: true,
          balanceUsdMicros: user.balanceUsdMicros,
          tokenTransactionId: existing.id
        };
      }

      await user.update({ balanceUsdMicros: user.balanceUsdMicros + usdMicros }, { transaction });
      await clearPaymentRequiredIfFunded(user, transaction);
      const record = await TokenTransaction.create({
        userId,
        transactionType: creditType,
        tokens: null,
        amountUsdMicros: usdMicros,
        description,
        stripeChargeId: options.stripeChargeId ?? null,
        stripeCheckoutSessionId: options.stripeCheckoutSessionId ?? null,
        idempotencyKey: options.idempotencyKey ?? null,
        widgetId: options.widgetId ?? null
      }, { transaction });

      if (own) {
        await transaction.commit();
        await this.broadcastBalanceUpdate(userId);
      }
      logger.info(`Credited ${creditType}: ${usdMicros} USD micros to user ${userId}`);
      return { usdMicros, alreadyCredited: false, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: record.id };
    } catch (error: unknown) {
      if (own) await transaction.rollback();
      throw error;
    }
  }

  /**
   * The $5 starting balance (D4), once per account. Safe to call on EVERY sign-in: it grants only
   * to an account with no signup_credit and no balance_conversion row, so a grant that failed at
   * creation is retried on the next sign-in, while accounts migration 020 converted or topped up
   * (and accounts that were granted and then spent it) never get a second $5. x402 payers and the
   * demo account never qualify. Checked and credited in one transaction with the user row locked,
   * so two concurrent sign-ins grant once (the signup:<userId> key backs that up).
   */
  async grantSignupCredit(userId: string): Promise<SignupCreditResult> {
    const transaction = await sequelize.transaction();
    try {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        await transaction.rollback();
        return { outcome: 'user_not_found', usdMicros: 0, balanceUsdMicros: 0 };
      }
      if (user.userKind === 'x402_payer' || user.id === DEMO_ACCOUNT_ID) {
        await transaction.commit();
        return { outcome: 'not_eligible', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros };
      }
      const marker = await TokenTransaction.findOne({
        where: { userId, transactionType: ['signup_credit', 'balance_conversion'] },
        transaction
      });
      if (marker) {
        await transaction.commit();
        return { outcome: 'has_marker', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros };
      }
      const credit = await this.creditBalance(userId, SIGNUP_CREDIT_USD_MICROS, 'signup_credit', 'Starting balance: $5.00', {
        idempotencyKey: `signup:${userId}`,
        transaction
      });
      await transaction.commit();
      await this.broadcastBalanceUpdate(userId);
      return { outcome: 'granted', usdMicros: credit.usdMicros, balanceUsdMicros: credit.balanceUsdMicros };
    } catch (error: unknown) {
      await transaction.rollback();
      throw error;
    }
  }

  /**
   * Charge a flat per-answer fee (D5: dashboard channel chat and Test Chat; D6: widget chat in
   * P3). The answer is already delivered, so this never throws for money reasons and never puts
   * the balance below zero:
   *   - the same (feeType, idempotencyKey) charges once ('already_charged');
   *   - a balance short of the fee debits nothing and is logged ('short_balance'); the next
   *     pre-flight refuses (R5.3). payment_required is NOT set.
   * Runs in its own transaction with the user row locked.
   */
  async chargeFee(userId: string, params: FeeChargeParams): Promise<FeeChargeResult> {
    assertPositiveMicros('chargeFee', params.usdMicros);
    const transaction = await sequelize.transaction();
    try {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        await transaction.rollback();
        logger.error(`${params.feeType}: user ${userId} not found; nothing charged`);
        return { outcome: 'user_not_found', usdMicros: 0, balanceUsdMicros: 0, tokenTransactionId: null };
      }

      if (params.idempotencyKey) {
        const existing = await TokenTransaction.findOne({
          where: { transactionType: params.feeType, idempotencyKey: params.idempotencyKey },
          transaction
        });
        if (existing) {
          await transaction.commit();
          return { outcome: 'already_charged', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: existing.id };
        }
      }

      if (params.refuseWhenPaymentRequired && user.subscriptionStatus === 'payment_required') {
        await transaction.commit();
        return { outcome: 'short_balance', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: null };
      }

      // R19: the cap is checked here, under the owner row lock, so concurrent answers serialise on
      // it and a widget can never be charged past its cap.
      if (params.capUsdMicros !== undefined && params.widgetId) {
        const net = await TokenTransaction.sum('amountUsdMicros', {
          where: {
            widgetId: params.widgetId,
            transactionType: ['widget_fee', 'refund'],
            createdAt: { [Op.gte]: params.capSince ?? new Date(0) }
          },
          transaction
        });
        const spent = Math.max(0, -(Number(net) || 0));
        if (spent + params.usdMicros > params.capUsdMicros) {
          await transaction.commit();
          return { outcome: 'cap_reached', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: null };
        }
      }

      if (user.balanceUsdMicros < params.usdMicros) {
        await transaction.commit();
        logger.warn(
          `${params.feeType} not charged for user ${userId} (${params.idempotencyKey ?? 'no key'}): ` +
          `balance $${microsToUsdString(user.balanceUsdMicros)} is short of $${microsToUsdString(params.usdMicros)}`
        );
        return { outcome: 'short_balance', usdMicros: 0, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: null };
      }

      await user.update({ balanceUsdMicros: user.balanceUsdMicros - params.usdMicros }, { transaction });
      const record = await TokenTransaction.create({
        userId,
        transactionType: params.feeType,
        tokens: null,
        amountUsdMicros: -params.usdMicros,
        description: params.description,
        chatSessionId: params.chatSessionId ?? null,
        widgetId: params.widgetId ?? null,
        modelId: params.modelId ?? null,
        actualTokensUsed: params.actualTokensUsed ?? null,
        idempotencyKey: params.idempotencyKey
      }, { transaction });
      await transaction.commit();
      await this.broadcastBalanceUpdate(userId);

      logger.info(`${params.feeType}: charged ${params.usdMicros} USD micros to user ${userId} (${params.idempotencyKey ?? 'no key'})`);
      return { outcome: 'charged', usdMicros: params.usdMicros, balanceUsdMicros: user.balanceUsdMicros, tokenTransactionId: record.id };
    } catch (error: unknown) {
      await transaction.rollback();
      // A concurrent report of the same answer loses the unique-index race: it was charged once.
      if ((error as { name?: string })?.name === 'SequelizeUniqueConstraintError') {
        return { outcome: 'already_charged', usdMicros: 0, balanceUsdMicros: 0, tokenTransactionId: null };
      }
      throw error;
    }
  }

  /**
   * Give back a reserved widget fee whose answer was not delivered (guardrail rejection, error,
   * SSE abort before 'done'). Once per reservation: the refund carries the same key (and the
   * widget), and the ledger's unique (transaction_type, idempotency_key) index stops a second.
   */
  async releaseWidgetFee(ownerUserId: string, widgetId: string, key: string, reason: string): Promise<boolean> {
    const reservation = await TokenTransaction.findOne({ where: { transactionType: 'widget_fee', idempotencyKey: key } });
    if (!reservation || reservation.userId !== ownerUserId) return false;
    const usdMicros = Math.abs(reservation.amountUsdMicros ?? 0);
    if (usdMicros <= 0) return false;
    // R19: the release's own key, 'widget:' + the request id, once-only by the 020 unique index.
    const result = await this.creditBalance(ownerUserId, usdMicros, 'refund', `Widget answer not delivered (${reason})`, {
      idempotencyKey: `widget:${key}`,
      widgetId,
    });
    return !result.alreadyCredited;
  }

  /** The wallet as the customer sees it. */
  async getBalance(userId: string): Promise<WalletBalance | null> {
    const user = await User.findByPk(userId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
    if (!user) {
      return null;
    }
    return { balanceUsdMicros: user.balanceUsdMicros, subscriptionStatus: user.subscriptionStatus };
  }

  /**
   * Broadcast balance update via WebSocket (placeholder for now)
   */
  async broadcastBalanceUpdate(userId: string): Promise<void> {
    try {
      const balance = await this.getBalance(userId);
      if (!balance) return;

      // TODO: Integrate with existing WebSocket infrastructure
      logger.debug(`Balance update for user ${userId}:`, balance);
    } catch (error: unknown) {
      logger.error('Error broadcasting balance update:', error);
      // Don't throw - this is not critical
    }
  }
}

export const tokenTrackingService = new TokenTrackingService();

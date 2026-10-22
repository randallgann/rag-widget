import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * The prepaid wallet in USD micros (Issue #34). The chat estimate-and-reconcile tests that used to
 * live here (reconcileTokenUsage, consumeTokens) covered code D5/R5 removed: dashboard chat is now
 * a flat per-answer fee, tested below as chargeFee (idempotent, never below zero, short balance
 * debits nothing). The ingest and x402 suites keep their cases, now in exact micros.
 */

// Mock sequelize and all models BEFORE importing the service
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    transaction: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    create: jest.fn(),
    sum: jest.fn(),
  },
}));

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// Now import the service after mocks are set up
import {
  TokenTrackingService,
  InsufficientBalanceError,
  SIGNUP_CREDIT_USD_MICROS,
  clearPaymentRequiredIfFunded
} from '../../../../src/services/billing/tokenTrackingService';
import User from '../../../../src/db/models/User';
import TokenTransaction from '../../../../src/db/models/TokenTransaction';
import sequelize from '../../../../src/config/db';

type MockFn = jest.Mock<any>;
type Row = Record<string, unknown>;
type Query = { where: Row };

const findByPk = User.findByPk as MockFn;
const ttFindOne = TokenTransaction.findOne as MockFn;
const ttCreate = TokenTransaction.create as MockFn;
const ttSum = TokenTransaction.sum as MockFn;

/** A user row whose update() applies the patch, so balances can be asserted after a call. */
function wallet(balanceUsdMicros: number, subscriptionStatus = 'active', id = 'u1') {
  const user: Row & { update?: jest.Mock } = { id, balanceUsdMicros, subscriptionStatus };
  user.update = jest.fn().mockImplementation((patch: unknown) => { Object.assign(user, patch); return Promise.resolve(user); });
  findByPk.mockResolvedValue(user);
  return user;
}

const ownTx = () => ({ commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } });

describe('TokenTrackingService ingest metering (T1, USD micros)', () => {
  let service: TokenTrackingService;
  const tx = { LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } } as unknown as Parameters<TokenTrackingService['debitUsd']>[5];
  const JOB = 'job-1';

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-new', ...(row as Row) }));
  });

  describe('debitUsd', () => {
    it('locks the user row on the CALLER transaction and debits exact micros, recording an ingest row', async () => {
      const user = wallet(1_000_000);
      ttFindOne.mockResolvedValue(null);

      const result = await service.debitUsd('u1', 100_000, 'ingest:job-1', 'key-1', JOB, tx);

      expect(findByPk).toHaveBeenCalledWith('u1', { transaction: tx, lock: 'UPDATE' });
      expect(result).toEqual({ usdMicros: 100_000, alreadyDebited: false, tokenTransactionId: 'tt-new' });
      expect(user.update).toHaveBeenCalledWith({ balanceUsdMicros: 900_000 }, { transaction: tx });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'ingest', tokens: null, amountUsdMicros: -100_000, apiKeyId: 'key-1', ingestJobId: JOB, userId: 'u1' }),
        { transaction: tx }
      );
      // never opens or commits its own transaction
      expect(sequelize.transaction).not.toHaveBeenCalled();
    });

    it('the $0.02 query fee debits exactly 20,000 micros (no 1.1% token round-up)', async () => {
      const user = wallet(5_000_000);
      const result = await service.debitUsd('u1', 20_000, 'v1 channel query ch-1', 'key-1', null, tx, 'consumption');
      expect(result.usdMicros).toBe(20_000);
      expect(user.balanceUsdMicros).toBe(4_980_000);
    });

    it('throws InsufficientBalanceError and changes nothing when the wallet is short', async () => {
      const user = wallet(99_999);
      ttFindOne.mockResolvedValue(null);

      const error = await service.debitUsd('u1', 100_000, 'd', null, JOB, tx).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InsufficientBalanceError);
      expect(error).toMatchObject({ requiredUsdMicros: 100_000, balanceUsdMicros: 99_999, paymentRequired: false });
      expect((error as Error).message).toBe('This costs $0.10; your balance is $0.099999.');
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });

    it('debits an exact balance to zero', async () => {
      const user = wallet(100_000);
      ttFindOne.mockResolvedValue(null);
      await service.debitUsd('u1', 100_000, 'd', null, JOB, tx);
      expect(user.balanceUsdMicros).toBe(0);
    });

    it("T1-P3 flat fee: transactionType 'consumption' with no job always debits, no idempotency lookup", async () => {
      wallet(1_000_000);

      const result = await service.debitUsd('u1', 50_000, 'v1 collection query col-1', 'key-1', null, tx, 'consumption');

      expect(ttFindOne).not.toHaveBeenCalled(); // nothing to be idempotent on without a job
      expect(result).toMatchObject({ usdMicros: 50_000, alreadyDebited: false });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'consumption', amountUsdMicros: -50_000, ingestJobId: null, apiKeyId: 'key-1' }),
        { transaction: tx }
      );
    });

    it('throws for a payment_required owner, even with funds', async () => {
      wallet(10_000_000, 'payment_required');
      ttFindOne.mockResolvedValue(null);
      await expect(service.debitUsd('u1', 100_000, 'd', null, JOB, tx)).rejects.toMatchObject({
        name: 'InsufficientBalanceError',
        paymentRequired: true
      });
    });

    it('is idempotent per job: an existing ingest row is returned and nothing is deducted', async () => {
      const user = wallet(1_000_000);
      ttFindOne.mockResolvedValue({ id: 'tt-old', amountUsdMicros: -100_000 });

      const result = await service.debitUsd('u1', 100_000, 'd', null, JOB, tx);

      expect(ttFindOne).toHaveBeenCalledWith({ where: { ingestJobId: JOB, transactionType: 'ingest' }, transaction: tx });
      expect(result).toEqual({ usdMicros: 100_000, alreadyDebited: true, tokenTransactionId: 'tt-old' });
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5])('rejects %p micros', async (micros) => {
      wallet(1_000_000);
      await expect(service.debitUsd('u1', micros, 'd', null, JOB, tx)).rejects.toThrow(/positive whole number/);
    });
  });

  describe('refundIngest', () => {
    const debitRow = { id: 'tt-debit', amountUsdMicros: -200_000, apiKeyId: 'key-1' };

    it('credits exact micros with a refund row tagged ingest-refund:<videoId>', async () => {
      const user = wallet(10);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'ingest' ? debitRow : null));
      ttSum.mockResolvedValue(0);

      const result = await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx);

      expect(result).toEqual({ usdMicros: 100_000, tokenTransactionId: 'tt-new' });
      expect(ttSum).toHaveBeenCalledWith('amountUsdMicros', expect.anything());
      expect(user.update).toHaveBeenCalledWith({ balanceUsdMicros: 100_010 }, { transaction: tx });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'refund', amountUsdMicros: 100_000, description: 'ingest-refund:vid-1', ingestJobId: JOB, apiKeyId: 'key-1' }),
        { transaction: tx }
      );
    });

    it('refunds a video exactly once', async () => {
      const user = wallet(10);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'refund' ? { id: 'tt-refund' } : debitRow));

      expect(await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx)).toBeNull();
      expect(ttFindOne).toHaveBeenCalledWith({
        where: { ingestJobId: JOB, transactionType: 'refund', description: 'ingest-refund:vid-1' },
        transaction: tx,
      });
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });

    it('never refunds more than the job was debited', async () => {
      wallet(0);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'ingest' ? debitRow : null));
      ttSum.mockResolvedValue(150_000); // 200,000 debited, 150,000 already refunded -> at most 50,000 left

      const result = await service.refundIngest('u1', 100_000, JOB, 'vid-2', tx);

      expect(result?.usdMicros).toBe(50_000);
    });

    it('does nothing for a job that was never debited', async () => {
      const user = wallet(0);
      ttFindOne.mockResolvedValue(null);
      expect(await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx)).toBeNull();
      expect(user.update).not.toHaveBeenCalled();
    });

    it('a refund that leaves the balance above zero clears payment_required', async () => {
      const user = wallet(0, 'payment_required');
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'ingest' ? debitRow : null));
      ttSum.mockResolvedValue(0);
      await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx);
      expect(user.subscriptionStatus).toBe('none');
    });
  });
});

describe('TokenTrackingService x402 credit (T3, ruling R2)', () => {
  let service: TokenTrackingService;
  const tx = { LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } } as unknown as Parameters<TokenTrackingService['creditUsd']>[4];
  const PAYMENT = 'pay-1';

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-credit', ...(row as Row) }));
  });

  it('locks the user row on the CALLER transaction and records an x402_credit row linked to the payment', async () => {
    const user = wallet(0, 'none', 'payer-1');
    ttFindOne.mockResolvedValue(null);

    const result = await service.creditUsd('payer-1', 100_000, 'x402 eip155:84532 0xabc', PAYMENT, tx);

    expect(findByPk).toHaveBeenCalledWith('payer-1', { transaction: tx, lock: 'UPDATE' });
    expect(ttFindOne).toHaveBeenCalledWith({ where: { x402PaymentId: PAYMENT, transactionType: 'x402_credit' }, transaction: tx });
    expect(result).toEqual({ usdMicros: 100_000, alreadyCredited: false, tokenTransactionId: 'tt-credit' });
    expect(user.update).toHaveBeenCalledWith({ balanceUsdMicros: 100_000 }, { transaction: tx });
    expect(ttCreate).toHaveBeenCalledWith(
      { userId: 'payer-1', transactionType: 'x402_credit', tokens: null, amountUsdMicros: 100_000, description: 'x402 eip155:84532 0xabc', x402PaymentId: PAYMENT },
      { transaction: tx }
    );
    expect(sequelize.transaction).not.toHaveBeenCalled();
  });

  it.each([1, 316, 317, 100_000, 999_999, 1_000_000, 12_345_678])(
    'credit then debit of %p micros leaves the shadow wallet at exactly 0',
    async (micros) => {
      const user = wallet(0, 'none', 'payer-1');
      ttFindOne.mockResolvedValue(null);

      const credit = await service.creditUsd('payer-1', micros, 'c', PAYMENT, tx);
      const debit = await service.debitUsd('payer-1', micros, 'd', null, 'job-1', tx);

      expect(credit.usdMicros).toBe(debit.usdMicros);
      expect(user.balanceUsdMicros).toBe(0);
    }
  );

  it('is idempotent per payment: an existing credit is returned and nothing is added', async () => {
    const user = wallet(0, 'none', 'payer-1');
    ttFindOne.mockResolvedValue({ id: 'tt-old', amountUsdMicros: 100_000 });

    const result = await service.creditUsd('payer-1', 100_000, 'c', PAYMENT, tx);

    expect(result).toEqual({ usdMicros: 100_000, alreadyCredited: true, tokenTransactionId: 'tt-old' });
    expect(user.update).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects %p micros before touching the wallet', async (micros) => {
    wallet(0, 'none', 'payer-1');
    await expect(service.creditUsd('payer-1', micros, 'c', PAYMENT, tx)).rejects.toThrow(/positive whole number/);
    expect(findByPk).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('throws when the payer user does not exist', async () => {
    findByPk.mockResolvedValue(null);
    await expect(service.creditUsd('ghost', 100_000, 'c', PAYMENT, tx)).rejects.toThrow('User ghost not found');
    expect(ttCreate).not.toHaveBeenCalled();
  });
});

describe('TokenTrackingService credits (Issue #34: signup, top-ups, subscription grants)', () => {
  let service: TokenTrackingService;
  let tx: ReturnType<typeof ownTx>;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    tx = ownTx();
    (sequelize.transaction as MockFn).mockResolvedValue(tx);
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-credit', ...(row as Row) }));
  });

  it('D4: a new account gets one $5 signup_credit, keyed on the user id', async () => {
    const user = wallet(0, 'none');
    ttFindOne.mockResolvedValue(null);

    const result = await service.grantSignupCredit('u1');

    expect(SIGNUP_CREDIT_USD_MICROS).toBe(5_000_000);
    expect(findByPk).toHaveBeenCalledWith('u1', { transaction: tx, lock: 'UPDATE' });
    expect(ttFindOne).toHaveBeenCalledWith({ where: { userId: 'u1', transactionType: ['signup_credit', 'balance_conversion'] }, transaction: tx });
    expect(result).toEqual({ outcome: 'granted', usdMicros: 5_000_000, balanceUsdMicros: 5_000_000 });
    expect(user.balanceUsdMicros).toBe(5_000_000);
    expect(ttCreate).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'signup_credit', amountUsdMicros: 5_000_000, idempotencyKey: 'signup:u1', tokens: null }),
      { transaction: tx }
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['granted before (and maybe spent)', 'signup_credit'],
    ['converted or topped up by migration 020', 'balance_conversion'],
  ])('D4: an account %s gets nothing', async (_label, transactionType) => {
    const user = wallet(0, 'none');
    ttFindOne.mockResolvedValue({ id: 'tt-marker', transactionType });

    const result = await service.grantSignupCredit('u1');

    expect(result).toEqual({ outcome: 'has_marker', usdMicros: 0, balanceUsdMicros: 0 });
    expect(user.update).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
    expect(tx.commit).toHaveBeenCalled();
  });

  it('D4: an x402 payer is never granted', async () => {
    const user = wallet(0, 'none', 'payer-1');
    user.userKind = 'x402_payer';
    ttFindOne.mockResolvedValue(null);

    expect(await service.grantSignupCredit('payer-1')).toMatchObject({ outcome: 'not_eligible' });
    expect(ttFindOne).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('D4: the demo account is never granted', async () => {
    wallet(3_160_000, 'none', '00000000-0000-0000-0000-000000000001');
    ttFindOne.mockResolvedValue(null);

    expect(await service.grantSignupCredit('00000000-0000-0000-0000-000000000001')).toMatchObject({ outcome: 'not_eligible' });
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('D4: a failure inside the grant rolls back and throws (the sign-in logs it and retries next time)', async () => {
    wallet(0, 'none');
    ttFindOne.mockResolvedValue(null);
    ttCreate.mockRejectedValue(new Error('db busy'));

    await expect(service.grantSignupCredit('u1')).rejects.toThrow('db busy');
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
  });

  it('P2: a top-up credits once per Checkout session (a Stripe retry finds the row and adds nothing)', async () => {
    const user = wallet(0, 'payment_required');
    ttFindOne.mockResolvedValueOnce(null);

    const first = await service.creditBalance('u1', 10_000_000, 'topup', 'Top-up: $10.00', { stripeCheckoutSessionId: 'cs_test_1' });

    expect(ttFindOne).toHaveBeenCalledWith({ where: { stripeCheckoutSessionId: 'cs_test_1' }, transaction: tx });
    expect(first).toMatchObject({ alreadyCredited: false, usdMicros: 10_000_000, balanceUsdMicros: 10_000_000 });
    expect(user.subscriptionStatus).toBe('none');
    expect(ttCreate).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'topup', amountUsdMicros: 10_000_000, stripeCheckoutSessionId: 'cs_test_1', tokens: null }),
      { transaction: tx }
    );

    ttFindOne.mockResolvedValueOnce({ id: 'tt-credit', amountUsdMicros: 10_000_000 });
    const retry = await service.creditBalance('u1', 10_000_000, 'topup', 'Top-up: $10.00', { stripeCheckoutSessionId: 'cs_test_1' });

    expect(retry).toMatchObject({ alreadyCredited: true, balanceUsdMicros: 10_000_000 });
    expect(user.balanceUsdMicros).toBe(10_000_000);
    expect(ttCreate).toHaveBeenCalledTimes(1);
  });

  it('a credit is ADDED to the balance, never set (a subscription grant keeps the leftover)', async () => {
    const user = wallet(1_234_567, 'active');
    ttFindOne.mockResolvedValue(null);
    await service.creditBalance('u1', 15_800_000, 'subscription_grant', 'Subscription started: Starter', { idempotencyKey: 'subscription:sub_1' });
    expect(user.balanceUsdMicros).toBe(17_034_567);
  });

  it('a credit that leaves the balance above zero clears payment_required', async () => {
    const user = wallet(0, 'payment_required');
    ttFindOne.mockResolvedValue(null);
    await service.creditBalance('u1', 10_000_000, 'topup', 'Top-up $10', { stripeCheckoutSessionId: 'cs_test_1' });
    expect(user.subscriptionStatus).toBe('none');
    expect(ttFindOne).toHaveBeenCalledWith({ where: { stripeCheckoutSessionId: 'cs_test_1' }, transaction: tx });
  });

  it('a credit on the caller transaction neither commits nor rolls back', async () => {
    wallet(0);
    ttFindOne.mockResolvedValue(null);
    const callerTx = ownTx();
    await service.creditBalance('u1', 1, 'topup', 't', { transaction: callerTx as never });
    expect(sequelize.transaction).not.toHaveBeenCalled();
    expect(callerTx.commit).not.toHaveBeenCalled();
  });

  it('clearPaymentRequiredIfFunded leaves a flagged account at $0 flagged', async () => {
    const user = wallet(0, 'payment_required');
    await clearPaymentRequiredIfFunded(user as never, tx as never);
    expect(user.update).not.toHaveBeenCalled();
  });
});

describe('TokenTrackingService.chargeFee (D5 chat fee, R5)', () => {
  let service: TokenTrackingService;
  let tx: ReturnType<typeof ownTx>;
  const FEE = { feeType: 'chat_fee' as const, usdMicros: 20_000, idempotencyKey: 'msg-1', description: 'Channel chat answer msg-1' };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    tx = ownTx();
    (sequelize.transaction as MockFn).mockResolvedValue(tx);
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-fee', ...(row as Row) }));
  });

  it('charges exactly $0.02 once, recording the model and tokens unpriced', async () => {
    const user = wallet(5_000_000);
    ttFindOne.mockResolvedValue(null);

    const result = await service.chargeFee('u1', { ...FEE, chatSessionId: 's1', modelId: 'gpt-4o-mini', actualTokensUsed: 3349 });

    expect(result).toEqual({ outcome: 'charged', usdMicros: 20_000, balanceUsdMicros: 4_980_000, tokenTransactionId: 'tt-fee' });
    expect(findByPk).toHaveBeenCalledWith('u1', { transaction: tx, lock: 'UPDATE' });
    expect(ttCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: 'chat_fee', amountUsdMicros: -20_000, tokens: null, idempotencyKey: 'msg-1',
        chatSessionId: 's1', modelId: 'gpt-4o-mini', actualTokensUsed: 3349
      }),
      { transaction: tx }
    );
    expect(user.balanceUsdMicros).toBe(4_980_000);
    expect(tx.commit).toHaveBeenCalled();
  });

  it('a repeat for the same answer charges nothing', async () => {
    const user = wallet(5_000_000);
    ttFindOne.mockResolvedValue({ id: 'tt-earlier' });

    const result = await service.chargeFee('u1', FEE);

    expect(ttFindOne).toHaveBeenCalledWith({ where: { transactionType: 'chat_fee', idempotencyKey: 'msg-1' }, transaction: tx });
    expect(result.outcome).toBe('already_charged');
    expect(user.update).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('R5.3: a short balance debits nothing, stays >= 0, and does NOT set payment_required', async () => {
    const user = wallet(19_999, 'active');
    ttFindOne.mockResolvedValue(null);

    const result = await service.chargeFee('u1', FEE);

    expect(result).toMatchObject({ outcome: 'short_balance', usdMicros: 0, balanceUsdMicros: 19_999 });
    expect(user.update).not.toHaveBeenCalled();
    expect(user.balanceUsdMicros).toBe(19_999);
    expect(user.subscriptionStatus).toBe('active');
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('losing the unique-index race to a concurrent report counts as already charged', async () => {
    wallet(5_000_000);
    ttFindOne.mockResolvedValue(null);
    ttCreate.mockRejectedValue(Object.assign(new Error('dup'), { name: 'SequelizeUniqueConstraintError' }));

    const result = await service.chargeFee('u1', FEE);

    expect(result.outcome).toBe('already_charged');
    expect(tx.rollback).toHaveBeenCalled();
  });

  it('a missing user is reported, not thrown', async () => {
    findByPk.mockResolvedValue(null);
    const result = await service.chargeFee('ghost', FEE);
    expect(result.outcome).toBe('user_not_found');
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('getBalance returns the micros and the status', async () => {
    findByPk.mockResolvedValue({ id: 'u1', balanceUsdMicros: 4_980_000, subscriptionStatus: 'none' });
    expect(await service.getBalance('u1')).toEqual({ balanceUsdMicros: 4_980_000, subscriptionStatus: 'none' });
  });
});

describe('TokenTrackingService widget fee reservation (#34 R19)', () => {
  let service: TokenTrackingService;
  let tx: ReturnType<typeof ownTx>;
  const SINCE = new Date('2026-10-22T00:00:00Z');
  const RESERVE = {
    feeType: 'widget_fee' as const, usdMicros: 20_000, idempotencyKey: 'widget-answer:r1', description: 'Widget chat answer',
    widgetId: 'w1', capUsdMicros: 1_000_000, capSince: SINCE, refuseWhenPaymentRequired: true,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    tx = ownTx();
    (sequelize.transaction as MockFn).mockResolvedValue(tx);
    ttFindOne.mockResolvedValue(null);
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-fee', ...(row as Row) }));
  });

  it("debits when today's net + the fee stays within the cap, summed under the owner lock", async () => {
    const user = wallet(5_000_000);
    ttSum.mockResolvedValue(-980_000);

    const result = await service.chargeFee('u1', RESERVE);

    expect(result.outcome).toBe('charged');
    expect(findByPk).toHaveBeenCalledWith('u1', { transaction: tx, lock: 'UPDATE' });
    expect(ttSum).toHaveBeenCalledWith('amountUsdMicros', {
      where: { widgetId: 'w1', transactionType: ['widget_fee', 'refund'], createdAt: { [Op.gte]: SINCE } },
      transaction: tx,
    });
    expect(ttCreate).toHaveBeenCalledWith(expect.objectContaining({ transactionType: 'widget_fee', amountUsdMicros: -20_000, widgetId: 'w1', idempotencyKey: 'widget-answer:r1' }), { transaction: tx });
    expect(user.balanceUsdMicros).toBe(4_980_000);
  });

  it('refunds count back toward the cap (the net)', async () => {
    wallet(5_000_000);
    ttSum.mockResolvedValue(-990_000 + 20_000);
    expect((await service.chargeFee('u1', RESERVE)).outcome).toBe('charged');
  });

  it('past the cap: cap_reached, nothing debited', async () => {
    const user = wallet(5_000_000);
    ttSum.mockResolvedValue(-990_000);

    expect((await service.chargeFee('u1', RESERVE)).outcome).toBe('cap_reached');
    expect(ttCreate).not.toHaveBeenCalled();
    expect(user.balanceUsdMicros).toBe(5_000_000);
  });

  it('payment_required refuses with nothing debited, even with funds', async () => {
    wallet(5_000_000, 'payment_required');
    ttSum.mockResolvedValue(0);
    expect((await service.chargeFee('u1', RESERVE)).outcome).toBe('short_balance');
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('a short balance refuses with nothing debited', async () => {
    wallet(10_000);
    ttSum.mockResolvedValue(0);
    expect((await service.chargeFee('u1', RESERVE)).outcome).toBe('short_balance');
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it("releaseWidgetFee refunds the reservation once, under 'widget:' + the request id", async () => {
    ttFindOne.mockResolvedValue({ id: 'tt-fee', userId: 'u1', amountUsdMicros: -20_000 });
    const credit = jest.spyOn(service, 'creditBalance')
      .mockResolvedValueOnce({ alreadyCredited: false } as never)
      .mockResolvedValueOnce({ alreadyCredited: true } as never);

    expect(await service.releaseWidgetFee('u1', 'w1', 'widget-answer:r1', 'error')).toBe(true);
    expect(await service.releaseWidgetFee('u1', 'w1', 'widget-answer:r1', 'error')).toBe(false);

    expect(ttFindOne).toHaveBeenCalledWith({ where: { transactionType: 'widget_fee', idempotencyKey: 'widget-answer:r1' } });
    expect(credit).toHaveBeenCalledWith('u1', 20_000, 'refund', expect.stringContaining('error'), { idempotencyKey: 'widget:widget-answer:r1', widgetId: 'w1' });
  });

  it("releaseWidgetFee never refunds another owner's or a missing reservation", async () => {
    const credit = jest.spyOn(service, 'creditBalance');
    ttFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'tt-x', userId: 'someone-else', amountUsdMicros: -20_000 });
    expect(await service.releaseWidgetFee('u1', 'w1', 'widget-answer:r1', 'error')).toBe(false);
    expect(await service.releaseWidgetFee('u1', 'w1', 'widget-answer:r1', 'error')).toBe(false);
    expect(credit).not.toHaveBeenCalled();
  });
});

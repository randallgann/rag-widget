import { describe, it, expect, beforeEach, jest } from '@jest/globals';

const mockFn = () => jest.fn();

jest.mock('@/config/db', () => {
  const fakeTx = {};
  const sequelizeMock: any = {
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
    models: {},
    transaction: jest.fn(async (cb: any) => cb(fakeTx)),
  };
  return { __esModule: true, default: sequelizeMock };
});

jest.mock('@/services/billing/stripeService', () => ({
  __esModule: true,
  stripeService: {
    constructWebhookEvent: jest.fn(),
    retrieveCheckoutSession: jest.fn(),
  }
}));

jest.mock('@/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: {
    creditBalance: jest.fn(),
  }
}));

jest.mock('@/db/models/User', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/SubscriptionPlan', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findByPk: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/PaymentIntent', () => ({
  __esModule: true,
  default: { update: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: { create: jest.fn(), init: jest.fn() }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

// Import controller after mocks
import { handleStripeWebhook } from '@/api/controllers/webhookController';
import User from '@/db/models/User';
import SubscriptionPlan from '@/db/models/SubscriptionPlan';
import { stripeService } from '@/services/billing/stripeService';
import { tokenTrackingService } from '@/services/billing/tokenTrackingService';

type MockFn = jest.Mock<any>;

const mockUserFindByPk = User.findByPk as MockFn;
const mockUserFindOne = User.findOne as MockFn;
const mockPlanFindOne = SubscriptionPlan.findOne as MockFn;
const mockPlanFindByPk = SubscriptionPlan.findByPk as MockFn;
const mockConstructEvent = stripeService.constructWebhookEvent as MockFn;

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
  send: jest.fn().mockReturnThis(),
});

describe('webhookController - Issue #34 R2: no product-surface flips', () => {
  let req: any;
  let res: any;

  beforeEach(() => {
    jest.clearAllMocks();
    req = { headers: { 'stripe-signature': 'sig_test' }, body: Buffer.from('raw') };
    res = makeRes();
  });

  it('a subscription-mode checkout.session.completed for a Creator plan writes no productSurface (it only records the customer)', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    mockUserFindByPk.mockResolvedValue({ id: 'user-1', stripeCustomerId: null, productSurface: 'studio', update: userUpdate });
    mockPlanFindOne.mockResolvedValue({ id: 'plan-creator', productSurface: 'creator', stripePriceId: 'price_creator' });
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_1', mode: 'subscription', customer: 'cus_1', metadata: { userId: 'user-1', priceId: 'price_creator' } } },
    });

    await handleStripeWebhook(req, res);

    expect(userUpdate).toHaveBeenCalledWith({ stripeCustomerId: 'cus_1' });
    expect(userUpdate.mock.calls.some((args: any[]) => args[0] && 'productSurface' in args[0])).toBe(false);
    expect(mockPlanFindOne).not.toHaveBeenCalled();
    expect(tokenTrackingService.creditBalance).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });

  it('customer.subscription.updated to a Studio plan writes no productSurface', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    mockUserFindOne.mockResolvedValue({ id: 'user-4', subscriptionPlanId: 'plan-existing', update: userUpdate });
    mockPlanFindOne.mockResolvedValue({ id: 'plan-studio', productSurface: 'studio', stripePriceId: 'price_studio', tokensIncluded: 1000, name: 'Studio' });
    mockPlanFindByPk.mockResolvedValue({ id: 'plan-existing', tokensIncluded: 1000, name: 'Existing' });
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_test_4', status: 'active', cancel_at_period_end: false, start_date: 1700000000, billing_cycle_anchor: 1702678400,
          metadata: { userId: 'user-4' },
          items: { data: [{ id: 'si_test', current_period_start: 1700000000, current_period_end: 1702678400, price: { id: 'price_studio' } }] },
        },
      },
    });

    await handleStripeWebhook(req, res);

    const updateData = userUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(updateData.subscriptionPlanId).toBe('plan-studio');
    expect('productSurface' in updateData).toBe(false);
  });
});

describe('webhookController - Issue #34 P2: top-ups', () => {
  let req: any;
  let res: any;
  const mockCredit = tokenTrackingService.creditBalance as MockFn;
  const paidSession = (overrides: Record<string, unknown> = {}) => ({
    id: 'cs_test_topup',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 1_000,
    customer: 'cus_1',
    metadata: { user_id: 'user-7', tier: '10', amount_usd_micros: '10000000' },
    ...overrides,
  });
  const deliver = async (session: unknown) => {
    mockConstructEvent.mockReturnValue({ type: 'checkout.session.completed', data: { object: session } });
    await handleStripeWebhook(req, res);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    req = { headers: { 'stripe-signature': 'sig_test' }, body: Buffer.from('raw') };
    res = makeRes();
    mockUserFindByPk.mockResolvedValue({ id: 'user-7' });
    mockCredit.mockResolvedValue({ usdMicros: 10_000_000, alreadyCredited: false, balanceUsdMicros: 10_000_000, tokenTransactionId: 'tt-1' });
  });

  it('a paid top-up credits amount_total in micros as a topup row keyed on the Checkout session', async () => {
    await deliver(paidSession());

    expect(mockCredit).toHaveBeenCalledTimes(1);
    expect(mockCredit).toHaveBeenCalledWith('user-7', 10_000_000, 'topup', 'Top-up: $10.00', { stripeCheckoutSessionId: 'cs_test_topup' });
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });

  it('a duplicate event is acknowledged 200 and credits nothing more (creditBalance finds the session row)', async () => {
    await deliver(paidSession());
    mockCredit.mockResolvedValueOnce({ usdMicros: 10_000_000, alreadyCredited: true, balanceUsdMicros: 10_000_000, tokenTransactionId: 'tt-1' });
    await deliver(paidSession());

    expect(mockCredit).toHaveBeenCalledTimes(2);
    expect(mockCredit.mock.calls[1]).toEqual(mockCredit.mock.calls[0]);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledTimes(2);
  });

  it('the amount is Stripe amount_total, never the metadata; a mismatch is logged', async () => {
    const { logger } = jest.requireMock('@/config/logger') as { logger: { warn: MockFn } };
    await deliver(paidSession({ amount_total: 2_500, metadata: { user_id: 'user-7', tier: '100', amount_usd_micros: '100000000' } }));

    expect(mockCredit).toHaveBeenCalledWith('user-7', 25_000_000, 'topup', 'Top-up: $25.00', { stripeCheckoutSessionId: 'cs_test_topup' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('differs from metadata amount_usd_micros=100000000'));
  });

  it.each(['unpaid', 'no_payment_required'])('a session with payment_status %s credits nothing', async (payment_status) => {
    await deliver(paidSession({ payment_status }));
    expect(mockCredit).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });

  it.each([
    ['no metadata.user_id', { metadata: { tier: '10' } }],
    ['amount_total 0', { amount_total: 0 }],
    ['amount_total null', { amount_total: null }],
  ])('%s credits nothing and is logged for reconciliation', async (_label, overrides) => {
    const { logger } = jest.requireMock('@/config/logger') as { logger: { error: MockFn } };
    await deliver(paidSession(overrides));
    expect(mockCredit).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('reconcile by hand'));
  });

  it('an unknown user credits nothing and is logged (a retry would not help)', async () => {
    mockUserFindByPk.mockResolvedValue(null);
    await deliver(paidSession());
    expect(mockCredit).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });

  it('a failed credit answers 500 so Stripe retries', async () => {
    mockCredit.mockRejectedValue(new Error('db down'));
    await deliver(paidSession());
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('payment_intent.succeeded (fired for every top-up) is no longer handled: nothing is credited from it', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1', metadata: { user_id: 'user-7', tokens_to_credit: '1000' } } },
    });
    await handleStripeWebhook(req, res);
    expect(mockCredit).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});

describe('webhookController - Issue #34: subscription credits are ADDED in dollars', () => {
  let req: any;
  let res: any;
  const mockCredit = tokenTrackingService.creditBalance as MockFn;

  beforeEach(() => {
    jest.clearAllMocks();
    req = { headers: { 'stripe-signature': 'sig_test' }, body: Buffer.from('raw') };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };
    mockCredit.mockResolvedValue({ usdMicros: 0, alreadyCredited: false, balanceUsdMicros: 0, tokenTransactionId: 'tt' });
  });

  it('customer.subscription.created credits the plan allowance at 316 micros per token, keyed on the subscription, and never sets a token balance', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    mockUserFindByPk.mockResolvedValue({ id: 'user-9', update: userUpdate });
    mockPlanFindOne.mockResolvedValue({ id: 'plan-starter', productSurface: null, stripePriceId: 'price_starter', tokensIncluded: 50_000, name: 'Starter' });
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.created',
      data: {
        object: {
          id: 'sub_9',
          cancel_at_period_end: false,
          metadata: { userId: 'user-9' },
          items: { data: [{ id: 'si', current_period_start: 1700000000, current_period_end: 1702678400, price: { id: 'price_starter' } }] },
        },
      },
    });

    await handleStripeWebhook(req, res);

    expect(mockCredit).toHaveBeenCalledWith('user-9', 15_800_000, 'subscription_grant', 'Subscription started: Starter', expect.objectContaining({ idempotencyKey: 'subscription:sub_9' }));
    const patch = userUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(patch).not.toHaveProperty('tokenBalance');
    expect(patch).not.toHaveProperty('trialTokensRemaining');
    expect(patch.subscriptionStatus).toBe('active');
  });

  it('invoice.paid (renewal) adds the allowance once per invoice instead of resetting the balance', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    mockUserFindOne.mockResolvedValue({ id: 'user-9', subscriptionPlanId: 'plan-starter', update: userUpdate });
    mockPlanFindByPk.mockResolvedValue({ id: 'plan-starter', tokensIncluded: 50_000, name: 'Starter' });
    mockConstructEvent.mockReturnValue({
      type: 'invoice.paid',
      data: { object: { id: 'in_9', subscription: 'sub_9', billing_reason: 'subscription_cycle' } },
    });

    await handleStripeWebhook(req, res);

    expect(mockCredit).toHaveBeenCalledWith('user-9', 15_800_000, 'subscription_renewal', 'Monthly renewal: Starter', expect.objectContaining({ idempotencyKey: 'invoice:in_9' }));
    expect(userUpdate).toHaveBeenCalledWith({ subscriptionStatus: 'active' }, expect.anything());
  });
});

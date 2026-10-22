import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();

// Mock all dependencies BEFORE importing the controller
jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
    models: {}
  }
}));

jest.mock('@/services/billing/stripeService', () => ({
  __esModule: true,
  stripeService: {
    listSubscriptionsForCustomer: jest.fn(),
    createTopupSession: jest.fn(),
    createPortalSession: jest.fn(),
    retrieveSubscription: jest.fn(),
    cancelSubscriptionAtPeriodEnd: jest.fn(),
    reactivateSubscription: jest.fn(),
    retrieveCheckoutSession: jest.fn(),
    createCustomer: jest.fn(),
    constructWebhookEvent: jest.fn(),
  }
}));

jest.mock('@/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: {
    getBalance: jest.fn(),
  },
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: jest.fn() }
}));

jest.mock('@/db/models/User', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), create: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/SubscriptionPlan', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn(), create: jest.fn(), init: jest.fn(), update: jest.fn() }
}));

jest.mock('@/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: { findAndCountAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), init: jest.fn() }
}));

jest.mock('@/db/models/ModelPricing', () => ({
  __esModule: true,
  default: { findAll: jest.fn(), init: jest.fn() }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
}));

jest.mock('@/config/environment', () => ({
  config: {
    database: { host: 'localhost', port: 5432, username: 'test', password: 'test', database: 'test' },
    auth: {
      jwtSecret: 'test-secret',
      jwtExpiresIn: '1h',
      auth0: {
        domain: 'test.auth0.com',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        audience: 'test-audience',
        callbackUrl: 'http://localhost:3001/callback'
      }
    }
  }
}));

// Now import after mocks are set up
import { createCheckoutSession, createTopup, getSubscriptionDetails, getTokenBalance, getTopupStatus, getTransactionHistory, getTrialStatus, initializeTrial, processChatMessage } from '@/api/controllers/billingController';
import { tokenTrackingService } from '@/services/billing/tokenTrackingService';
import TokenTransaction from '@/db/models/TokenTransaction';
import { stripeService } from '@/services/billing/stripeService';
import { userService } from '@/services/userService';
import User from '@/db/models/User';
import SubscriptionPlan from '@/db/models/SubscriptionPlan';

type MockFn = jest.Mock<any>;

const mockListSubscriptionsForCustomer = stripeService.listSubscriptionsForCustomer as MockFn;
const mockGetUserByAuth0Id = userService.getUserByAuth0Id as MockFn;
const mockUserFindByPk = User.findByPk as MockFn;
const mockSubscriptionPlanFindByPk = SubscriptionPlan.findByPk as MockFn;

// Helper to build a mock Stripe subscription
const buildMockStripeSubscription = (overrides: Record<string, any> = {}) => ({
  id: 'sub_test_123',
  status: 'active',
  cancel_at_period_end: false,
  start_date: 1700000000,
  billing_cycle_anchor: 1702678400,
  items: {
    data: [{
      id: 'si_test_123',
      current_period_start: 1700000000,
      current_period_end: 1702678400,
      price: {
        unit_amount: 2900,
        product: 'prod_test_123'
      }
    }]
  },
  ...overrides
});

describe('Billing Controller - getSubscriptionDetails', () => {
  let req: any;
  let res: any;
  let next: any;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      user: { userId: 'auth0|test-user-123' }
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };

    next = jest.fn();
  });

  it('returns 401 when no userId on request', async () => {
    req.user = undefined;

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      status: 'error',
      message: 'User authentication required'
    });
  });

  it('returns 404 when user not found in database', async () => {
    mockGetUserByAuth0Id.mockResolvedValue(null);

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      status: 'error',
      message: 'User not found'
    });
  });

  it('returns hasSubscription: false and isNewUser: true for user without stripeCustomerId', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid-123' });
    mockUserFindByPk.mockResolvedValue({
      stripeCustomerId: null,
      subscriptionStatus: 'none',
      subscriptionPlanId: null,
      balanceUsdMicros: 0,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false
    });

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      status: 'success',
      data: {
        hasSubscription: false,
        isNewUser: true,
        source: 'cache',
        subscriptions: null,
        subscription: null
      }
    });
    // Stripe should NOT be called for new users
    expect(mockListSubscriptionsForCustomer).not.toHaveBeenCalled();
  });

  it('returns hasSubscription: true with Stripe subscription data for active subscriber', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid-123' });
    mockUserFindByPk.mockResolvedValue({
      stripeCustomerId: 'cus_test_123',
      subscriptionStatus: 'active',
      subscriptionPlanId: 'plan-uuid-123',
      balanceUsdMicros: 1580000,
      currentPeriodStart: new Date('2023-11-14'),
      currentPeriodEnd: new Date('2023-12-14'),
      cancelAtPeriodEnd: false
    });

    const mockStripeSubscription = buildMockStripeSubscription();
    mockListSubscriptionsForCustomer.mockResolvedValue([mockStripeSubscription]);

    mockSubscriptionPlanFindByPk.mockResolvedValue({
      id: 'plan-uuid-123',
      name: 'Pro',
      priceCents: 2900
    });

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const responseCall = res.json.mock.calls[0][0];
    expect(responseCall.status).toBe('success');
    expect(responseCall.data.hasSubscription).toBe(true);
    expect(responseCall.data.isNewUser).toBe(false);
    expect(responseCall.data.source).toBe('stripe');
    expect(Array.isArray(responseCall.data.subscriptions)).toBe(true);
    expect(responseCall.data.subscriptions).toHaveLength(1);
    expect(responseCall.data.subscriptions[0].planName).toBe('Pro');
    expect(responseCall.data.subscriptions[0].status).toBe('active');
    expect(responseCall.data.subscription).not.toBeNull();
    expect(responseCall.data.subscription.id).toBe('sub_test_123');
    expect(responseCall.data.subscription.planName).toBe('Pro');
    expect(responseCall.data.subscription.cancelAtPeriodEnd).toBe(false);
  });

  it('returns hasSubscription: false when all subscriptions are past_due', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid-123' });
    mockUserFindByPk.mockResolvedValue({
      stripeCustomerId: 'cus_test_123',
      subscriptionStatus: 'past_due',
      subscriptionPlanId: null,
      balanceUsdMicros: 0,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false
    });

    const mockStripeSubscription = buildMockStripeSubscription({ status: 'past_due' });
    mockListSubscriptionsForCustomer.mockResolvedValue([mockStripeSubscription]);
    mockSubscriptionPlanFindByPk.mockResolvedValue(null);

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const responseCall = res.json.mock.calls[0][0];
    expect(responseCall.data.hasSubscription).toBe(false);
    expect(responseCall.data.source).toBe('stripe');
    expect(responseCall.data.subscriptions).toHaveLength(1);
    expect(responseCall.data.subscriptions[0].status).toBe('past_due');
  });

  it('falls back to database when Stripe API fails', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid-123' });
    mockUserFindByPk.mockResolvedValue({
      stripeCustomerId: 'cus_test_123',
      subscriptionStatus: 'active',
      subscriptionPlanId: 'plan-uuid-123',
      balanceUsdMicros: 1580000,
      currentPeriodStart: new Date('2023-11-14'),
      currentPeriodEnd: new Date('2023-12-14'),
      cancelAtPeriodEnd: false
    });

    mockListSubscriptionsForCustomer.mockRejectedValue(new Error('Stripe API unavailable'));

    mockSubscriptionPlanFindByPk.mockResolvedValue({
      id: 'plan-uuid-123',
      name: 'Starter',
      priceCents: 900
    });

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const responseCall = res.json.mock.calls[0][0];
    expect(responseCall.data.source).toBe('cache');
    expect(responseCall.data.hasSubscription).toBe(true);
    expect(responseCall.data.isNewUser).toBe(false);
    expect(Array.isArray(responseCall.data.subscriptions)).toBe(true);
    expect(responseCall.data.subscriptions[0].planName).toBe('Starter');
    expect(responseCall.data.subscription).not.toBeNull();
  });

  it('returns hasSubscription: true for cancel-at-period-end subscriptions (active status)', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid-123' });
    mockUserFindByPk.mockResolvedValue({
      stripeCustomerId: 'cus_test_123',
      subscriptionStatus: 'active',
      subscriptionPlanId: 'plan-uuid-123',
      balanceUsdMicros: 948000,
      currentPeriodStart: new Date('2023-11-14'),
      currentPeriodEnd: new Date('2023-12-14'),
      cancelAtPeriodEnd: true
    });

    // cancel_at_period_end=true but status still 'active' — user paid, honor until expiry
    const mockStripeSubscription = buildMockStripeSubscription({
      status: 'active',
      cancel_at_period_end: true
    });
    mockListSubscriptionsForCustomer.mockResolvedValue([mockStripeSubscription]);

    mockSubscriptionPlanFindByPk.mockResolvedValue({
      id: 'plan-uuid-123',
      name: 'Pro',
      priceCents: 2900
    });

    await getSubscriptionDetails(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const responseCall = res.json.mock.calls[0][0];
    // active + cancel_at_period_end: hasSubscription should be TRUE
    expect(responseCall.data.hasSubscription).toBe(true);
    expect(responseCall.data.source).toBe('stripe');
    expect(responseCall.data.subscription.cancelAtPeriodEnd).toBe(true);
    expect(responseCall.data.subscription.status).toBe('active');
  });
});

describe('Billing Controller - the dollar wallet (Issue #34)', () => {
  let req: any;
  let res: any;
  let next: any;
  const mockGetBalance = tokenTrackingService.getBalance as MockFn;
  const mockFindAndCountAll = TokenTransaction.findAndCountAll as MockFn;
  type JsonBody = { data: Record<string, unknown> & { transactions?: Array<{ amountUsd: string }> }; message: string };
  const firstJson = () => (res.json as MockFn).mock.calls[0][0] as JsonBody;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.PRICE_QUERY_USD;
    req = { user: { userId: 'auth0|test-user-123' }, body: {}, query: {} };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    next = jest.fn();
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-1' });
  });

  it('GET /balance: dollars only, floored to the cent, with the exact value', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 4_987_654, subscriptionStatus: 'none' });
    await getTokenBalance(req, res, next);
    expect(res.json).toHaveBeenCalledWith({
      status: 'success',
      data: { balanceUsdMicros: 4_987_654, balanceUsd: '4.98', balanceUsdExact: '4.987654', subscriptionStatus: 'none' },
    });
  });

  it('GET /transactions: the ledger in signed exact dollars', async () => {
    mockFindAndCountAll.mockResolvedValue({
      count: 3,
      rows: [
        { id: 't1', transactionType: 'chat_fee', amountUsdMicros: -20_000, description: 'Channel chat answer m1', createdAt: 'd1' },
        { id: 't2', transactionType: 'signup_credit', amountUsdMicros: 5_000_000, description: 'Starting balance: $5.00', createdAt: 'd2' },
        { id: 't3', transactionType: 'balance_conversion', amountUsdMicros: 0, description: null, createdAt: 'd3' },
      ],
    });
    await getTransactionHistory(req, res, next);
    expect(mockFindAndCountAll).toHaveBeenCalledWith(expect.objectContaining({ attributes: ['id', 'transactionType', 'amountUsdMicros', 'description', 'createdAt'] }));
    expect(firstJson().data.transactions?.map(t => t.amountUsd)).toEqual(['-0.02', '5.00', '0.00']);
  });

  it('R5 pre-flight: under the fee answers 402 with the D1 copy and debits nothing', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 19_999, subscriptionStatus: 'none' });
    req.body = { message: 'hi', chatSessionId: 's1', estimatedTokens: 999999 };

    await processChatMessage(req, res, next);

    expect(res.status).toHaveBeenCalledWith(402);
    expect(res.json).toHaveBeenCalledWith({
      status: 'error',
      code: 'INSUFFICIENT_BALANCE',
      title: 'Insufficient balance',
      message: 'This costs $0.02; your balance is $0.01.',
      data: { price_usd: '0.02', balance_usd: '0.019999' },
    });
    // the mock exposes only getBalance: nothing could have been debited
    expect(Object.keys(tokenTrackingService)).toEqual(['getBalance']);
  });

  it('R5 pre-flight: exactly the fee passes with 200 and the balance (the client estimate is ignored)', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 20_000, subscriptionStatus: 'none' });
    req.body = { message: 'hi', chatSessionId: 's1', estimatedTokens: 999999 };

    await processChatMessage(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      status: 'success',
      data: { priceUsd: '0.02', balanceUsdMicros: 20_000, balanceUsd: '0.02', balanceUsdExact: '0.02', subscriptionStatus: 'none' },
    });
  });

  it('R5 pre-flight: an account carrying payment_required is refused even with funds', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 5_000_000, subscriptionStatus: 'payment_required' });
    req.body = { message: 'hi', chatSessionId: 's1' };

    await processChatMessage(req, res, next);

    expect(res.status).toHaveBeenCalledWith(402);
    expect(firstJson().message).toBe('Your account needs a top-up before it can be charged; your balance is $5.00.');
  });

  it.each([
    [5_000_000, 'none', 'funded'],
    [999_999, 'none', 'low'],
    [0, 'none', 'empty'],
    [5_000_000, 'payment_required', 'payment_required'],
  ])('GET /trial-status is the balance notice: %p micros, %s -> %s', async (micros, subscriptionStatus, status) => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: micros, subscriptionStatus });
    await getTrialStatus(req, res, next);
    expect(firstJson().data).toMatchObject({ status, balanceUsdMicros: micros });
  });

  it('POST /initialize-trial is retired: it grants nothing and returns the balance', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
    await initializeTrial(req, res, next);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(firstJson().data).toMatchObject({ balanceUsd: '5.00' });
  });
});

describe('Billing Controller - top-ups (Issue #34 P2)', () => {
  let req: any;
  let res: any;
  let next: any;
  const mockCreateTopupSession = stripeService.createTopupSession as MockFn;
  const mockGetBalance = tokenTrackingService.getBalance as MockFn;
  const mockTtFindOne = TokenTransaction.findOne as MockFn;
  type JsonBody = { status: string; code?: string; message?: string; data: Record<string, unknown> };
  const firstJson = () => (res.json as MockFn).mock.calls[0][0] as JsonBody;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.APP_BASE_URL;
    req = { user: { userId: 'auth0|test-user-123' }, body: {}, query: {}, protocol: 'https', get: () => 'app.test' };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    next = jest.fn();
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-1' });
    mockCreateTopupSession.mockResolvedValue({ sessionId: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' });
  });

  it.each([
    [10, 1_000, 10_000_000],
    [25, 2_500, 25_000_000],
    [100, 10_000, 100_000_000],
  ])('tier %p maps on the server to %p cents', async (tier, amountCents, usdMicros) => {
    req.body = { tier };
    await createTopup(req, res, next);

    expect(mockCreateTopupSession).toHaveBeenCalledWith('user-1', { tier, amountCents, usdMicros },
      'https://app.test/settings/billing', 'https://app.test/settings/billing');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(firstJson().data).toMatchObject({ sessionId: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1', tier });
  });

  it('an amount sent by the client is ignored: the price comes from the tier', async () => {
    req.body = { tier: 10, amount: 1, amountCents: 1, unit_amount: 1, usdMicros: 1, price_data: { unit_amount: 1 } };
    await createTopup(req, res, next);
    expect(mockCreateTopupSession).toHaveBeenCalledWith('user-1', { tier: 10, amountCents: 1_000, usdMicros: 10_000_000 }, expect.any(String), expect.any(String));
  });

  it.each([undefined, 0, 5, 50, 1000, -10, 10.5, 'ten', '10.00', null])('tier %p is a 400 and no session is created', async (tier) => {
    req.body = tier === undefined ? {} : { tier };
    await createTopup(req, res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(firstJson()).toMatchObject({ code: 'INVALID_TOPUP_TIER', message: 'Choose a top-up of $10, $25, $100.' });
    expect(mockCreateTopupSession).not.toHaveBeenCalled();
  });

  it('the retired subscription checkout answers 410 and points to top-ups', async () => {
    req.body = { surface: 'creator', priceId: 'price_creator' };
    await createCheckoutSession(req, res);
    expect(res.status).toHaveBeenCalledWith(410);
    expect(firstJson()).toMatchObject({ code: 'SUBSCRIPTIONS_RETIRED' });
    expect(firstJson().message).toContain('POST /api/billing/topup');
    expect(mockCreateTopupSession).not.toHaveBeenCalled();
  });

  it('GET /topup/status: credited once the webhook wrote the row for this user and session', async () => {
    req.query = { session_id: 'cs_test_1' };
    mockTtFindOne.mockResolvedValue({ amountUsdMicros: 25_000_000 });
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 30_000_000, subscriptionStatus: 'none' });

    await getTopupStatus(req, res, next);

    expect(mockTtFindOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', transactionType: 'topup', stripeCheckoutSessionId: 'cs_test_1' },
      attributes: ['amountUsdMicros'],
    });
    expect(firstJson().data).toMatchObject({ credited: true, amountUsd: '25.00', balanceUsd: '30.00' });
  });

  it('GET /topup/status: not yet credited (or another user\'s session) reads as not credited', async () => {
    req.query = { session_id: 'cs_test_other' };
    mockTtFindOne.mockResolvedValue(null);
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });

    await getTopupStatus(req, res, next);

    expect(firstJson().data).toMatchObject({ credited: false, amountUsd: null, balanceUsd: '5.00' });
  });

  it.each([undefined, '', 'pi_123', 'cs_bad id', ['cs_a', 'cs_b']])('GET /topup/status: session_id %p is a 400', async (session_id) => {
    req.query = { session_id };
    await getTopupStatus(req, res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockTtFindOne).not.toHaveBeenCalled();
  });
});

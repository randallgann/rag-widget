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
    validatePriceId: jest.fn(),
    createCheckoutSession: jest.fn(),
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
    getTokenBalance: jest.fn(),
    consumeTokens: jest.fn(),
    initializeTrial: jest.fn(),
  },
  InsufficientTokensError: class InsufficientTokensError extends Error {
    required: number;
    available: number;
    trialTokens: number;
    paidTokens: number;
    constructor(required: number, available: number, trialTokens: number, paidTokens: number) {
      super('Insufficient tokens');
      this.required = required;
      this.available = available;
      this.trialTokens = trialTokens;
      this.paidTokens = paidTokens;
    }
  }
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
  default: { findAndCountAll: jest.fn(), create: jest.fn(), init: jest.fn() }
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
import { getSubscriptionDetails } from '@/api/controllers/billingController';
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
      tokenBalance: 0,
      trialTokensRemaining: 10000,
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
      tokenBalance: 5000,
      trialTokensRemaining: 0,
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
      tokenBalance: 0,
      trialTokensRemaining: 0,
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
      tokenBalance: 5000,
      trialTokensRemaining: 0,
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
      tokenBalance: 3000,
      trialTokensRemaining: 0,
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

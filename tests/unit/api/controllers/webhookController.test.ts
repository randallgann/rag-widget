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
    addTokens: jest.fn(),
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

type MockFn = jest.Mock<any>;

const mockUserFindByPk = User.findByPk as MockFn;
const mockUserFindOne = User.findOne as MockFn;
const mockPlanFindOne = SubscriptionPlan.findOne as MockFn;
const mockPlanFindByPk = SubscriptionPlan.findByPk as MockFn;
const mockConstructEvent = stripeService.constructWebhookEvent as MockFn;

describe('webhookController - product_surface integration (Phase 16 Plan 02)', () => {
  let req: any;
  let res: any;

  beforeEach(() => {
    jest.clearAllMocks();
    req = { headers: { 'stripe-signature': 'sig_test' }, body: Buffer.from('raw') };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };
  });

  // ------- checkout.session.completed -------

  it('writes productSurface=creator on checkout.session.completed for Creator plan', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    const fakeUser = {
      id: 'user-1',
      stripeCustomerId: null,
      productSurface: 'studio',
      update: userUpdate,
    };
    mockUserFindByPk.mockResolvedValue(fakeUser);
    mockPlanFindOne.mockResolvedValue({ id: 'plan-creator', productSurface: 'creator', stripePriceId: 'price_creator' });

    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_1',
          customer: 'cus_1',
          metadata: { userId: 'user-1', priceId: 'price_creator' },
        },
      },
    });

    await handleStripeWebhook(req, res);

    expect(mockPlanFindOne).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stripePriceId: 'price_creator' })
    }));
    const surfaceCall = userUpdate.mock.calls.find((args: any[]) => args[0] && args[0].productSurface === 'creator');
    expect(surfaceCall).toBeTruthy();
  });

  it('does NOT write productSurface when checkout maps to legacy plan with productSurface=null', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    const fakeUser = {
      id: 'user-2',
      stripeCustomerId: 'cus_existing',
      productSurface: 'studio',
      update: userUpdate,
    };
    mockUserFindByPk.mockResolvedValue(fakeUser);
    mockPlanFindOne.mockResolvedValue({ id: 'plan-legacy', productSurface: null, stripePriceId: 'price_legacy' });

    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_2',
          customer: 'cus_existing',
          metadata: { userId: 'user-2', priceId: 'price_legacy' },
        },
      },
    });

    await handleStripeWebhook(req, res);

    const surfaceCall = userUpdate.mock.calls.find((args: any[]) => args[0] && 'productSurface' in args[0]);
    expect(surfaceCall).toBeFalsy();
  });

  it('is idempotent: when user.productSurface already equals plan.productSurface, no surface update', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    const fakeUser = {
      id: 'user-3',
      stripeCustomerId: 'cus_3',
      productSurface: 'creator',
      update: userUpdate,
    };
    mockUserFindByPk.mockResolvedValue(fakeUser);
    mockPlanFindOne.mockResolvedValue({ id: 'plan-creator', productSurface: 'creator', stripePriceId: 'price_creator' });

    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_3',
          customer: 'cus_3',
          metadata: { userId: 'user-3', priceId: 'price_creator' },
        },
      },
    });

    await handleStripeWebhook(req, res);

    const surfaceCall = userUpdate.mock.calls.find((args: any[]) => args[0] && 'productSurface' in args[0]);
    expect(surfaceCall).toBeFalsy();
  });

  // ------- customer.subscription.updated -------

  it('writes productSurface=studio in updateData on customer.subscription.updated for Studio plan', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    const fakeUser = {
      id: 'user-4',
      subscriptionPlanId: 'plan-existing',
      tokenBalance: 0,
      update: userUpdate,
    };
    mockUserFindOne.mockResolvedValue(fakeUser);
    mockPlanFindOne.mockResolvedValue({ id: 'plan-studio', productSurface: 'studio', stripePriceId: 'price_studio', tokensIncluded: 1000, name: 'Studio' });
    mockPlanFindByPk.mockResolvedValue({ id: 'plan-existing', tokensIncluded: 1000, name: 'Existing' });

    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_test_4',
          status: 'active',
          cancel_at_period_end: false,
          start_date: 1700000000,
          billing_cycle_anchor: 1702678400,
          metadata: { userId: 'user-4' },
          items: {
            data: [{
              id: 'si_test',
              current_period_start: 1700000000,
              current_period_end: 1702678400,
              price: { id: 'price_studio' },
            }],
          },
        },
      },
    });

    await handleStripeWebhook(req, res);

    expect(userUpdate).toHaveBeenCalled();
    const updateData = userUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(updateData.productSurface).toBe('studio');
  });

  it('does NOT include productSurface in updateData on customer.subscription.updated for legacy plan', async () => {
    const userUpdate = jest.fn<any>().mockResolvedValue(undefined);
    const fakeUser = {
      id: 'user-5',
      subscriptionPlanId: 'plan-existing',
      tokenBalance: 0,
      update: userUpdate,
    };
    mockUserFindOne.mockResolvedValue(fakeUser);
    mockPlanFindOne.mockResolvedValue({ id: 'plan-legacy', productSurface: null, stripePriceId: 'price_legacy', tokensIncluded: 1000, name: 'Legacy' });
    mockPlanFindByPk.mockResolvedValue({ id: 'plan-existing', tokensIncluded: 1000, name: 'Existing' });

    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_test_5',
          status: 'active',
          cancel_at_period_end: false,
          start_date: 1700000000,
          billing_cycle_anchor: 1702678400,
          metadata: { userId: 'user-5' },
          items: {
            data: [{
              id: 'si_test',
              current_period_start: 1700000000,
              current_period_end: 1702678400,
              price: { id: 'price_legacy' },
            }],
          },
        },
      },
    });

    await handleStripeWebhook(req, res);

    expect(userUpdate).toHaveBeenCalled();
    const updateData = userUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect('productSurface' in updateData).toBe(false);
  });
});

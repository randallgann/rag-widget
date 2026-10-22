import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P2: a top-up is a one-time, card-only Checkout payment whose price is built inline
 * from the server's tier table. No Stripe Price objects, so nothing to set up in Stripe.
 */

const mockSessionsCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockCustomersCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: (...a: unknown[]) => mockSessionsCreate(...a) } },
    customers: { create: (...a: unknown[]) => mockCustomersCreate(...a) },
  })),
}));

const mockFindByPk = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockFindByPk(...a) },
}));
jest.mock('../../../../src/db/models/SubscriptionPlan', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

process.env.STRIPE_SECRET_KEY = 'unit-test-placeholder-not-a-key'; // the Stripe client is mocked

import { StripeService } from '../../../../src/services/billing/stripeService';
import { topupAmountForTier } from '../../../../src/services/billing/topups';

beforeEach(() => {
  jest.clearAllMocks();
  mockSessionsCreate.mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' });
});

describe('StripeService.createTopupSession', () => {
  it('creates a card-only payment session priced inline, with user, tier and amount in metadata', async () => {
    mockFindByPk.mockResolvedValue({ id: 'u1', stripeCustomerId: 'cus_existing' });

    const result = await new StripeService().createTopupSession('u1', topupAmountForTier(25)!, 'https://app.test/settings/billing', 'https://app.test/settings/billing');

    expect(result).toEqual({ sessionId: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' });
    expect(mockSessionsCreate).toHaveBeenCalledWith({
      customer: 'cus_existing',
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        quantity: 1,
        price_data: { currency: 'usd', unit_amount: 2_500, product_data: { name: 'LLMExpert balance top-up' } },
      }],
      success_url: 'https://app.test/settings/billing?topup=success&session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://app.test/settings/billing?topup=cancelled',
      metadata: { user_id: 'u1', tier: '25', amount_usd_micros: '25000000' },
    });
    expect(mockCustomersCreate).not.toHaveBeenCalled();
  });

  it('reuses the existing customer creation for a user without a Stripe customer', async () => {
    const update = jest.fn(() => Promise.resolve());
    mockFindByPk.mockResolvedValue({ id: 'u2', email: 'u2@example.com', name: 'U2', auth0Id: 'auth0|u2', stripeCustomerId: null, update });
    mockCustomersCreate.mockResolvedValue({ id: 'cus_new' });

    await new StripeService().createTopupSession('u2', topupAmountForTier(10)!, 'https://a/b', 'https://a/b');

    expect(mockCustomersCreate).toHaveBeenCalledWith({ email: 'u2@example.com', name: 'U2', metadata: { auth0_id: 'auth0|u2', user_id: 'u2' } });
    expect(update).toHaveBeenCalledWith({ stripeCustomerId: 'cus_new' });
    expect(mockSessionsCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_new' }));
  });

  it('has no subscription Checkout any more', () => {
    const service = new StripeService() as unknown as Record<string, unknown>;
    expect(service.createCheckoutSession).toBeUndefined();
    expect(service.validatePriceId).toBeUndefined();
  });
});

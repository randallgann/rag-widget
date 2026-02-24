import Stripe from 'stripe';
import User from '../../db/models/User';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import { logger } from '../../config/logger';

// Get allowed price IDs from database - prevents price tampering
const getAllowedPriceIdsFromDb = async (): Promise<string[]> => {
  const plans = await SubscriptionPlan.findAll({
    where: { isActive: true },
    attributes: ['stripePriceId']
  });
  return plans
    .map(plan => plan.stripePriceId)
    .filter((id): id is string => Boolean(id));
};

export class StripeService {
  private stripe: Stripe;

  constructor() {
    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      throw new Error('STRIPE_SECRET_KEY environment variable is required');
    }

    this.stripe = new Stripe(secretKey, {
      apiVersion: '2025-07-30.basil',
    });
  }

  /**
   * Validate that a price ID is in the allowed list (from database)
   */
  async validatePriceId(priceId: string): Promise<boolean> {
    const allowedPriceIds = await getAllowedPriceIdsFromDb();
    return allowedPriceIds.includes(priceId);
  }

  /**
   * Create a checkout session for subscription
   */
  async createCheckoutSession(
    userId: string,
    priceId: string,
    successUrl: string,
    cancelUrl: string
  ): Promise<{ sessionId: string; url: string }> {
    try {
      // Validate price ID
      if (!await this.validatePriceId(priceId)) {
        throw new Error('Invalid price ID');
      }

      const user = await User.findByPk(userId);
      if (!user) {
        throw new Error('User not found');
      }

      // Ensure Stripe customer exists
      let customerId = user.stripeCustomerId;
      if (!customerId) {
        const customer = await this.stripe.customers.create({
          email: user.email,
          name: user.name,
          metadata: {
            auth0_id: user.auth0Id,
            user_id: userId
          }
        });
        customerId = customer.id;
        await user.update({ stripeCustomerId: customerId });
      }

      const session = await this.stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'subscription',
        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],
        success_url: `${successUrl}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: cancelUrl,
        // No trial_period_days - we use token-based trials
        subscription_data: {
          metadata: {
            userId,
          },
        },
        metadata: {
          userId,
        },
      });

      if (!session.url) {
        throw new Error('Failed to create checkout session URL');
      }

      logger.info(`Created checkout session ${session.id} for user ${userId}`);

      return {
        sessionId: session.id,
        url: session.url,
      };
    } catch (error: any) {
      logger.error('Error creating checkout session:', error);
      throw error;
    }
  }

  /**
   * Create a customer portal session for subscription management
   */
  async createPortalSession(
    userId: string,
    returnUrl: string
  ): Promise<{ url: string }> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new Error('User not found');
      }

      if (!user.stripeCustomerId) {
        throw new Error('User does not have a Stripe customer ID');
      }

      const session = await this.stripe.billingPortal.sessions.create({
        customer: user.stripeCustomerId,
        return_url: returnUrl,
      });

      logger.info(`Created portal session for user ${userId}`);

      return {
        url: session.url,
      };
    } catch (error: any) {
      logger.error('Error creating portal session:', error);
      throw error;
    }
  }

  /**
   * List all subscriptions for a customer
   */
  async listSubscriptionsForCustomer(customerId: string): Promise<Stripe.Subscription[]> {
    try {
      const response = await this.stripe.subscriptions.list({
        customer: customerId,
        limit: 10,
      });
      return response.data;
    } catch (error: any) {
      logger.error('Error listing subscriptions for customer:', error);
      throw error;
    }
  }

  /**
   * Retrieve a subscription from Stripe
   */
  async retrieveSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    try {
      return await this.stripe.subscriptions.retrieve(subscriptionId);
    } catch (error: any) {
      logger.error('Error retrieving subscription:', error);
      throw error;
    }
  }

  /**
   * Cancel a subscription at period end
   */
  async cancelSubscriptionAtPeriodEnd(subscriptionId: string): Promise<Stripe.Subscription> {
    try {
      return await this.stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
    } catch (error: any) {
      logger.error('Error canceling subscription:', error);
      throw error;
    }
  }

  /**
   * Reactivate a canceled subscription (undo cancel_at_period_end)
   */
  async reactivateSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    try {
      return await this.stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: false,
      });
    } catch (error: any) {
      logger.error('Error reactivating subscription:', error);
      throw error;
    }
  }

  /**
   * Get checkout session details
   */
  async retrieveCheckoutSession(sessionId: string): Promise<Stripe.Checkout.Session> {
    try {
      return await this.stripe.checkout.sessions.retrieve(sessionId, {
        expand: ['subscription'],
      });
    } catch (error: any) {
      logger.error('Error retrieving checkout session:', error);
      throw error;
    }
  }

  /**
   * Create a Stripe customer for a user
   */
  async createCustomer(userId: string): Promise<string> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new Error('User not found');
      }
      
      if (user.stripeCustomerId) {
        return user.stripeCustomerId;
      }
      
      const customer = await this.stripe.customers.create({
        email: user.email,
        name: user.name,
        metadata: {
          auth0_id: user.auth0Id,
          user_id: userId
        }
      });
      
      await user.update({ stripeCustomerId: customer.id });
      
      logger.info(`Created Stripe customer ${customer.id} for user ${userId}`);
      
      return customer.id;
    } catch (error: any) {
      logger.error('Error creating Stripe customer:', error);
      throw error;
    }
  }
  
  /**
   * Construct webhook event from request
   */
  constructWebhookEvent(body: string | Buffer, signature: string): Stripe.Event {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET environment variable is required');
    }
    
    try {
      return this.stripe.webhooks.constructEvent(body, signature, webhookSecret);
    } catch (error: any) {
      logger.error('Webhook signature verification failed:', error);
      throw new Error('Webhook signature verification failed');
    }
  }
}

export const stripeService = new StripeService();

/**
 * Seed Stripe price IDs from environment variables into the database.
 * This should be called at app startup to ensure subscription plans have their price IDs.
 *
 * Environment variables:
 * - STRIPE_PRICE_STARTER_MONTHLY: Price ID for Starter plan
 * - STRIPE_PRICE_PRO_MONTHLY: Price ID for Pro plan
 * - STRIPE_PRICE_BUSINESS_MONTHLY: Price ID for Business plan
 */
export async function seedStripePriceIds(): Promise<void> {
  const priceMapping: Record<string, string | undefined> = {
    'Starter': process.env.STRIPE_PRICE_STARTER_MONTHLY,
    'Pro': process.env.STRIPE_PRICE_PRO_MONTHLY,
    'Business': process.env.STRIPE_PRICE_BUSINESS_MONTHLY,
  };

  let updated = 0;
  let skipped = 0;

  for (const [planName, priceId] of Object.entries(priceMapping)) {
    if (!priceId) {
      logger.warn(`No Stripe price ID configured for ${planName} plan (STRIPE_PRICE_${planName.toUpperCase()}_MONTHLY)`);
      skipped++;
      continue;
    }

    try {
      const [affectedRows] = await SubscriptionPlan.update(
        { stripePriceId: priceId },
        { where: { name: planName } }
      );

      if (affectedRows > 0) {
        logger.info(`Updated ${planName} plan with Stripe price ID: ${priceId}`);
        updated++;
      } else {
        logger.warn(`No subscription plan found with name: ${planName}`);
      }
    } catch (error: any) {
      logger.error(`Failed to update Stripe price ID for ${planName}:`, error);
    }
  }

  logger.info(`Stripe price ID seeding complete: ${updated} updated, ${skipped} skipped`);
}
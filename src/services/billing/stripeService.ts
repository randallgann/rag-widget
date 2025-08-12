import Stripe from 'stripe';
import User from '../../db/models/User';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import PaymentIntent from '../../db/models/PaymentIntent';
import { logger } from '../../config/logger';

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
   * Create a payment intent for token purchase
   */
  async createPaymentIntent(
    userId: string, 
    tokenAmount: number
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new Error('User not found');
      }
      
      // Calculate price based on token amount
      const plan = await this.getOptimalPlan(tokenAmount);
      const amountCents = plan.priceCents;
      
      // Ensure Stripe customer exists
      if (!user.stripeCustomerId) {
        const customer = await this.stripe.customers.create({
          email: user.email,
          name: user.name,
          metadata: {
            auth0_id: user.auth0Id,
            user_id: userId
          }
        });
        
        await user.update({ stripeCustomerId: customer.id });
      }
      
      const paymentIntent = await this.stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        customer: user.stripeCustomerId || undefined,
        metadata: {
          user_id: userId,
          tokens_to_credit: tokenAmount.toString(),
          plan_name: plan.name
        },
        automatic_payment_methods: { enabled: true }
      });
      
      // Record payment intent in database
      await PaymentIntent.create({
        userId,
        stripePaymentIntentId: paymentIntent.id,
        amountCents,
        tokensToCredit: tokenAmount,
        status: 'created'
      });
      
      logger.info(`Created payment intent ${paymentIntent.id} for user ${userId}: ${tokenAmount} tokens, $${amountCents/100}`);
      
      return {
        clientSecret: paymentIntent.client_secret!,
        paymentIntentId: paymentIntent.id
      };
    } catch (error: any) {
      logger.error('Error creating payment intent:', error);
      throw error;
    }
  }
  
  /**
   * Get the optimal subscription plan for a given token amount
   */
  private async getOptimalPlan(tokenAmount: number): Promise<SubscriptionPlan> {
    const plans = await SubscriptionPlan.findAll({
      where: { isActive: true },
      order: [['tokensIncluded', 'ASC']]
    });
    
    if (plans.length === 0) {
      throw new Error('No active subscription plans found');
    }
    
    // Find the smallest plan that meets or exceeds the token requirement
    let selectedPlan = plans[plans.length - 1]; // Default to largest plan
    
    for (const plan of plans) {
      if (plan.tokensIncluded >= tokenAmount) {
        selectedPlan = plan;
        break;
      }
    }
    
    return selectedPlan;
  }
  
  /**
   * Retrieve a payment intent from Stripe
   */
  async retrievePaymentIntent(paymentIntentId: string): Promise<Stripe.PaymentIntent> {
    try {
      return await this.stripe.paymentIntents.retrieve(paymentIntentId);
    } catch (error: any) {
      logger.error('Error retrieving payment intent:', error);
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
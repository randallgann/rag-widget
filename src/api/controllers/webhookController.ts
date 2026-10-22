import { Request, Response, NextFunction } from 'express';
import Stripe from 'stripe';
import { logger } from '../../config/logger';
import Channel from '../../db/models/Channel';
import PaymentIntent from '../../db/models/PaymentIntent';
import User from '../../db/models/User';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import { LEGACY_MICROS_PER_TOKEN } from '../../services/pricing/pricingService';
import sequelize from '../../config/db';
import { stripeService } from '../../services/billing/stripeService';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';

/**
 * Handle webhook notifications from the kernel service about Qdrant collection status
 * @route POST /api/webhooks/kernel
 */
export const handleKernelWebhook = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { channelId, event, status, error } = req.body;
    
    if (!channelId || !event) {
      return res.status(400).json({
        status: 'error',
        message: 'Missing required fields'
      });
    }
    
    logger.info(`Received kernel webhook for channel ${channelId}, event: ${event}, status: ${status}`);
    
    // Find the channel
    const channel = await Channel.findByPk(channelId);
    
    if (!channel) {
      return res.status(404).json({
        status: 'error',
        message: 'Channel not found'
      });
    }
    
    // Update based on the event type
    switch (event) {
      case 'qdrant-collection-created':
        await channel.update({
          qdrantCollectionStatus: 'created',
          qdrantCollectionCreatedAt: new Date(),
          qdrantCollectionLastUpdated: new Date(),
          qdrantCollectionError: null
        });
        logger.info(`Updated channel ${channelId} with Qdrant collection created status`);
        break;
        
      case 'qdrant-collection-failed':
        await channel.update({
          qdrantCollectionStatus: 'failed',
          qdrantCollectionLastUpdated: new Date(),
          qdrantCollectionError: error || 'Unknown error'
        });
        logger.info(`Updated channel ${channelId} with Qdrant collection failed status`);
        break;
        
      case 'kernel-status-update':
        if (status === 'created') {
          await channel.update({
            kernelStatus: 'created',
            kernelCreatedAt: new Date(),
            kernelLastUpdated: new Date(),
            kernelError: null
          });
          logger.info(`Updated channel ${channelId} with kernel created status`);
        } else if (status === 'failed') {
          await channel.update({
            kernelStatus: 'failed',
            kernelLastUpdated: new Date(),
            kernelError: error || 'Unknown error'
          });
          logger.info(`Updated channel ${channelId} with kernel failed status`);
        }
        break;
        
      default:
        logger.warn(`Unknown webhook event: ${event}`);
    }
    
    // Return success
    return res.status(200).json({
      status: 'success',
      message: 'Webhook processed successfully'
    });
  } catch (error) {
    logger.error('Error processing kernel webhook:', error);
    next(error);
  }
};

/**
 * Handle Stripe webhook events
 * @route POST /api/webhooks/stripe
 */
export const handleStripeWebhook = async (req: Request, res: Response): Promise<Response> => {
  const sig = req.headers['stripe-signature'] as string;
  let event: Stripe.Event;
  
  try {
    event = stripeService.constructWebhookEvent(req.body, sig);
  } catch (err: any) {
    logger.error('Webhook signature verification failed:', err);
    return res.status(400).send('Webhook signature verification failed');
  }
  
  try {
    switch (event.type) {
      case 'payment_intent.succeeded':
        await handleSuccessfulPayment(event.data.object as Stripe.PaymentIntent);
        break;

      case 'payment_intent.payment_failed':
        await handleFailedPayment(event.data.object as Stripe.PaymentIntent);
        break;

      case 'payment_intent.canceled':
        await handleCanceledPayment(event.data.object as Stripe.PaymentIntent);
        break;

      case 'checkout.session.completed':
        await handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session);
        break;

      case 'customer.subscription.created':
        await handleSubscriptionCreated(event.data.object as Stripe.Subscription);
        break;

      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(event.data.object as Stripe.Subscription);
        break;

      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
        break;

      case 'invoice.paid':
        await handleInvoicePaid(event.data.object as Stripe.Invoice);
        break;

      case 'invoice.payment_failed':
        await handleInvoicePaymentFailed(event.data.object as Stripe.Invoice);
        break;

      default:
        logger.info(`Unhandled event type: ${event.type}`);
    }

    return res.json({ received: true });
  } catch (error: any) {
    logger.error('Error processing webhook:', error);
    return res.status(500).send('Webhook processing failed');
  }
};

/**
 * Handle successful payment
 */
const handleSuccessfulPayment = async (paymentIntent: Stripe.PaymentIntent): Promise<void> => {
  try {
    const userId = paymentIntent.metadata.user_id;
    const tokensToCredit = parseInt(paymentIntent.metadata.tokens_to_credit);
    
    if (!userId || !tokensToCredit) {
      logger.error('Missing required metadata in payment intent:', paymentIntent.id);
      return;
    }
    
    // Update payment intent status in database
    await PaymentIntent.update(
      { 
        status: 'succeeded', 
        completedAt: new Date(),
        metadata: paymentIntent.metadata 
      },
      { where: { stripePaymentIntentId: paymentIntent.id } }
    );
    
    // Legacy token pack (dead path, removed in Issue #34 P2): credited in dollars at the old rate.
    await tokenTrackingService.creditBalance(
      userId,
      tokensToCredit * LEGACY_MICROS_PER_TOKEN,
      'purchase',
      `Purchase: ${paymentIntent.id}`,
      { stripeChargeId: paymentIntent.id }
    );

    logger.info(`Credited payment ${paymentIntent.id} to user ${userId}`);
  } catch (error: any) {
    logger.error('Error handling successful payment:', error);
    throw error;
  }
};

/**
 * Handle failed payment
 */
const handleFailedPayment = async (paymentIntent: Stripe.PaymentIntent): Promise<void> => {
  try {
    const userId = paymentIntent.metadata.user_id;
    
    // Update payment intent status
    await PaymentIntent.update(
      { 
        status: 'failed',
        metadata: paymentIntent.metadata 
      },
      { where: { stripePaymentIntentId: paymentIntent.id } }
    );
    
    // TODO: Notify user of payment failure via WebSocket
    // const io = getSocketIOInstance();
    // if (io && userId) {
    //   io.to(`user_${userId}`).emit('paymentFailed', {
    //     paymentIntentId: paymentIntent.id,
    //     message: 'Payment failed. Please try again.'
    //   });
    // }
    
    logger.warn(`Payment failed for user ${userId}, payment intent ${paymentIntent.id}`);
  } catch (error: any) {
    logger.error('Error handling failed payment:', error);
    throw error;
  }
};

/**
 * Handle canceled payment
 */
const handleCanceledPayment = async (paymentIntent: Stripe.PaymentIntent): Promise<void> => {
  try {
    // Update payment intent status
    await PaymentIntent.update(
      { 
        status: 'canceled',
        metadata: paymentIntent.metadata 
      },
      { where: { stripePaymentIntentId: paymentIntent.id } }
    );
    
    logger.info(`Payment canceled: ${paymentIntent.id}`);
  } catch (error: any) {
    logger.error('Error handling canceled payment:', error);
    throw error;
  }
};

/**
 * Handle checkout.session.completed - user completed checkout
 */
const handleCheckoutCompleted = async (session: Stripe.Checkout.Session): Promise<void> => {
  try {
    const userId = session.metadata?.userId;
    if (!userId) {
      logger.error('No userId in checkout session metadata:', session.id);
      return;
    }

    const user = await User.findByPk(userId);
    if (!user) {
      logger.error(`User not found for checkout session: ${session.id}, userId: ${userId}`);
      return;
    }

    // Update stripeCustomerId if needed
    if (session.customer && !user.stripeCustomerId) {
      const customerId = typeof session.customer === 'string' ? session.customer : session.customer.id;
      await user.update({ stripeCustomerId: customerId });
    }

    // Resolve priceId for product_surface lookup (Phase 16 D-M1)
    // Prefer expanded line items, fall back to metadata.priceId set by createCheckoutSession
    const priceId = (session as any).line_items?.data?.[0]?.price?.id
      || session.metadata?.priceId
      || null;

    if (priceId) {
      const plan = await SubscriptionPlan.findOne({
        where: { stripePriceId: priceId }
      });

      // Only flip surface when the plan row carries a non-null productSurface (D-M2/D-L1)
      // Idempotency: skip the write when the user's current surface already matches (D-M1)
      if (plan && plan.productSurface !== null && user.productSurface !== plan.productSurface) {
        await user.update({ productSurface: plan.productSurface });
        logger.info(`Updated user ${userId} productSurface to ${plan.productSurface} from checkout session ${session.id}`);
      } else if (plan && plan.productSurface === null) {
        logger.info(`Checkout for legacy plan (productSurface=null); leaving user ${userId} surface untouched`);
      }
    } else {
      logger.warn(`No priceId resolvable from checkout session ${session.id}; skipping surface update`);
    }

    logger.info(`Checkout completed for user ${userId}, session ${session.id}`);
  } catch (error: any) {
    logger.error('Error handling checkout completed:', error);
    throw error;
  }
};

/**
 * Handle subscription created - new subscription started
 */
const handleSubscriptionCreated = async (subscription: Stripe.Subscription): Promise<void> => {
  try {
    const userId = subscription.metadata?.userId;
    if (!userId) {
      logger.error('No userId in subscription metadata:', subscription.id);
      return;
    }

    const user = await User.findByPk(userId);
    if (!user) {
      logger.error(`User not found for subscription: ${subscription.id}, userId: ${userId}`);
      return;
    }

    // Get the price ID from the subscription
    const priceId = subscription.items.data[0]?.price?.id;
    if (!priceId) {
      logger.error(`No price ID found in subscription: ${subscription.id}`);
      return;
    }

    // Find the plan by stripe price ID
    const plan = await SubscriptionPlan.findOne({
      where: { stripePriceId: priceId }
    });

    if (!plan) {
      logger.error(`Plan not found for price ID: ${priceId}`);
      return;
    }

    // Update user with subscription details in a transaction
    // In Stripe API 2025-07-30.basil, period dates are on SubscriptionItem, not Subscription
    const firstItem = subscription.items.data[0];
    const periodStart = firstItem?.current_period_start ?? (subscription as any).start_date;
    const periodEnd = firstItem?.current_period_end ?? (subscription as any).billing_cycle_anchor;
    await sequelize.transaction(async (t) => {
      await user.update({
        stripeSubscriptionId: subscription.id,
        subscriptionPlanId: plan.id,
        subscriptionStatus: 'active',
        currentPeriodStart: new Date(periodStart * 1000),
        currentPeriodEnd: new Date(periodEnd * 1000),
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
      }, { transaction: t });

      // Issue #34: the plan's allowance is ADDED to the dollar wallet (never set, so nothing is
      // overwritten), at the old 0.316 USD per 1,000 tokens; once per subscription.
      await tokenTrackingService.creditBalance(
        userId,
        plan.tokensIncluded * LEGACY_MICROS_PER_TOKEN,
        'subscription_grant',
        `Subscription started: ${plan.name}`,
        { idempotencyKey: `subscription:${subscription.id}`, transaction: t }
      );
    });

    logger.info(`Subscription created for user ${userId}: ${plan.name}`);
  } catch (error: any) {
    logger.error('Error handling subscription created:', error);
    throw error;
  }
};

/**
 * Handle subscription updated - plan change, cancellation, etc.
 */
const handleSubscriptionUpdated = async (subscription: Stripe.Subscription): Promise<void> => {
  try {
    // Find user by subscription ID
    const user = await User.findOne({
      where: { stripeSubscriptionId: subscription.id }
    });

    if (!user) {
      // Try to find by metadata userId as fallback
      const userId = subscription.metadata?.userId;
      if (userId) {
        const userByMetadata = await User.findByPk(userId);
        if (userByMetadata) {
          await handleSubscriptionUpdateForUser(userByMetadata, subscription);
          return;
        }
      }
      logger.warn(`User not found for subscription update: ${subscription.id}`);
      return;
    }

    await handleSubscriptionUpdateForUser(user, subscription);
  } catch (error: any) {
    logger.error('Error handling subscription updated:', error);
    throw error;
  }
};

/**
 * Helper to handle subscription update for a user
 */
const handleSubscriptionUpdateForUser = async (user: User, subscription: Stripe.Subscription): Promise<void> => {
  // Get the price ID from the subscription
  const priceId = subscription.items.data[0]?.price?.id;

  // Find the plan by stripe price ID
  let plan = null;
  if (priceId) {
    plan = await SubscriptionPlan.findOne({
      where: { stripePriceId: priceId }
    });
  }

  // Map Stripe status to our status
  const statusMap: Record<string, string> = {
    'active': 'active',
    'past_due': 'past_due',
    'canceled': 'canceled',
    'unpaid': 'unpaid',
    'incomplete': 'incomplete',
    'incomplete_expired': 'canceled',
    'trialing': 'active', // We don't use Stripe trials
    'paused': 'paused',
  };

  const newStatus = statusMap[subscription.status] || 'none';

  // Check if this is an upgrade (plan changed to higher tier)
  const isUpgrade = plan && user.subscriptionPlanId && plan.id !== user.subscriptionPlanId;

  // In Stripe API 2025-07-30.basil, period dates are on SubscriptionItem, not Subscription
  const firstItem = subscription.items.data[0];
  const periodStart = firstItem?.current_period_start ?? (subscription as any).start_date;
  const periodEnd = firstItem?.current_period_end ?? (subscription as any).billing_cycle_anchor;
  await sequelize.transaction(async (t) => {
    const updateData: Partial<User> = {
      subscriptionStatus: newStatus as any,
      currentPeriodStart: new Date(periodStart * 1000),
      currentPeriodEnd: new Date(periodEnd * 1000),
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
    };

    if (plan) {
      updateData.subscriptionPlanId = plan.id;
      // Phase 16 D-M2: only write surface when the plan row carries a non-null productSurface.
      // Legacy plans (Starter/Pro/Business) have productSurface=null and must not flip user surface.
      if (plan.productSurface !== null) {
        updateData.productSurface = plan.productSurface;
      }
    }

    // Handle upgrade: immediately add token difference
    if (isUpgrade && plan) {
      const oldPlan = await SubscriptionPlan.findByPk(user.subscriptionPlanId!);
      if (oldPlan && plan.tokensIncluded > oldPlan.tokensIncluded) {
        // Issue #34: the difference is added to the dollar wallet, under the row lock.
        await tokenTrackingService.creditBalance(
          user.id,
          (plan.tokensIncluded - oldPlan.tokensIncluded) * LEGACY_MICROS_PER_TOKEN,
          'subscription_grant',
          `Plan upgrade from ${oldPlan.name} to ${plan.name}`,
          { transaction: t }
        );
      }
    }

    await user.update(updateData, { transaction: t });
  });

  logger.info(`Subscription updated for user ${user.id}: status=${newStatus}, cancelAtPeriodEnd=${subscription.cancel_at_period_end}`);
};

/**
 * Handle subscription deleted - subscription ended
 */
const handleSubscriptionDeleted = async (subscription: Stripe.Subscription): Promise<void> => {
  try {
    const user = await User.findOne({
      where: { stripeSubscriptionId: subscription.id }
    });

    if (!user) {
      logger.warn(`User not found for subscription deletion: ${subscription.id}`);
      return;
    }

    // Update user status to canceled
    // Note: We keep their tokens until period end (they already paid for them)
    await user.update({
      subscriptionStatus: 'canceled',
      cancelAtPeriodEnd: false, // Clear this flag since subscription is now gone
    });

    logger.info(`Subscription deleted for user ${user.id}`);
  } catch (error: any) {
    logger.error('Error handling subscription deleted:', error);
    throw error;
  }
};

/**
 * Handle invoice.paid - payment succeeded (for renewals)
 */
const handleInvoicePaid = async (invoice: Stripe.Invoice): Promise<void> => {
  try {
    // Use type assertion for Stripe API compatibility
    const invoiceData = invoice as any;

    // Only process subscription invoices
    if (!invoiceData.subscription) {
      return;
    }

    const subscriptionId = typeof invoiceData.subscription === 'string'
      ? invoiceData.subscription
      : invoiceData.subscription.id;

    const user = await User.findOne({
      where: { stripeSubscriptionId: subscriptionId }
    });

    if (!user) {
      logger.warn(`User not found for invoice: ${invoice.id}`);
      return;
    }

    // Skip first invoice (handled by subscription.created)
    if (invoice.billing_reason === 'subscription_create') {
      logger.info(`Skipping first invoice for user ${user.id} (handled by subscription.created)`);
      return;
    }

    // Get the plan
    const plan = await SubscriptionPlan.findByPk(user.subscriptionPlanId!);
    if (!plan) {
      logger.error(`Plan not found for user ${user.id}`);
      return;
    }

    // Monthly renewal (Issue #34): the allowance is ADDED to the dollar wallet, once per invoice.
    await sequelize.transaction(async (t) => {
      await user.update({ subscriptionStatus: 'active' }, { transaction: t });
      await tokenTrackingService.creditBalance(
        user.id,
        plan.tokensIncluded * LEGACY_MICROS_PER_TOKEN,
        'subscription_renewal',
        `Monthly renewal: ${plan.name}`,
        { idempotencyKey: `invoice:${invoice.id}`, transaction: t }
      );
    });

    logger.info(`Invoice paid for user ${user.id}: ${plan.name} renewal credited`);
  } catch (error: any) {
    logger.error('Error handling invoice paid:', error);
    throw error;
  }
};

/**
 * Handle invoice.payment_failed - payment failed
 */
const handleInvoicePaymentFailed = async (invoice: Stripe.Invoice): Promise<void> => {
  try {
    // Use type assertion for Stripe API compatibility
    const invoiceData = invoice as any;

    if (!invoiceData.subscription) {
      return;
    }

    const subscriptionId = typeof invoiceData.subscription === 'string'
      ? invoiceData.subscription
      : invoiceData.subscription.id;

    const user = await User.findOne({
      where: { stripeSubscriptionId: subscriptionId }
    });

    if (!user) {
      logger.warn(`User not found for failed invoice: ${invoice.id}`);
      return;
    }

    // Update status to past_due
    await user.update({
      subscriptionStatus: 'past_due',
    });

    // TODO: Send payment failure notification email

    logger.warn(`Invoice payment failed for user ${user.id}`);
  } catch (error: any) {
    logger.error('Error handling invoice payment failed:', error);
    throw error;
  }
};
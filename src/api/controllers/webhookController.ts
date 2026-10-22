import { Request, Response, NextFunction } from 'express';
import Stripe from 'stripe';
import { logger } from '../../config/logger';
import Channel from '../../db/models/Channel';
import PaymentIntent from '../../db/models/PaymentIntent';
import User from '../../db/models/User';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import { LEGACY_MICROS_PER_TOKEN, microsToUsdString } from '../../services/pricing/pricingService';
import { MICROS_PER_CENT } from '../../services/billing/topups';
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
 * Handle checkout.session.completed.
 *
 * A top-up (Issue #34 P2: mode 'payment', paid) credits the dollar balance once per Checkout
 * session: creditBalance locks the user row, returns early when a ledger row already carries this
 * stripe_checkout_session_id (a Stripe retry), and otherwise adds the money, writes the 'topup' row
 * and clears payment_required, all in one transaction. The amount is Stripe's amount_total (what
 * was actually charged), never the metadata.
 *
 * A subscription-mode session (retired; only a stray late event) keeps its old handling minus the
 * product-surface flip (R2): it records the Stripe customer id.
 */
const handleCheckoutCompleted = async (session: Stripe.Checkout.Session): Promise<void> => {
  try {
    if (session.mode === 'payment') {
      await handleTopupCompleted(session);
      return;
    }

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

    logger.info(`Checkout completed for user ${userId}, session ${session.id}`);
  } catch (error: any) {
    logger.error('Error handling checkout completed:', error);
    throw error;
  }
};

const handleTopupCompleted = async (session: Stripe.Checkout.Session): Promise<void> => {
  if (session.payment_status !== 'paid') {
    logger.info(`Top-up session ${session.id} completed with payment_status=${session.payment_status}; nothing credited`);
    return;
  }

  const userId = session.metadata?.user_id;
  if (!userId) {
    logger.error(`Paid top-up session ${session.id} has no metadata.user_id; nothing credited (reconcile by hand)`);
    return;
  }

  const amountCents = session.amount_total;
  if (!amountCents || amountCents <= 0) {
    logger.error(`Paid top-up session ${session.id} has amount_total=${amountCents}; nothing credited (reconcile by hand)`);
    return;
  }
  const usdMicros = amountCents * MICROS_PER_CENT;

  const expected = Number(session.metadata?.amount_usd_micros);
  if (expected !== usdMicros) {
    logger.warn(`Top-up session ${session.id}: amount_total ${amountCents} cents (${usdMicros} micros) differs from metadata amount_usd_micros=${session.metadata?.amount_usd_micros}; crediting amount_total`);
  }

  const user = await User.findByPk(userId);
  if (!user) {
    logger.error(`Paid top-up session ${session.id} names user ${userId}, who does not exist; nothing credited (reconcile by hand)`);
    return;
  }

  const result = await tokenTrackingService.creditBalance(
    userId,
    usdMicros,
    'topup',
    `Top-up: $${microsToUsdString(usdMicros)}`,
    { stripeCheckoutSessionId: session.id }
  );

  if (result.alreadyCredited) {
    logger.info(`Top-up session ${session.id} was already credited to user ${userId}; nothing added`);
  } else {
    logger.info(`Top-up session ${session.id}: credited ${usdMicros} USD micros to user ${userId}`);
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
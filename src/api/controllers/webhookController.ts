import { Request, Response, NextFunction } from 'express';
import Stripe from 'stripe';
import { logger } from '../../config/logger';
import Channel from '../../db/models/Channel';
import PaymentIntent from '../../db/models/PaymentIntent';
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
        
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await handleSubscriptionUpdate(event.data.object as Stripe.Subscription);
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
    
    // Credit tokens to user account
    await tokenTrackingService.addTokens(userId, tokensToCredit, paymentIntent.id);
    
    logger.info(`Successfully credited ${tokensToCredit} tokens to user ${userId} from payment ${paymentIntent.id}`);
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
 * Handle subscription updates (placeholder for future subscription features)
 */
const handleSubscriptionUpdate = async (subscription: Stripe.Subscription): Promise<void> => {
  try {
    // Placeholder for subscription handling
    // This would be implemented when adding subscription features
    logger.info(`Subscription update received: ${subscription.id}, status: ${subscription.status}`);
  } catch (error: any) {
    logger.error('Error handling subscription update:', error);
    throw error;
  }
};
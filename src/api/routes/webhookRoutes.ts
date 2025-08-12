import express from 'express';
import * as webhookController from '../controllers/webhookController';

const router = express.Router();

/**
 * @route   POST /api/webhooks/kernel
 * @desc    Handle webhook notifications from the kernel service
 * @access  Public - Secured with API key
 */
router.post('/kernel', webhookController.handleKernelWebhook);

/**
 * @route   POST /api/webhooks/stripe
 * @desc    Handle webhook notifications from Stripe
 * @access  Public - Secured with webhook signature verification
 */
router.post('/stripe', express.raw({ type: 'application/json' }), webhookController.handleStripeWebhook);

export default router;
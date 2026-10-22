import express from 'express';
import * as billingController from '../controllers/billingController';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';

const router = express.Router();

/**
 * @route   GET /api/billing/config
 * @desc    Get Stripe configuration (publishable key) for frontend
 * @access  Public
 */
router.get('/config', billingController.getStripeConfig);

/**
 * @route   POST /api/billing/create-checkout-session
 * @desc    Retired (Issue #34 P2): answers 410 Gone, pointing to top-ups
 * @access  Private
 */
router.post('/create-checkout-session', validateAuth0Token, requireAuth, billingController.createCheckoutSession);

/**
 * @route   POST /api/billing/topup
 * @desc    Start a one-time $10/$25/$100 top-up (Stripe Checkout, card); body {tier}
 * @access  Private
 */
router.post('/topup', validateAuth0Token, requireAuth, billingController.createTopup);

/**
 * @route   GET /api/billing/topup/status
 * @desc    Whether the caller's top-up Checkout session has been credited yet
 * @access  Private
 * @query   session_id
 */
router.get('/topup/status', validateAuth0Token, requireAuth, billingController.getTopupStatus);

/**
 * @route   POST /api/billing/create-portal-session
 * @desc    Create a Stripe Customer Portal session
 * @access  Private
 */
router.post('/create-portal-session', validateAuth0Token, requireAuth, billingController.createPortalSession);

/**
 * @route   GET /api/billing/subscription
 * @desc    Get current subscription details for authenticated user
 * @access  Private
 */
router.get('/subscription', validateAuth0Token, requireAuth, billingController.getSubscriptionDetails);

/**
 * @route   GET /api/billing/balance
 * @desc    Get current token balance for authenticated user
 * @access  Private
 */
router.get('/balance', validateAuth0Token, requireAuth, billingController.getTokenBalance);

/**
 * @route   GET /api/billing/plans
 * @desc    Get available subscription plans
 * @access  Private
 */
router.get('/plans', validateAuth0Token, requireAuth, billingController.getSubscriptionPlans);

/**
 * @route   GET /api/billing/model-pricing
 * @desc    Get model pricing/multipliers
 * @access  Public (for pricing display)
 */
router.get('/model-pricing', billingController.getModelPricing);

/**
 * @route   GET /api/billing/transactions
 * @desc    Get token transaction history for authenticated user
 * @access  Private
 * @query   page, limit, type (optional filter by transaction type)
 */
router.get('/transactions', validateAuth0Token, requireAuth, billingController.getTransactionHistory);

/**
 * @route   GET /api/billing/checkout-success
 * @desc    Handle checkout success - verify session
 * @access  Private
 */
router.get('/checkout-success', validateAuth0Token, requireAuth, billingController.handleCheckoutSuccess);

/**
 * @route   POST /api/billing/initialize-trial
 * @desc    Initialize trial for new user
 * @access  Private
 */
router.post('/initialize-trial', validateAuth0Token, requireAuth, billingController.initializeTrial);

/**
 * @route   GET /api/billing/trial-status
 * @desc    Check trial status for authenticated user
 * @access  Private
 */
router.get('/trial-status', validateAuth0Token, requireAuth, billingController.getTrialStatus);

/**
 * @route   POST /api/billing/estimate-tokens
 * @desc    Estimate token cost for a chat message
 * @access  Private
 */
router.post('/estimate-tokens', validateAuth0Token, requireAuth, billingController.estimateTokens);

/**
 * @route   POST /api/billing/process-chat-message
 * @desc    Process chat message with token consumption
 * @access  Private
 */
router.post('/process-chat-message', validateAuth0Token, requireAuth, billingController.processChatMessage);

export default router;
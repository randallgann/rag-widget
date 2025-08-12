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
 * @route   POST /api/billing/create-payment-intent
 * @desc    Create a Stripe payment intent for token purchase
 * @access  Private
 */
router.post('/create-payment-intent', validateAuth0Token, requireAuth, billingController.createPaymentIntent);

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
 * @route   GET /api/billing/transactions
 * @desc    Get token transaction history for authenticated user
 * @access  Private
 * @query   page, limit, type (optional filter by transaction type)
 */
router.get('/transactions', validateAuth0Token, requireAuth, billingController.getTransactionHistory);

/**
 * @route   GET /api/billing/payment-intent/:id
 * @desc    Get payment intent status
 * @access  Private
 */
router.get('/payment-intent/:id', validateAuth0Token, requireAuth, billingController.getPaymentIntentStatus);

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
/**
 * Guardrail Routes
 *
 * API routes for guardrail configuration and analytics.
 * These routes are protected by authentication middleware.
 */

import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getGuardrailConfig,
  updateGuardrailConfig,
  getGuardrailAnalytics,
  testGuardrailClassification
} from '../controllers/guardrailController';

const router = Router();

// All routes require authentication
router.use(validateAuth0Token, requireAuth);

/**
 * GET /api/widgets/:widgetId/guardrails/config
 * Get guardrail configuration for a widget
 */
router.get('/:widgetId/guardrails/config', getGuardrailConfig);

/**
 * PUT /api/widgets/:widgetId/guardrails/config
 * Update guardrail configuration for a widget
 *
 * Body:
 * {
 *   mode?: 'strict' | 'balanced' | 'permissive' | 'disabled',
 *   relevanceThreshold?: number,
 *   customRejectionMessage?: string | null,
 *   blockedPatterns?: string[],
 *   allowedTopics?: string[],
 *   enablePostLLMValidation?: boolean
 * }
 */
router.put('/:widgetId/guardrails/config', updateGuardrailConfig);

/**
 * GET /api/widgets/:widgetId/guardrails/analytics
 * Get guardrail analytics for a widget
 *
 * Query params:
 * - startDate: ISO date string
 * - endDate: ISO date string
 * - groupBy: 'hour' | 'day' | 'week' | 'month' (default: 'day')
 */
router.get('/:widgetId/guardrails/analytics', getGuardrailAnalytics);

/**
 * POST /api/widgets/:widgetId/guardrails/test
 * Test guardrail classification without logging
 *
 * Body:
 * {
 *   query: string
 * }
 */
router.post('/:widgetId/guardrails/test', testGuardrailClassification);

export default router;

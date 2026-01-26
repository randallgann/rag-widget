import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  ingestTelemetry,
  getMetrics,
  getChannelTelemetry,
  getAvailableModels,
  getAvailableRegions
} from '../controllers/telemetryController';

const router = Router();

/**
 * @route   POST /api/telemetry
 * @desc    Ingest a telemetry record
 * @access  Private (authenticated users)
 */
router.post('/', validateAuth0Token, requireAuth, ingestTelemetry);

/**
 * @route   GET /api/telemetry/metrics
 * @desc    Get aggregated telemetry metrics
 * @access  Private (authenticated users)
 */
router.get('/metrics', validateAuth0Token, requireAuth, getMetrics);

/**
 * @route   GET /api/telemetry/channel/:channelId
 * @desc    Get recent telemetry for a channel
 * @access  Private (authenticated users)
 */
router.get('/channel/:channelId', validateAuth0Token, requireAuth, getChannelTelemetry);

/**
 * @route   GET /api/telemetry/models
 * @desc    Get list of models with telemetry data
 * @access  Private (authenticated users)
 */
router.get('/models', validateAuth0Token, requireAuth, getAvailableModels);

/**
 * @route   GET /api/telemetry/regions
 * @desc    Get list of regions with telemetry data
 * @access  Private (authenticated users)
 */
router.get('/regions', validateAuth0Token, requireAuth, getAvailableRegions);

export default router;

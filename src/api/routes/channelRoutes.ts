import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  validateChannel,
  getAllChannels,
  createChannel,
  getChannelById,
  updateChannel,
  deleteChannel,
  getChannelStatus,
  retryKernelCreation,
  refreshChannelVideos,
  getChannelVideos,
  getChannelStats,
  getChannelPersonaContext
} from '../controllers/channelController';
import { processChannelVideos, quoteChannelVideos } from '../controllers/videoController';

const router = Router();

/**
 * @route   POST /api/channels/validate
 * @desc    Validate a YouTube channel
 * @access  Public - No auth required for validation
 */
router.post('/validate', validateChannel);

/**
 * @route   GET /api/channels
 * @desc    Get all channels for the authenticated user
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, getAllChannels);

/**
 * @route   POST /api/channels
 * @desc    Create a new channel
 * @access  Private
 */
router.post('/', validateAuth0Token, requireAuth, createChannel);

/**
 * @route   GET /api/channels/:id
 * @desc    Get a channel by ID
 * @access  Private
 */
router.get('/:id', validateAuth0Token, requireAuth, getChannelById);

/**
 * @route   PUT /api/channels/:id
 * @desc    Update a channel
 * @access  Private
 */
router.put('/:id', validateAuth0Token, requireAuth, updateChannel);

/**
 * @route   DELETE /api/channels/:id
 * @desc    Delete a channel
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteChannel);

/**
 * @route   POST /api/channels/:id/quote
 * @desc    Price processing the selected videos (Issue #34 P3): a binding quote, nothing charged
 * @access  Private
 */
router.post('/:id/quote', validateAuth0Token, requireAuth, quoteChannelVideos);

/**
 * @route   POST /api/channels/:id/process
 * @desc    Process the selected videos for the quoted price (body {videoIds, quote_id}); debits first
 * @access  Private
 */
router.post('/:id/process', validateAuth0Token, requireAuth, processChannelVideos);

/**
 * @route   GET /api/channels/:id/chat
 * @desc    Get chat information for a channel
 * @access  Private
 * @note    This route will be implemented in a future phase
 */
// Route placeholder for future implementation

/**
 * @route   GET /api/channels/:id/status
 * @desc    Get kernel and collection status for a channel
 * @access  Private
 */
router.get('/:id/status', validateAuth0Token, requireAuth, getChannelStatus);

/**
 * @route   POST /api/channels/:id/kernel/retry
 * @desc    Retry kernel creation for a channel
 * @access  Private
 */
router.post('/:id/kernel/retry', validateAuth0Token, requireAuth, retryKernelCreation);

/**
 * @route   PUT /api/channels/:channelId/refresh
 * @desc    Refresh channel to fetch new videos from YouTube
 * @access  Private
 */
router.put('/:channelId/refresh', validateAuth0Token, requireAuth, refreshChannelVideos);

/**
 * @route   GET /api/channels/:channelId/videos
 * @desc    Get paginated videos for a channel
 * @access  Private
 */
router.get('/:channelId/videos', validateAuth0Token, requireAuth, getChannelVideos);

/**
 * @route   GET /api/channels/:channelId/stats
 * @desc    Get video statistics for a channel
 * @access  Private
 */
router.get('/:channelId/stats', validateAuth0Token, requireAuth, getChannelStats);

/**
 * @route   GET /api/channels/:channelId/persona-context
 * @desc    Resolve the (userId, contextId) key the /v1 path uses so the
 *          dashboard can edit persona under the key answers resolve against
 * @access  Private
 */
router.get('/:channelId/persona-context', validateAuth0Token, requireAuth, getChannelPersonaContext);

export default router;
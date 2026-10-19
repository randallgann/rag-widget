import { Request, Response, NextFunction } from 'express';
import { validateYouTubeChannel } from '../../services/youtube/fetcher';
import { config } from '../../config/environment';
import { AppError } from '../middlewares/errorHandler';
import { userService } from '../../services/userService';
import Channel from '../../db/models/Channel';
import Video from '../../db/models/Video';
import Folder from '../../db/models/Folder';
import { logger } from '../../config/logger';
import { ChannelService } from '../../services/youtube/channelService';
import { Op, Sequelize } from 'sequelize';
import { generateUniqueSlug } from '../../utils/slugify';

/**
 * Validates a YouTube channel by URL, ID, or handle
 * @route POST /api/channels/validate
 */
export const validateChannel = async (req: Request, res: Response) => {
  try {
    const { channelIdentifier } = req.body;

    if (!channelIdentifier) {
      return res.status(400).json({
        status: 'error',
        message: 'Channel identifier is required'
      });
    }

    // Get API key from server config
    const apiKey = config.youtube.apiKey;
    if (!apiKey) {
      return res.status(500).json({
        status: 'error',
        message: 'YouTube API key is not configured on the server'
      });
    }

    // Validate the channel
    const channelResponse = await validateYouTubeChannel(channelIdentifier, apiKey);

    if (!channelResponse || !channelResponse.items || channelResponse.items.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: 'Channel not found'
      });
    }

    // Extract relevant channel info
    const channel = channelResponse.items[0];
    const formattedChannel = {
      id: channel.id,
      name: channel.snippet.title,
      description: channel.snippet.description,
      thumbnailUrl: channel.snippet.thumbnails.default.url,
      videoCount: parseInt(channel.statistics.videoCount, 10),
      subscriberCount: channel.statistics.subscriberCount,
      viewCount: channel.statistics.viewCount
    };

    return res.status(200).json({
      status: 'success',
      data: {
        channel: formattedChannel
      }
    });
  } catch (error) {
    console.error('Error validating channel:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to validate channel'
    });
  }
};

/**
 * Get all channels for the authenticated user
 * @route GET /api/channels
 */
export const getAllChannels = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channels for this user (without videos to fix performance with large channels)
    // Issue #14: API collections (kind = 'collection') have their own page, /collections
    const channels = await Channel.findAll({
      where: { userId: user.id, kind: 'channel' },
      order: [['createdAt', 'DESC']]
    });

    // Get video stats for all channels in a single efficient aggregation query
    const channelIds = channels.map(c => c.id);

    const videoStatsMap: Record<string, Record<string, number>> = {};

    if (channelIds.length > 0) {
      const statsResults = await Video.findAll({
        where: { channelId: channelIds },
        attributes: [
          'channelId',
          'processingStatus',
          [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']
        ],
        group: ['channelId', 'processingStatus'],
        raw: true
      });

      // Build stats map
      statsResults.forEach((stat: any) => {
        const channelId = stat.channelId;
        const status = stat.processingStatus || 'pending';
        const count = parseInt(stat.count, 10) || 0;

        if (!videoStatsMap[channelId]) {
          videoStatsMap[channelId] = {
            total: 0,
            pending: 0,
            processing: 0,
            completed: 0,
            failed: 0
          };
        }

        if (status in videoStatsMap[channelId]) {
          videoStatsMap[channelId][status] = count;
        }
        videoStatsMap[channelId].total += count;
      });
    }

    // Format the response with aggregated stats
    const formattedChannels = channels.map(channel => {
      const channelJson = channel.toJSON();
      const videoStats = videoStatsMap[channel.id] || {
        total: 0,
        pending: 0,
        processing: 0,
        completed: 0,
        failed: 0
      };

      // Map 'completed' to 'processed' for frontend compatibility
      return {
        ...channelJson,
        videoStats: {
          total: videoStats.total,
          processed: videoStats.completed,
          processing: videoStats.processing,
          pending: videoStats.pending,
          failed: videoStats.failed
        }
      };
    });
    
    return res.status(200).json({
      status: 'success',
      data: {
        channels: formattedChannels
      }
    });
  } catch (error) {
    logger.error('Get all channels error:', error);
    next(error);
  }
};

/**
 * Create a new channel with video metadata
 * @route POST /api/channels
 */
export const createChannel = async (req: Request, res: Response) => {
  try {
    const { channelDetails, folderId, channelType } = req.body;

    if (!channelDetails) {
      return res.status(400).json({
        status: 'error',
        message: 'Channel details are required'
      });
    }

    // Validate channelType if provided
    const validChannelTypes = ['public', 'owned'];
    const normalizedChannelType = channelType || 'public';
    if (!validChannelTypes.includes(normalizedChannelType)) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid channel type. Must be "public" or "owned"'
      });
    }

    // Get Auth0 ID from the authenticated request
    const auth0Id = req.user?.userId;

    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'Authentication required'
      });
    }

    // Import userService to get the internal UUID
    const { userService } = await import('../../services/userService');

    // Get the user by Auth0 ID to retrieve their internal UUID
    const user = await userService.getUserByAuth0Id(auth0Id);

    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    // Now we have the internal UUID that matches our database schema
    const userId = user.id;

    // Get API key from server config
    const apiKey = config.youtube.apiKey;
    if (!apiKey) {
      return res.status(500).json({
        status: 'error',
        message: 'YouTube API key is not configured on the server'
      });
    }

    // Determine or create the collection (folder) for this channel
    let collectionId = folderId;
    let collectionCreated = false;

    if (folderId) {
      // Validate that the provided folderId belongs to the user
      const existingFolder = await Folder.findOne({
        where: {
          id: folderId,
          userId: userId,
          parentId: null, // Must be a root-level folder (collection)
        },
      });

      if (!existingFolder) {
        return res.status(404).json({
          status: 'error',
          message: 'Collection not found or does not belong to user'
        });
      }
    } else {
      // Auto-create a collection using the YouTube channel name
      // Skip validation since YouTube channel names can contain special characters
      const collectionName = channelDetails.name;
      const slug = await generateUniqueSlug(userId, collectionName, true);

      const newCollection = await Folder.create({
        userId: userId,
        name: collectionName,
        slug,
        parentId: null, // Collections are root-level folders
        contentType: 'youtube', // Since this is a YouTube channel
      });

      collectionId = newCollection.id;
      collectionCreated = true;

      logger.info(`Auto-created collection "${collectionName}" (${collectionId}) for YouTube channel`);
    }

    // Import service dynamically to avoid circular dependencies
    const { ChannelService } = await import('../../services/youtube/channelService');
    const channelService = new ChannelService();

    // Create the channel and fetch video metadata
    const channel = await channelService.createChannelWithMetadata(
      channelDetails,
      userId,
      apiKey,
      collectionId,
      normalizedChannelType as 'public' | 'owned'
    );

    // Include kernel status and collection info in the response
    return res.status(201).json({
      status: 'success',
      data: {
        channel: {
          id: channel.id,
          name: channel.name,
          description: channel.description,
          status: channel.status,
          channelType: channel.channelType,
          kernelStatus: channel.kernelStatus,
          qdrantCollectionStatus: channel.qdrantCollectionStatus,
          folderId: channel.folderId,
          config: channel.config,
          createdAt: channel.createdAt,
          updatedAt: channel.updatedAt
        },
        collectionCreated,
      },
      message: collectionCreated
        ? `Channel created successfully with new collection "${channelDetails.name}"`
        : 'Channel created successfully with video metadata'
    });
  } catch (error) {
    console.error('Error creating channel:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to create channel'
    });
  }
};

/**
 * Get a channel by ID
 * @route GET /api/channels/:id
 */
export const getChannelById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    if (!id) {
      throw new AppError('Channel ID is required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Find the channel (without videos - use /api/channels/:channelId/videos for paginated videos)
    const channel = await Channel.findOne({
      where: {
        id,
        userId: user.id // Ensure the channel belongs to the user
      },
      attributes: [
        'id',
        'name',
        'description',
        'userId',
        'config',
        'status',
        'folderId', // Include folderId for context/collection naming
        // KC-2 (D-05): the MATERIALIZED knowledge-context identity. Surfaced so the
        // dashboard sees where this channel's vectors actually live.
        'contextId',
        'qdrantCollectionName',
        'kernelStatus',
        'kernelError',
        'kernelCreatedAt',
        'kernelLastUpdated',
        'qdrantCollectionStatus',
        'qdrantCollectionError',
        'qdrantCollectionCreatedAt',
        'qdrantCollectionLastUpdated',
        'retryCount',
        'createdAt',
        'updatedAt'
      ],
      // Include folder association to get slug for Qdrant collection naming
      include: [
        {
          model: Folder,
          as: 'folder',
          attributes: ['id', 'name', 'slug'],
          required: false
        }
      ]
      // NOTE: Videos are no longer included here to fix pagination bug with large channels.
      // Use GET /api/channels/:channelId/videos for paginated video access.
      // Use GET /api/channels/:channelId/stats for video statistics.
    });
    
    if (!channel) {
      throw new AppError('Channel not found', 404);
    }
    
    return res.status(200).json({
      status: 'success',
      data: {
        channel
      }
    });
  } catch (error) {
    logger.error('Get channel by ID error:', error);
    next(error);
  }
};

/**
 * Resolve the chat-copilot persona targeting key for a channel.
 *
 * Returns the (userId, contextId) pair that the /v1 (and widget) query path
 * actually resolves persona against — contextId is the channel's folder slug
 * or its id, identical to widgetService's session resolution. The dashboard
 * uses this to edit the channel's persona (UserKernelConfig) under the correct
 * key; writing against any other contextId silently fails to apply to answers.
 *
 * @route GET /api/channels/:channelId/persona-context
 */
export const getChannelPersonaContext = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { channelId } = req.params;
    if (!channelId) {
      throw new AppError('Channel ID is required', 400);
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const channel = await Channel.findOne({
      where: { id: channelId, userId: user.id }, // ownership-scoped
      // 🔴 KC-2/B-1: this instance is handed to resolveForChannel (via resolveChannelContextId
      // below), so the projection MUST carry the identity columns. Two reasons:
      //   1. it is what makes the STORED fast path fire here (no folder query, and the persona
      //      key returned is the STORED one — a renamed folder must not change it);
      //   2. without them the resolver sees "not loaded", refuses to persist (correct), and
      //      falls back to recomputing — which can disagree with stored truth.
      // The resolver's hasLoadedAttribute() gate is the defense; THIS is the fix.
      //
      // 🔴 KC-3: `knowledgeContextId` is now REQUIRED here too — it is the resolver's FK fast
      // path (SC-2). Without it the fast path silently never fires. `name` feeds the registry
      // row's display_name; `folderId` is a Gate-B derivation input (a channel projected without
      // it would compute contextId = channel.id and FK itself to the wrong row).
      attributes: ['id', 'name', 'userId', 'folderId', 'contextId', 'qdrantCollectionName', 'knowledgeContextId']
    });
    if (!channel) {
      throw new AppError('Channel not found', 404);
    }

    // Lazy import (matches this file's userService/ChannelService pattern) so the
    // widgetService model graph isn't pulled into every channelController consumer.
    const { widgetService } = await import('../../services/widget/widgetService');
    const contextId = await widgetService.resolveChannelContextId(channel);

    return res.status(200).json({
      status: 'success',
      data: {
        contextId,
        userId: channel.userId
      }
    });
  } catch (error) {
    logger.error('Get channel persona context error:', error);
    next(error);
  }
};

/**
 * Update a channel
 * @route PUT /api/channels/:id
 */
export const updateChannel = (req: Request, res: Response) => {
  res.status(200).json({
    status: 'success',
    data: {
      channel: {}
    },
    message: 'Update channel to be implemented'
  });
};

/**
 * Delete a channel
 * @route DELETE /api/channels/:id
 */
export const deleteChannel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    logger.info(`Delete channel request`, { channelId: id, userId: req.user.userId });

    // Validate channel ID format
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid channel ID format'
      });
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Import service dynamically to avoid circular dependencies
    const { ChannelService } = await import('../../services/youtube/channelService');
    const channelService = new ChannelService();

    // Perform deletion
    await channelService.deleteChannel(id, user.id);

    res.status(200).json({
      status: 'success',
      message: 'Channel and all associated resources deleted successfully'
    });
  } catch (error: any) {
    logger.error('Error deleting channel', error);

    if (error.message === 'Channel not found or unauthorized') {
      return res.status(404).json({
        status: 'error',
        message: 'Channel not found or you do not have permission to delete it'
      });
    }

    // Pass to error handler middleware
    next(error);
  }
};

/**
 * Get channel status including kernel status
 * @route GET /api/channels/:id/status
 */
export const getChannelStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    if (!id) {
      throw new AppError('Channel ID is required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channel with kernel status fields
    const channel = await Channel.findOne({
      where: { 
        id,
        userId: user.id // Ensure the channel belongs to the user
      },
      attributes: [
        'id',
        'name',
        'kernelStatus',
        'kernelError',
        'kernelCreatedAt',
        'kernelLastUpdated',
        'qdrantCollectionStatus',
        'qdrantCollectionError',
        'qdrantCollectionCreatedAt',
        'qdrantCollectionLastUpdated',
        'retryCount',
        'updatedAt'
      ]
    });
    
    if (!channel) {
      throw new AppError('Channel not found', 404);
    }
    
    return res.status(200).json({
      status: 'success',
      data: {
        channel
      }
    });
  } catch (error) {
    logger.error('Get channel status error:', error);
    next(error);
  }
};

/**
 * Retry kernel creation for a channel
 * @route POST /api/channels/:id/kernel/retry
 */
export const retryKernelCreation = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    if (!id) {
      throw new AppError('Channel ID is required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channel
    const channel = await Channel.findOne({
      where: { 
        id,
        userId: user.id // Ensure the channel belongs to the user
      }
    });
    
    if (!channel) {
      throw new AppError('Channel not found', 404);
    }
    
    if (channel.kernelStatus !== 'failed') {
      throw new AppError('Kernel is not in failed status', 400);
    }
    
    // Reset status to pending
    await channel.update({
      kernelStatus: 'pending',
      kernelLastUpdated: new Date()
    });
    
    // Import dynamically to avoid circular dependencies
    const { kernelService } = await import('../../services/kernel');
    
    // Use empty string for auth token in development
    // This matches how chatService is configured
    const authToken = '';
    
    // Trigger background retry
    kernelService.createKernel(channel, authToken).catch(error => {
      logger.error(`Error in manual kernel retry for channel ${channel.id}:`, error);
    });
    
    return res.status(202).json({
      status: 'success',
      data: {
        id: channel.id,
        kernelStatus: 'pending'
      },
      message: 'Kernel creation retry initiated'
    });
  } catch (error) {
    logger.error('Retry kernel creation error:', error);
    next(error);
  }
};

/**
 * Refresh a channel to fetch new videos from YouTube
 * @route PUT /api/channels/:channelId/refresh
 */
export const refreshChannelVideos = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { channelId } = req.params;

    if (!channelId) {
      throw new AppError('Channel ID is required', 400);
    }

    logger.info(`Refresh channel request`, { channelId, userId: req.user.userId });

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Create channel service instance
    const channelService = new ChannelService();

    // Refresh the channel
    const result = await channelService.refreshChannelVideos(channelId, user.id);

    return res.status(200).json({
      status: 'success',
      data: {
        added: result.added,
        channel: {
          id: result.channel.id,
          name: result.channel.name,
          lastVideoRefresh: result.channel.lastVideoRefresh
        }
      },
      message: result.added > 0
        ? `Added ${result.added} new video${result.added === 1 ? '' : 's'}`
        : 'Channel is up to date'
    });
  } catch (error: any) {
    logger.error('Refresh channel error:', error);

    // Handle specific error types with appropriate status codes
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({
        status: 'error',
        message: error.message
      });
    }

    // Handle YouTube API quota errors
    if (error.message && error.message.includes('quota')) {
      return res.status(429).json({
        status: 'error',
        message: 'YouTube API quota exceeded. Please try again tomorrow.'
      });
    }

    next(error);
  }
};

/**
 * Get paginated videos for a channel
 * @route GET /api/channels/:channelId/videos
 */
export const getChannelVideos = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { channelId } = req.params;
    const {
      page = '1',
      limit = '50',
      search = '',
      sort = 'publishedAt',
      order = 'DESC'
    } = req.query;

    if (!channelId) {
      throw new AppError('Channel ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Verify the channel belongs to the user
    const channel = await Channel.findOne({
      where: {
        id: channelId,
        userId: user.id
      },
      attributes: ['id']
    });

    if (!channel) {
      throw new AppError('Channel not found', 404);
    }

    // Parse pagination parameters
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    // Build where clause
    const whereClause: any = { channelId };
    if (search) {
      whereClause[Op.or] = [
        { title: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } }
      ];
    }

    // Validate sort field to prevent SQL injection
    const allowedSortFields = ['publishedAt', 'title', 'viewCount', 'durationSeconds', 'createdAt'];
    const sortField = allowedSortFields.includes(sort as string) ? sort : 'publishedAt';
    const sortOrder = (order as string).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    // Fetch paginated videos
    const { rows: videos, count: total } = await Video.findAndCountAll({
      where: whereClause,
      limit: limitNum,
      offset,
      order: [[sortField as string, sortOrder]],
      attributes: [
        'id',
        'youtubeId',
        'title',
        'description',
        'thumbnailUrl',
        'duration',
        'durationSeconds',
        'viewCount',
        'likeCount',
        'publishedAt',
        'processingStatus',
        'processingProgress',
        'processingStage',
        'processingError',
        'processingLastUpdated',
        'selectedForProcessing',
        'status'
      ]
    });

    logger.info(`Fetched ${videos.length} videos for channel ${channelId} (page ${pageNum}, total ${total})`);

    return res.status(200).json({
      status: 'success',
      data: {
        videos,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          totalPages: Math.ceil(total / limitNum)
        }
      }
    });
  } catch (error) {
    logger.error('Get channel videos error:', error);
    next(error);
  }
};

/**
 * Get video statistics for a channel using aggregation
 * @route GET /api/channels/:channelId/stats
 */
export const getChannelStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { channelId } = req.params;

    if (!channelId) {
      throw new AppError('Channel ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Verify the channel belongs to the user
    const channel = await Channel.findOne({
      where: {
        id: channelId,
        userId: user.id
      },
      attributes: ['id']
    });

    if (!channel) {
      throw new AppError('Channel not found', 404);
    }

    // Use aggregation query to get stats efficiently
    const stats = await Video.findAll({
      where: { channelId },
      attributes: [
        'processingStatus',
        [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']
      ],
      group: ['processingStatus'],
      raw: true
    });

    // Transform to stats object
    const videoStats: Record<string, number> = {
      total: 0,
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0
    };

    stats.forEach((stat: any) => {
      const status = stat.processingStatus || 'pending';
      const count = parseInt(stat.count, 10) || 0;
      if (status in videoStats) {
        videoStats[status] = count;
      }
      videoStats.total += count;
    });

    logger.info(`Fetched stats for channel ${channelId}: ${videoStats.total} total videos`);

    return res.status(200).json({
      status: 'success',
      data: videoStats
    });
  } catch (error) {
    logger.error('Get channel stats error:', error);
    next(error);
  }
};
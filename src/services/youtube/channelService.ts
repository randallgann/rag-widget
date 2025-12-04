import Channel from '../../db/models/Channel';
import Video, { VideoCreationAttributes } from '../../db/models/Video';
import Widget from '../../db/models/Widget';
import {
  fetchChannelVideos,
  fetchVideoDetails,
  fetchNewVideoIds,
  extractVideoIdsFromSearchResults
} from './videoFetcher';
import { logger } from '../../config/logger';
import { parseDuration } from '../../utils/helpers';
import { kernelService } from '../kernel/kernelService';
import { config } from '../../config/environment';
import { Op } from 'sequelize';
import { AppError } from '../../api/middlewares/errorHandler';

/**
 * Interface for channel details from YouTube API validation
 */
export interface YouTubeChannelDetails {
  id: string;
  name: string;
  description: string;
  thumbnailUrl: string;
  videoCount: number;
  subscriberCount: string;
  viewCount: string;
}

/**
 * Service for managing YouTube channels and their videos
 */
export class ChannelService {
  /**
   * Creates a channel and retrieves all its video metadata
   * 
   * @param channelDetails - Details of the YouTube channel
   * @param userId - User ID of the channel owner
   * @param apiKey - YouTube API key
   * @returns Created channel with metadata
   */
  async createChannelWithMetadata(
    channelDetails: YouTubeChannelDetails,
    userId: string,
    apiKey: string
  ) {
    try {
      logger.info(`Creating channel with metadata: ${channelDetails.name}`, { userId });
      
      // Create the channel in the database
      const channel = await Channel.create({
        name: channelDetails.name,
        description: channelDetails.description,
        userId: userId,
        config: {
          youtubeChannelId: channelDetails.id,
          thumbnailUrl: channelDetails.thumbnailUrl,
          subscriberCount: channelDetails.subscriberCount,
          viewCount: channelDetails.viewCount,
          videoCount: channelDetails.videoCount,
          totalProcessed: 0,
          processingStatus: 'idle'
        },
        status: 'active',
      });
      
      // Fetch all videos for the channel
      const allVideoIds = await this.fetchAllVideoIdsForChannel(channelDetails.id, apiKey);
      
      if (allVideoIds.length === 0) {
        logger.info(`No videos found for channel ${channelDetails.name}`);
        await this.updateChannelMetadataTimestamp(channel.id);
        return channel;
      }
      
      logger.info(`Found ${allVideoIds.length} videos for channel ${channelDetails.name}. Fetching details...`);
      
      // Fetch detailed information for all videos in batches (max 50 per request)
      const videoDetails = await fetchVideoDetails(allVideoIds, apiKey);
      
      if (!videoDetails || !videoDetails.items || videoDetails.items.length === 0) {
        logger.warn(`Failed to fetch video details for channel ${channelDetails.name} despite finding ${allVideoIds.length} video IDs`);
        
        // Store basic video records even without details
        if (allVideoIds.length > 0) {
          logger.info(`Creating ${allVideoIds.length} basic video records without detailed information`);
          
          const basicVideos = allVideoIds.map(id => ({
            youtubeId: id,
            channelId: channel.id,
            title: 'Video details pending',
            status: 'active' as 'active',
            processingStatus: 'pending' as 'pending'
          } as unknown as VideoCreationAttributes));
          
          try {
            // First check for existing videos
            const existingBasicIds = await Video.findAll({
              where: {
                youtubeId: basicVideos.map(v => v.youtubeId),
                channelId: channel.id
              },
              attributes: ['youtubeId']
            }).then(videos => videos.map(v => v.get('youtubeId')));
            
            if (existingBasicIds.length > 0) {
              logger.info(`Found ${existingBasicIds.length} basic videos that already exist in the database`, {
                channelId: channel.id
              });
            }
            
            // Use updateOnDuplicate to handle existing records
            const createdBasicVideos = await Video.bulkCreate(basicVideos, {
              updateOnDuplicate: ['title', 'updatedAt', 'status', 'processingStatus']
            });
            
            logger.info(`Created or updated ${createdBasicVideos.length} basic video records for channel ${channelDetails.name}`, {
              newVideos: createdBasicVideos.length - existingBasicIds.length,
              updatedVideos: existingBasicIds.length
            });
            
            // Verify count
            const basicVideoCount = await Video.count({ where: { channelId: channel.id } });
            logger.info(`Channel now has ${basicVideoCount} total videos in database`);
          } catch (error) {
            logger.error(`Failed to create basic video records: ${error instanceof Error ? error.message : String(error)}`);
            
            // Try individual processing as fallback
            logger.info(`Attempting to insert basic videos individually`);
            let successBasicCount = 0;
            
            for (const video of basicVideos) {
              try {
                await Video.upsert(video);
                successBasicCount++;
              } catch (singleError) {
                logger.error(`Failed to insert/update basic video ${video.youtubeId}: ${singleError instanceof Error ? singleError.message : String(singleError)}`);
              }
            }
            
            logger.info(`Individually processed ${successBasicCount} out of ${basicVideos.length} basic videos`);
          }
        }
        
        await this.updateChannelMetadataTimestamp(channel.id);
        return channel;
      }
      
      logger.info(`Successfully fetched details for ${videoDetails.items.length} out of ${allVideoIds.length} videos`);
      
      
      // Prepare video data for database insertion
      logger.info(`Processing ${videoDetails.items.length} videos for database insertion`, {
        channelId: channel.id,
        channelName: channelDetails.name
      });
      
      const videosToCreate = videoDetails.items.map((item, index) => {
        try {
          // Parse duration string to seconds (e.g., "PT1H2M3S" -> 3723 seconds)
          const durationSeconds = parseDuration(item.contentDetails.duration);
          
          // Log detailed info for first and last video only to avoid excessive logging
          if (index === 0 || index === videoDetails.items.length - 1) {
            logger.info(`Video data preparation (${index === 0 ? 'first' : 'last'} of ${videoDetails.items.length})`, {
              youtubeId: item.id,
              title: `${item.snippet.title.substring(0, 30)}${item.snippet.title.length > 30 ? '...' : ''}`,
              channelId: channel.id,
              hasThumbnail: !!item.snippet.thumbnails?.default?.url,
              publishedAt: item.snippet.publishedAt,
              duration: item.contentDetails.duration,
              durationSeconds,
              viewCount: item.statistics?.viewCount || 'unavailable',
              likeCount: item.statistics?.likeCount || 'unavailable'
            });
          }
          
          // Cast to any to ensure compatibility with VideoCreationAttributes
          return {
            youtubeId: item.id,
            title: item.snippet.title,
            channelId: channel.id,
            description: item.snippet.description,
            thumbnailUrl: item.snippet.thumbnails?.default?.url || '',
            status: 'active' as 'active',
            processingStatus: 'pending' as 'pending',
            selectedForProcessing: false,
            publishedAt: new Date(item.snippet.publishedAt),
            duration: item.contentDetails.duration,
            durationSeconds,
            viewCount: parseInt(item.statistics?.viewCount || '0', 10) || 0,
            likeCount: parseInt(item.statistics?.likeCount || '0', 10) || 0,
            processingProgress: 0,
            processingError: null
          } as unknown as VideoCreationAttributes;
        } catch (error) {
          logger.error(`Error processing video at index ${index}`, {
            error: error instanceof Error ? error.message : String(error),
            youtubeId: item?.id || 'unknown',
            channelId: channel.id
          });
          
          // Return minimal valid object if there's an error with proper typing
          return {
            youtubeId: item.id,
            title: item.snippet?.title || 'Unknown title',
            channelId: channel.id,
            status: 'active' as 'active',
            processingStatus: 'pending' as 'pending'
          } as unknown as VideoCreationAttributes;
        }
      });
      
      logger.info(`Attempting to create ${videosToCreate.length} video records in database`, {
        channelId: channel.id,
        channelName: channelDetails.name
      });
      
      try {
        // First check if any of these videos already exist
        const existingYoutubeIds = await Video.findAll({
          where: {
            youtubeId: videosToCreate.map(v => v.youtubeId),
            channelId: channel.id
          },
          attributes: ['youtubeId']
        }).then(videos => videos.map(v => v.get('youtubeId')));
        
        if (existingYoutubeIds.length > 0) {
          logger.info(`Found ${existingYoutubeIds.length} videos that already exist in the database`, {
            channelId: channel.id,
            channelName: channelDetails.name
          });
        }
        
        // Store videos in database with update on duplicate to handle existing records
        const createdVideos = await Video.bulkCreate(videosToCreate, {
          updateOnDuplicate: [
            'title', 'description', 'thumbnailUrl', 'duration', 'durationSeconds',
            'viewCount', 'likeCount', 'publishedAt', 'status', 'processingStatus', 
            'updatedAt'
          ]
        });
        
        // Log success details
        logger.info(`Successfully created or updated ${createdVideos.length} video records for channel ${channelDetails.name}`, {
          channelId: channel.id,
          firstVideoId: createdVideos.length > 0 ? createdVideos[0].get('id') : 'none',
          newVideos: createdVideos.length - existingYoutubeIds.length,
          updatedVideos: existingYoutubeIds.length
        });
        
        // Verify videos were created by counting them
        const videoCount = await Video.count({ where: { channelId: channel.id } });
        logger.info(`Verified ${videoCount} videos in database for channel ${channelDetails.name}`, {
          channelId: channel.id,
          expectedCount: videosToCreate.length
        });
      } catch (dbError) {
        logger.error(`Database error creating videos for channel ${channelDetails.name}`, {
          error: dbError instanceof Error ? dbError.message : String(dbError),
          channelId: channel.id,
          videoCount: videosToCreate.length
        });
        
        // If there's an error, let's try to create the videos one by one to identify which ones are causing issues
        logger.info(`Attempting to insert videos individually to bypass errors`);
        let successCount = 0;
        
        for (const video of videosToCreate) {
          try {
            await Video.upsert(video);
            successCount++;
          } catch (singleError) {
            logger.error(`Failed to insert/update video ${video.youtubeId}: ${singleError instanceof Error ? singleError.message : String(singleError)}`);
          }
        }
        
        logger.info(`Individually processed ${successCount} out of ${videosToCreate.length} videos`);
        
        if (successCount === 0) {
          // If nothing worked, propagate the original error
          throw dbError;
        }
      }
      
      // Update channel with the timestamp of metadata fetch
      await this.updateChannelMetadataTimestamp(channel.id);
      
      return channel;
    } catch (error: any) {
      logger.error('Error creating channel with metadata', {
        error: error.message,
        channelId: channelDetails.id,
        userId
      });
      throw error;
    }
  }
  
  /**
   * Fetches all video IDs for a YouTube channel, handling pagination
   * 
   * @param channelId - YouTube channel ID
   * @param apiKey - YouTube API key
   * @param maxResults - Maximum results per page
   * @returns Array of video IDs
   */
  private async fetchAllVideoIdsForChannel(
    channelId: string, 
    apiKey: string,
    maxResults = 50
  ): Promise<string[]> {
    try {
      let videoIds: string[] = [];
      let nextPageToken: string | undefined;
      let pageCount = 0;
      
      logger.info(`Starting video fetch for channel: ${channelId}`);
      
      do {
        pageCount++;
        logger.info(`Fetching page ${pageCount} for channel ${channelId} (maxResults: ${maxResults}, pageToken: ${nextPageToken || 'none'})`);
        
        // Fetch a page of videos
        const searchResponse = await fetchChannelVideos(
          channelId,
          apiKey,
          maxResults,
          nextPageToken
        );
        
        if (!searchResponse || !searchResponse.items) {
          logger.warn(`No search response or items for channel ${channelId} on page ${pageCount}`);
          break;
        }
        
        // Extract video IDs from this page
        const pageVideoIds =  extractVideoIdsFromSearchResults(searchResponse);
        logger.info(`Page ${pageCount} returned ${pageVideoIds.length} video IDs for channel ${channelId}`);
        
        if (pageVideoIds.length > 0) {
          logger.info(`Sample video IDs from page ${pageCount}:`, pageVideoIds.slice(0, 3));
        }
        
        videoIds = [...videoIds, ...pageVideoIds];
        
        // Check if there are more pages
        nextPageToken = searchResponse.nextPageToken;
        
        if (nextPageToken) {
          logger.info(`More pages available for channel ${channelId}, continuing with token: ${nextPageToken}`);
        } else {
          logger.info(`No more pages for channel ${channelId}, stopping pagination`);
        }
      } while (nextPageToken);
      
      logger.info(`Completed video fetch for channel ${channelId}: ${videoIds.length} total video IDs across ${pageCount} pages`);
      return videoIds;
    } catch (error: any) {
      logger.error('Error fetching all video IDs for channel', {
        error: error.message,
        channelId
      });
      throw error;
    }
  }
  
  /**
   * Updates the channel's lastMetadataFetch timestamp
   * 
   * @param channelId - Database ID of the channel
   */
  private async updateChannelMetadataTimestamp(channelId: string): Promise<void> {
    try {
      await Channel.update(
        { updatedAt: new Date() },
        { where: { id: channelId } }
      );
    } catch (error: any) {
      logger.error('Error updating channel metadata timestamp', {
        error: error.message,
        channelId
      });
      // Don't rethrow - this is a non-critical error
    }
  }

  /**
   * Deletes a channel and all associated resources
   * 
   * @param channelId - ID of the channel to delete
   * @param userId - ID of the user who owns the channel
   * @throws Error if channel not found or unauthorized
   */
  async deleteChannel(channelId: string, userId: string): Promise<void> {
    logger.info(`Starting channel deletion`, { channelId, userId });

    try {
      // Step 1: Verify channel ownership
      const channel = await Channel.findOne({
        where: {
          id: channelId,
          userId: userId
        }
      });

      if (!channel) {
        throw new Error('Channel not found or unauthorized');
      }

      // Step 2: Clean up external resources before database deletion
      
      // 2a. Clean up kernel resources if they exist
      if (channel.kernelStatus === 'created') {
        try {
          logger.info(`Cleaning up kernel resources for channel ${channelId}`);
          await this.cleanupKernelResources(channelId);
        } catch (error) {
          logger.error(`Failed to cleanup kernel resources for channel ${channelId}`, error);
          // Continue with deletion even if kernel cleanup fails
        }
      }

      // 2b. Clean up Qdrant collection if it exists
      if (channel.qdrantCollectionStatus === 'created') {
        try {
          logger.info(`Cleaning up Qdrant collection for channel ${channelId}`);
          await this.cleanupQdrantCollection(channelId);
        } catch (error) {
          logger.error(`Failed to cleanup Qdrant collection for channel ${channelId}`, error);
          // Continue with deletion even if Qdrant cleanup fails
        }
      }

      // Step 3: Delete channel from database (cascade will handle videos and widgets)
      await channel.destroy();

      logger.info(`Successfully deleted channel ${channelId}`);
    } catch (error) {
      logger.error(`Failed to delete channel ${channelId}`, error);
      throw error;
    }
  }

  /**
   * Helper function to cleanup kernel resources
   * 
   * @param channelId - ID of the channel (used as context ID)
   */
  private async cleanupKernelResources(channelId: string): Promise<void> {
    try {
      // Just release the kernel - no need to delete conversations/chats that don't exist
      const released = await kernelService.releaseKernel(channelId);
      if (!released) {
        logger.warn(`Failed to release kernel for channel ${channelId}, but continuing with deletion`);
      }
      
      // Note: We're not deleting conversations/sessions/documents because:
      // 1. We never create actual chat conversations in chat-copilot
      // 2. We only create kernels with contextId = channelId
      // 3. Trying to delete non-existent chats causes 500 errors
    } catch (error) {
      logger.error(`Error cleaning up kernel resources for channel ${channelId}`, error);
      // Don't throw - continue with channel deletion even if kernel cleanup fails
    }
  }

  /**
   * Delete a conversation/kernel
   * 
   * @param channelId - ID of the channel (used as context ID)
   */
  private async deleteConversation(channelId: string): Promise<void> {
    const apiUrl = process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:3080';
    
    try {
      const token = await kernelService.getAuthToken();
      
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetch(`${apiUrl}/chats/${channelId}`, {
        method: 'DELETE',
        headers,
      });

      if (!response.ok && response.status !== 404) {
        throw new Error(`Failed to delete conversation: ${response.statusText}`);
      }
    } catch (error) {
      logger.error(`Failed to delete conversation for channel ${channelId}`, error);
      throw error;
    }
  }

  /**
   * Delete chat sessions associated with a conversation
   * 
   * @param channelId - ID of the channel (used as context ID)
   */
  private async deleteChatSessions(channelId: string): Promise<void> {
    const apiUrl = process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:3080';
    
    try {
      const token = await kernelService.getAuthToken();
      
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      }

      // Get all chat sessions for the conversation
      const sessionsResponse = await fetch(`${apiUrl}/chats?contextId=${channelId}`, {
        headers,
      });

      if (!sessionsResponse.ok) {
        logger.warn(`No chat sessions found for channel ${channelId}`);
        return;
      }

      const sessions = await sessionsResponse.json();
      
      // Delete each session
      for (const session of sessions) {
        await fetch(`${apiUrl}/chats/${session.id}`, {
          method: 'DELETE',
          headers,
        });
      }
    } catch (error) {
      logger.error(`Failed to delete chat sessions for channel ${channelId}`, error);
      // Don't throw - this is not critical
    }
  }

  /**
   * Delete documents associated with a conversation
   * 
   * @param channelId - ID of the channel (used as context ID)
   */
  private async deleteDocuments(channelId: string): Promise<void> {
    const apiUrl = process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:3080';
    
    try {
      const token = await kernelService.getAuthToken();
      
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetch(`${apiUrl}/chats/${channelId}/documents`, {
        method: 'DELETE',
        headers,
      });

      if (!response.ok && response.status !== 404) {
        logger.warn(`Failed to delete documents for channel ${channelId}`);
      }
    } catch (error) {
      logger.error(`Failed to delete documents for channel ${channelId}`, error);
      // Don't throw - this is not critical
    }
  }

  /**
   * Helper function to cleanup Qdrant collections
   * 
   * @param channelId - ID of the channel
   */
  private async cleanupQdrantCollection(channelId: string): Promise<void> {
    try {
      // Look up the channel to get its userId for the collection name
      const channel = await Channel.findByPk(channelId);
      if (!channel) {
        logger.error(`Channel not found for Qdrant cleanup: ${channelId}`);
        return;
      }

      // Chat-copilot uses the naming pattern: cc-{userId}-{channelId}-{type}
      const baseCollectionName = `cc-${channel.userId}-${channelId}`;
      const collections = [
        `${baseCollectionName}-default`,  // Transcript embeddings
        `${baseCollectionName}-memory`    // Chat message memory
      ];
      
      // Delete directly from Qdrant instead of relying on chat-copilot API
      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      
      for (const collectionName of collections) {
        try {
          const response = await fetch(`${qdrantUrl}/collections/${collectionName}`, {
            method: 'DELETE',
          });

          if (response.ok) {
            logger.info(`Successfully deleted Qdrant collection: ${collectionName}`);
          } else if (response.status === 404) {
            logger.debug(`Qdrant collection not found (already deleted): ${collectionName}`);
          } else {
            logger.warn(`Failed to delete Qdrant collection ${collectionName}: ${response.status} ${response.statusText}`);
          }
        } catch (collectionError) {
          logger.error(`Error deleting Qdrant collection ${collectionName}`, collectionError);
          // Continue with next collection even if one fails
        }
      }
    } catch (error) {
      logger.error(`Error cleaning up Qdrant collections for channel ${channelId}`, error);
      // Don't throw - this is not critical for channel deletion
    }
  }

  /**
   * Refreshes a channel by fetching new videos from YouTube
   * Only fetches videos published after the most recent video in our database
   *
   * @param channelId - Database ID of the channel
   * @param userId - User ID for authorization
   * @returns Object containing count of added videos and updated channel
   */
  async refreshChannelVideos(channelId: string, userId: string): Promise<{
    added: number;
    channel: Channel;
    latestVideoDate: Date | null;
  }> {
    logger.info(`Starting channel refresh for channel ${channelId}`, { userId });

    // 1. Get channel and verify ownership
    const channel = await Channel.findOne({
      where: { id: channelId, userId }
    });

    if (!channel) {
      throw new AppError('Channel not found or access denied', 404);
    }

    // 2. Check if already refreshing
    if (channel.isRefreshing) {
      throw new AppError('Channel refresh already in progress', 409);
    }

    // 3. Rate limiting - prevent refresh within 5 minutes
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    if (channel.lastVideoRefresh && channel.lastVideoRefresh > fiveMinutesAgo) {
      const waitSeconds = Math.ceil(
        (channel.lastVideoRefresh.getTime() + 5 * 60 * 1000 - Date.now()) / 1000
      );
      throw new AppError(`Please wait ${waitSeconds} seconds before refreshing again`, 429);
    }

    // 4. Set refreshing flag
    await channel.update({ isRefreshing: true });

    try {
      // 5. Get the most recent video's publishedAt date
      const latestVideo = await Video.findOne({
        where: { channelId },
        order: [['publishedAt', 'DESC']],
        attributes: ['publishedAt']
      });

      const publishedAfter = latestVideo?.publishedAt || null;

      logger.info(`Fetching videos published after ${publishedAfter?.toISOString() || 'beginning of time'}`, {
        channelId,
        channelName: channel.name
      });

      // 6. Get YouTube channel ID from config
      const channelConfig = channel.config as { youtubeChannelId?: string; videoCount?: number };
      const youtubeChannelId = channelConfig?.youtubeChannelId;

      if (!youtubeChannelId) {
        throw new AppError('Channel YouTube ID not configured', 400);
      }

      // 7. Get API key
      const apiKey = config.youtube.apiKey;
      if (!apiKey) {
        throw new AppError('YouTube API key is not configured', 500);
      }

      // 8. Fetch new video IDs from YouTube
      const newVideoIds = await fetchNewVideoIds(youtubeChannelId, apiKey, publishedAfter);

      if (newVideoIds.length === 0) {
        logger.info(`No new videos found for channel ${channel.name}`, { channelId });
        await channel.update({
          isRefreshing: false,
          lastVideoRefresh: new Date()
        });
        return { added: 0, channel, latestVideoDate: publishedAfter };
      }

      logger.info(`Found ${newVideoIds.length} new videos for channel ${channel.name}`, { channelId });

      // 9. Fetch video details
      const videoDetails = await fetchVideoDetails(newVideoIds, apiKey);

      if (!videoDetails || !videoDetails.items || videoDetails.items.length === 0) {
        logger.warn(`Failed to fetch video details for ${newVideoIds.length} new videos`, { channelId });
        await channel.update({
          isRefreshing: false,
          lastVideoRefresh: new Date()
        });
        return { added: 0, channel, latestVideoDate: publishedAfter };
      }

      // 10. Prepare video data for insertion
      const videosToInsert = videoDetails.items.map(item => {
        const durationSeconds = parseDuration(item.contentDetails.duration);

        return {
          youtubeId: item.id,
          title: item.snippet.title,
          channelId,
          description: item.snippet.description,
          thumbnailUrl: item.snippet.thumbnails?.default?.url || '',
          status: 'active' as const,
          processingStatus: 'pending' as const,
          selectedForProcessing: false,
          publishedAt: new Date(item.snippet.publishedAt),
          duration: item.contentDetails.duration,
          durationSeconds,
          viewCount: parseInt(item.statistics?.viewCount || '0', 10) || 0,
          likeCount: parseInt(item.statistics?.likeCount || '0', 10) || 0,
          processingProgress: 0,
          processingError: null
        } as unknown as VideoCreationAttributes;
      });

      // 11. Bulk insert with upsert
      try {
        const createdVideos = await Video.bulkCreate(videosToInsert, {
          updateOnDuplicate: [
            'title', 'description', 'thumbnailUrl', 'duration', 'durationSeconds',
            'viewCount', 'likeCount', 'publishedAt', 'updatedAt'
          ]
        });

        logger.info(`Successfully added/updated ${createdVideos.length} videos for channel ${channel.name}`, {
          channelId
        });
      } catch (dbError) {
        logger.error(`Database error creating videos for channel ${channel.name}`, {
          error: dbError instanceof Error ? dbError.message : String(dbError),
          channelId
        });

        // Try individual inserts as fallback
        let successCount = 0;
        for (const video of videosToInsert) {
          try {
            await Video.upsert(video);
            successCount++;
          } catch (singleError) {
            logger.error(`Failed to insert video ${video.youtubeId}`, {
              error: singleError instanceof Error ? singleError.message : String(singleError)
            });
          }
        }

        if (successCount === 0) {
          throw dbError;
        }

        logger.info(`Individually inserted ${successCount} out of ${videosToInsert.length} videos`);
      }

      // 12. Update channel metadata
      const updatedChannel = await channel.update({
        isRefreshing: false,
        lastVideoRefresh: new Date(),
        config: {
          ...channelConfig,
          videoCount: (channelConfig?.videoCount || 0) + videoDetails.items.length
        }
      });

      logger.info(`Channel refresh completed for ${channel.name}`, {
        channelId,
        addedVideos: videoDetails.items.length
      });

      return {
        added: videoDetails.items.length,
        channel: updatedChannel,
        latestVideoDate: new Date()
      };

    } catch (error) {
      // Always reset the refreshing flag on error
      await channel.update({ isRefreshing: false });
      logger.error(`Error refreshing channel ${channelId}`, error);
      throw error;
    }
  }
}
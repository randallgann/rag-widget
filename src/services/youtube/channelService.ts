import Channel from '../../db/models/Channel';
import Video, { VideoCreationAttributes } from '../../db/models/Video';
// Widget model not currently used
import Folder from '../../db/models/Folder';
import Upload from '../../db/models/Upload';
import {
  fetchVideoDetails,
  fetchNewVideoIds,
  fetchPlaylistVideos,
  getUploadsPlaylistId,
  extractVideoIdsFromPlaylistItems,
  filterVideosByPrivacy,
  ChannelType
} from './videoFetcher';
import { logger } from '../../config/logger';
import { parseDuration } from '../../utils/helpers';
import { kernelService } from '../kernel/kernelService';
import {
  resolveForChannel,
  collectionName,
  computeChannelRefForCreation,
  ensureKnowledgeContext,
} from '../context/knowledgeContextResolver';
import sequelize from '../../config/db';
import { config } from '../../config/environment';
// Op operator not currently used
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
   * @param folderId - Optional collection/folder ID to associate with the channel
   * @param channelType - Type of channel: 'public' (monitoring) or 'owned' (user's own channel)
   * @returns Created channel with metadata
   */
  async createChannelWithMetadata(
    channelDetails: YouTubeChannelDetails,
    userId: string,
    apiKey: string,
    folderId?: string,
    channelType: ChannelType = 'public'
  ) {
    try {
      logger.info(`[DEBUG] ========== CREATE CHANNEL WITH METADATA ==========`);
      logger.info(`[DEBUG] Channel Name: ${channelDetails.name}`);
      logger.info(`[DEBUG] YouTube Channel ID: ${channelDetails.id}`);
      logger.info(`[DEBUG] YouTube reported videoCount: ${channelDetails.videoCount}`);
      logger.info(`[DEBUG] User ID: ${userId}`);
      logger.info(`[DEBUG] Folder/Collection ID: ${folderId || 'none'}`);
      logger.info(`[DEBUG] Channel Type: ${channelType}`);

      // KC-08 + KC-17: MATERIALIZE the knowledge-context identity AT INSERT, in ONE transaction.
      //
      // The folder row (and its slug) already exists at this point — folder auto-creation
      // precedes this call (channelController generates the unique slug before invoking
      // createChannelWithMetadata) — so the contextId is resolvable right here.
      //
      // 🔴 WHY THIS IS NO LONGER THE LAZY PERSIST-BACK: KC-08 used to create the channel and let
      // `resolveForChannel`'s loaded-and-null branch write both identity columns itself. That
      // trick CANNOT SURVIVE A TRANSACTION — the resolver's `update()` would run outside it, so a
      // rollback would leave a channel with no context row (or a context row with no channel).
      // The registry row, the FK and the identity columns must commit together with the channel
      // or not at all. The resolver's lazy persist-back is now purely the HEAL path (for rows
      // 014 could not reach), never the creation path.
      //
      // 🔴 NETWORK I/O STAYS OUT. The YouTube API calls below run AFTER this commits — holding a
      // Postgres transaction open across an HTTP call is how connection pools die.
      const channel = await sequelize.transaction(async (t) => {
        const created = await Channel.create({
          name: channelDetails.name,
          description: channelDetails.description,
          userId: userId,
          folderId: folderId || null,
          channelType: channelType,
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
        }, { transaction: t });

        const ref = await computeChannelRefForCreation(created, t); // folder slug || channel.id (D-04)
        const kc = await ensureKnowledgeContext(
          { userId: ref.userId, contextId: ref.contextId, origin: 'channel', displayName: created.name },
          t,
        );

        await created.update({
          contextId: ref.contextId,
          qdrantCollectionName: collectionName(ref, 'default'),
          knowledgeContextId: kc.id,
        }, { transaction: t });

        logger.info('[knowledge-context] channel identity materialized at creation', {
          channelId: created.id,
          contextId: ref.contextId,
          source: ref.source,
          knowledgeContextId: kc.id,
        });

        return created;
      });

      logger.info(`[DEBUG] Channel record created with DB ID: ${channel.id}`);

      // Fetch all videos for the channel
      logger.info(`[DEBUG] Calling fetchAllVideoIdsForChannel for YouTube channel: ${channelDetails.id}`);
      const allVideoIds = await this.fetchAllVideoIdsForChannel(channelDetails.id, apiKey);

      logger.info(`[DEBUG] fetchAllVideoIdsForChannel returned ${allVideoIds.length} video IDs`);

      if (allVideoIds.length === 0) {
        logger.warn(`[DEBUG] No videos found for channel ${channelDetails.name} - this is unexpected if videoCount > 0`);
        await this.updateChannelMetadataTimestamp(channel.id);
        return channel;
      }

      logger.info(`[DEBUG] Found ${allVideoIds.length} videos for channel ${channelDetails.name}. Fetching details...`);
      logger.info(`[DEBUG] Comparison: YouTube reported ${channelDetails.videoCount} videos, we found ${allVideoIds.length} video IDs`);
      
      // Fetch detailed information for all videos in batches (max 50 per request)
      logger.info(`[DEBUG] Calling fetchVideoDetails for ${allVideoIds.length} video IDs`);
      const rawVideoDetails = await fetchVideoDetails(allVideoIds, apiKey);

      logger.info(`[DEBUG] fetchVideoDetails returned:`, {
        hasResponse: !!rawVideoDetails,
        hasItems: !!(rawVideoDetails?.items),
        itemsCount: rawVideoDetails?.items?.length || 0
      });

      // Apply privacy filtering based on channel type
      const videoDetails = filterVideosByPrivacy(rawVideoDetails, channelType);

      logger.info(`[DEBUG] After privacy filtering (channelType: ${channelType}):`, {
        originalCount: rawVideoDetails?.items?.length || 0,
        filteredCount: videoDetails?.items?.length || 0
      });

      if (!videoDetails || !videoDetails.items || videoDetails.items.length === 0) {
        logger.warn(`[DEBUG] Failed to fetch video details for channel ${channelDetails.name} despite finding ${allVideoIds.length} video IDs`);
        
        // Store basic video records even without details
        if (allVideoIds.length > 0) {
          logger.info(`Creating ${allVideoIds.length} basic video records without detailed information`);
          
          const basicVideos = allVideoIds.map(id => ({
            youtubeId: id,
            channelId: channel.id,
            title: 'Video details pending',
            status: 'active' as const,
            processingStatus: 'pending' as const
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
            // D-09: exclude processing columns — channel re-add must not reset another user's processing state
            const createdBasicVideos = await Video.bulkCreate(basicVideos, {
              updateOnDuplicate: ['title', 'updatedAt']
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
      
      logger.info(`[DEBUG] Successfully fetched details for ${videoDetails.items.length} out of ${allVideoIds.length} videos`);

      if (videoDetails.items.length !== allVideoIds.length) {
        logger.warn(`[DEBUG] DISCREPANCY: Got details for ${videoDetails.items.length} videos but had ${allVideoIds.length} video IDs`);
      }

      // Prepare video data for database insertion
      logger.info(`[DEBUG] Preparing ${videoDetails.items.length} videos for database insertion`, {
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
            status: 'active' as const,
            processingStatus: 'pending' as const,
            selectedForProcessing: false,
            publishedAt: new Date(item.snippet.publishedAt),
            duration: item.contentDetails.duration,
            durationSeconds,
            viewCount: parseInt(item.statistics?.viewCount || '0', 10) || 0,
            likeCount: parseInt(item.statistics?.likeCount || '0', 10) || 0,
            privacyStatus: item.status?.privacyStatus || null,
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
            status: 'active' as const,
            processingStatus: 'pending' as const
          } as unknown as VideoCreationAttributes;
        }
      });
      
      logger.info(`[DEBUG] ========== DATABASE INSERTION ==========`);
      logger.info(`[DEBUG] Attempting to create ${videosToCreate.length} video records in database`, {
        channelId: channel.id,
        channelName: channelDetails.name
      });

      // Log sample of videosToCreate to ensure data is correct
      if (videosToCreate.length > 0) {
        logger.info(`[DEBUG] Sample videosToCreate[0]:`, {
          youtubeId: videosToCreate[0].youtubeId,
          title: videosToCreate[0].title?.substring(0, 50),
          channelId: videosToCreate[0].channelId,
          status: videosToCreate[0].status,
          processingStatus: videosToCreate[0].processingStatus
        });
      }

      try {
        // First check if any of these videos already exist
        logger.info(`[DEBUG] Checking for existing videos in database...`);
        const existingYoutubeIds = await Video.findAll({
          where: {
            youtubeId: videosToCreate.map(v => v.youtubeId),
            channelId: channel.id
          },
          attributes: ['youtubeId']
        }).then(videos => videos.map(v => v.get('youtubeId')));

        logger.info(`[DEBUG] Found ${existingYoutubeIds.length} existing videos in database`);

        if (existingYoutubeIds.length > 0) {
          logger.info(`[DEBUG] Existing video sample:`, existingYoutubeIds.slice(0, 5));
        }

        // Store videos in database with update on duplicate to handle existing records
        // D-09: exclude status and processingStatus — on-conflict refresh must only touch YouTube metadata
        logger.info(`[DEBUG] Calling Video.bulkCreate with ${videosToCreate.length} records...`);
        const createdVideos = await Video.bulkCreate(videosToCreate, {
          updateOnDuplicate: [
            'title', 'description', 'thumbnailUrl', 'duration', 'durationSeconds',
            'viewCount', 'likeCount', 'publishedAt', 'privacyStatus', 'updatedAt'
          ]
        });

        // Log success details
        logger.info(`[DEBUG] bulkCreate returned ${createdVideos.length} records`, {
          channelId: channel.id,
          firstVideoId: createdVideos.length > 0 ? createdVideos[0].get('id') : 'none',
          firstYoutubeId: createdVideos.length > 0 ? createdVideos[0].get('youtubeId') : 'none',
          newVideos: createdVideos.length - existingYoutubeIds.length,
          updatedVideos: existingYoutubeIds.length
        });

        // Verify videos were created by counting them
        logger.info(`[DEBUG] Verifying video count in database...`);
        const videoCount = await Video.count({ where: { channelId: channel.id } });
        logger.info(`[DEBUG] ========== FINAL VERIFICATION ==========`);
        logger.info(`[DEBUG] Database video count for channel: ${videoCount}`);
        logger.info(`[DEBUG] Expected count (videosToCreate): ${videosToCreate.length}`);
        logger.info(`[DEBUG] YouTube reported videoCount: ${channelDetails.videoCount}`);

        if (videoCount !== videosToCreate.length) {
          logger.warn(`[DEBUG] DISCREPANCY: Database has ${videoCount} videos, but we tried to create ${videosToCreate.length}`);
        }
        if (videoCount !== channelDetails.videoCount) {
          logger.warn(`[DEBUG] DISCREPANCY: Database has ${videoCount} videos, but YouTube reported ${channelDetails.videoCount}`);
        }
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
      let youtubeReportedTotal: number | null = null;

      // Derive the uploads playlist ID from the channel ID
      // YouTube channels have an "uploads" playlist with ID = channel ID with "UC" replaced by "UU"
      const uploadsPlaylistId = getUploadsPlaylistId(channelId);

      logger.info(`[DEBUG] ========== STARTING VIDEO FETCH (PlaylistItems API) ==========`);
      logger.info(`[DEBUG] Channel ID: ${channelId}`);
      logger.info(`[DEBUG] Uploads Playlist ID: ${uploadsPlaylistId}`);
      logger.info(`[DEBUG] maxResults per page: ${maxResults}`);

      do {
        pageCount++;
        logger.info(`[DEBUG] ---------- PAGE ${pageCount} ----------`);
        logger.info(`[DEBUG] Fetching page ${pageCount} for playlist ${uploadsPlaylistId} (pageToken: ${nextPageToken ? nextPageToken.substring(0, 20) + '...' : 'INITIAL'})`);

        // Fetch a page of videos using PlaylistItems API (more reliable than Search API)
        const playlistResponse = await fetchPlaylistVideos(
          uploadsPlaylistId,
          apiKey,
          maxResults,
          nextPageToken
        );

        if (!playlistResponse) {
          logger.error(`[DEBUG] CRITICAL: playlistResponse is null/undefined for playlist ${uploadsPlaylistId} on page ${pageCount}`);
          break;
        }

        if (!playlistResponse.items) {
          logger.error(`[DEBUG] CRITICAL: playlistResponse.items is null/undefined for playlist ${uploadsPlaylistId} on page ${pageCount}`);
          logger.error(`[DEBUG] Full playlistResponse:`, JSON.stringify(playlistResponse, null, 2));
          break;
        }

        // Capture YouTube's reported total on first page
        if (pageCount === 1 && playlistResponse.pageInfo?.totalResults) {
          youtubeReportedTotal = playlistResponse.pageInfo.totalResults;
          logger.info(`[DEBUG] YouTube PlaylistItems API reports TOTAL of ${youtubeReportedTotal} videos in uploads playlist`);
        }

        // Extract video IDs from this page
        const pageVideoIds = extractVideoIdsFromPlaylistItems(playlistResponse);
        logger.info(`[DEBUG] Page ${pageCount}: extracted ${pageVideoIds.length} video IDs from ${playlistResponse.items.length} items`);

        // Log sample video IDs
        if (pageVideoIds.length > 0) {
          logger.info(`[DEBUG] Page ${pageCount} first 3 video IDs:`, pageVideoIds.slice(0, 3));
          logger.info(`[DEBUG] Page ${pageCount} last video ID:`, pageVideoIds[pageVideoIds.length - 1]);
        } else {
          logger.warn(`[DEBUG] Page ${pageCount} returned 0 video IDs!`);
        }

        videoIds = [...videoIds, ...pageVideoIds];
        logger.info(`[DEBUG] Running total after page ${pageCount}: ${videoIds.length} video IDs`);

        // Check if there are more pages
        nextPageToken = playlistResponse.nextPageToken;

        if (nextPageToken) {
          logger.info(`[DEBUG] nextPageToken found, will fetch more pages`);
        } else {
          logger.info(`[DEBUG] No nextPageToken - this is the LAST page`);
        }

        // Safety check to prevent infinite loops (max 100 pages = 5000 videos)
        if (pageCount >= 100) {
          logger.warn(`[DEBUG] Reached max page limit of 100, stopping pagination`);
          break;
        }

        // Small delay between pages to avoid rate limiting
        if (nextPageToken) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } while (nextPageToken);

      logger.info(`[DEBUG] ========== VIDEO FETCH COMPLETE ==========`);
      logger.info(`[DEBUG] Channel: ${channelId}`);
      logger.info(`[DEBUG] Uploads Playlist: ${uploadsPlaylistId}`);
      logger.info(`[DEBUG] Total pages fetched: ${pageCount}`);
      logger.info(`[DEBUG] Total video IDs collected: ${videoIds.length}`);

      if (youtubeReportedTotal !== null) {
        logger.info(`[DEBUG] YouTube reported total: ${youtubeReportedTotal}`);
        if (videoIds.length < youtubeReportedTotal) {
          logger.warn(`[DEBUG] DISCREPANCY: Collected ${videoIds.length} video IDs but YouTube reported ${youtubeReportedTotal} total videos`);
          logger.warn(`[DEBUG] Missing approximately ${youtubeReportedTotal - videoIds.length} videos`);
        } else {
          logger.info(`[DEBUG] SUCCESS: Collected all ${videoIds.length} videos (matches YouTube total: ${youtubeReportedTotal})`);
        }
      }

      // Log first and last few video IDs for verification
      if (videoIds.length > 0) {
        logger.info(`[DEBUG] First 5 video IDs:`, videoIds.slice(0, 5));
        logger.info(`[DEBUG] Last 5 video IDs:`, videoIds.slice(-5));
      }

      return videoIds;
    } catch (error: any) {
      logger.error('[DEBUG] Error fetching all video IDs for channel', {
        error: error.message,
        channelId,
        stack: error.stack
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

      // Store folderId before deleting channel (for cleanup later)
      const folderId = channel.folderId;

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

      // 2b. Always attempt to clean up Qdrant collection
      // (the cleanup method handles cases where collection doesn't exist)
      try {
        logger.info(`Cleaning up Qdrant collection for channel ${channelId}`);
        await this.cleanupQdrantCollection(channelId);
      } catch (error) {
        logger.error(`Failed to cleanup Qdrant collection for channel ${channelId}`, error);
        // Continue with deletion even if Qdrant cleanup fails
      }

      // Step 3: Delete channel from database (cascade will handle videos and widgets)
      await channel.destroy();

      // Step 4: Clean up orphaned folder if no other channels or uploads reference it
      if (folderId) {
        await this.cleanupOrphanedFolder(folderId);
      }

      logger.info(`Successfully deleted channel ${channelId}`);
    } catch (error) {
      logger.error(`Failed to delete channel ${channelId}`, error);
      throw error;
    }
  }

  /**
   * Clean up a folder if it's no longer referenced by any channels or uploads
   *
   * @param folderId - ID of the folder to check and potentially delete
   */
  private async cleanupOrphanedFolder(folderId: string): Promise<void> {
    try {
      // Check if any other channels reference this folder
      const channelCount = await Channel.count({
        where: { folderId }
      });

      if (channelCount > 0) {
        logger.info(`Folder ${folderId} still has ${channelCount} channel(s), not deleting`);
        return;
      }

      // Check if any uploads reference this folder
      const uploadCount = await Upload.count({
        where: { folderId }
      });

      if (uploadCount > 0) {
        logger.info(`Folder ${folderId} still has ${uploadCount} upload(s), not deleting`);
        return;
      }

      // No references, safe to delete the folder
      const folder = await Folder.findByPk(folderId);
      if (folder) {
        await folder.destroy();
        logger.info(`Deleted orphaned folder ${folderId} (${folder.name})`);
      }
    } catch (error) {
      logger.error(`Failed to cleanup orphaned folder ${folderId}`, error);
      // Don't throw - folder cleanup is not critical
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
      // Look up the channel to get its userId and folderId for the collection name
      const channel = await Channel.findByPk(channelId);
      if (!channel) {
        logger.error(`Channel not found for Qdrant cleanup: ${channelId}`);
        return;
      }

      // KC-02: the resolver owns the naming rules (D-03). Its channel rule already covers
      // all three branches this used to hand-code — foldered channel, foldered channel with
      // a missing/slug-less folder row, and the legacy no-folder channel (F-03).
      const ref = await resolveForChannel(channel);
      const collections = [
        collectionName(ref, 'default'),  // Transcript embeddings
        collectionName(ref, 'memory')    // Chat message memory
      ];
      logger.info(`Qdrant cleanup for channel ${channelId} using contextId=${ref.contextId} (source=${ref.source})`);

      // Delete directly from Qdrant instead of relying on chat-copilot API
      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';

      for (const name of collections) {
        try {
          const response = await fetch(`${qdrantUrl}/collections/${name}`, {
            method: 'DELETE',
          });

          if (response.ok) {
            logger.info(`Successfully deleted Qdrant collection: ${name}`);
          } else if (response.status === 404) {
            logger.debug(`Qdrant collection not found (already deleted): ${name}`);
          } else {
            logger.warn(`Failed to delete Qdrant collection ${name}: ${response.status} ${response.statusText}`);
          }
        } catch (collectionError) {
          logger.error(`Error deleting Qdrant collection ${name}`, collectionError);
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
      const rawVideoDetails = await fetchVideoDetails(newVideoIds, apiKey);

      // Apply privacy filtering based on channel type
      const videoDetails = filterVideosByPrivacy(rawVideoDetails, channel.channelType);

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
          privacyStatus: item.status?.privacyStatus || null,
          processingProgress: 0,
          processingError: null
        } as unknown as VideoCreationAttributes;
      });

      // 11. Bulk insert with upsert
      try {
        const createdVideos = await Video.bulkCreate(videosToInsert, {
          updateOnDuplicate: [
            'title', 'description', 'thumbnailUrl', 'duration', 'durationSeconds',
            'viewCount', 'likeCount', 'publishedAt', 'privacyStatus', 'updatedAt'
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
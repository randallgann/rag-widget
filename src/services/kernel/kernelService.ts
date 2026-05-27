import { config } from '../../config/environment';
import Channel from '../../db/models/Channel';
import Folder from '../../db/models/Folder';
import Widget from '../../db/models/Widget';
import { tokenService } from '../auth/tokenService';
import { createLogger } from '../../utils/logger';

const logger = createLogger('KERNEL');

// Type for authentication fetch function
type AuthenticatedFetch = (url: string, options?: RequestInit) => Promise<Response>;

// Define interfaces for request/response types
interface KernelCreateRequest {
  contextId: string;
  contextName?: string; // Human-readable name for the system description
  userId?: string; // Add userId field
  completionOptions?: {
    modelId?: string;
    temperature?: number;
    maxTokens?: number;
  };
  embeddingOptions?: {
    modelId?: string;
    temperature?: number;
    maxTokens?: number;
  };
  enabledPlugins?: string[];
}

interface KernelResponse {
  userId: string;
  contextId: string;
  lastAccessTime: string;
  plugins: Array<{
    name: string;
    functions: string[];
  }>;
  modelInfo: {
    completionModelId: string;
    temperature: number;
    maxTokens: number;
  };
}

class KernelService {
  private readonly apiBaseUrl: string;
  private readonly maxRetries: number = 5;
  private readonly initialRetryDelay: number = 3000; // 3 seconds
  private authenticatedFetch: AuthenticatedFetch | null = null;
  
  constructor() {
    // Use the webapi URL from configuration
    this.apiBaseUrl = config.kernelApi?.baseUrl || 'http://localhost:3080';
    logger.debug(`KernelService initialized with API base URL: ${this.apiBaseUrl}`);
  }
  
  /**
   * Set the authenticated fetch function to use for token retrieval
   * @param fetch The authenticated fetch function to use
   */
  setAuthenticatedFetch(fetch: AuthenticatedFetch) {
    this.authenticatedFetch = fetch;
    logger.debug('Authenticated fetch function set');
  }
  
  /**
   * Get an authentication token for the chat-copilot webapi
   * Uses either frontend authenticatedFetch (if available) or backend tokenService
   * @returns Promise resolving to the access token
   */
  async getAuthToken(): Promise<string> {
    try {
      // If authenticatedFetch is set (frontend context), use it
      if (this.authenticatedFetch) {
        logger.debug('Getting auth token using authenticatedFetch (frontend context)');
        const tokenResponse = await this.authenticatedFetch('/api/auth/token');
        const tokenData = await tokenResponse.json();
        const accessToken = tokenData.accessToken;
        
        if (!accessToken) {
          throw new Error('Failed to get access token using authenticatedFetch');
        }
        
        logger.debug('Authentication token obtained from frontend context');
        return accessToken;
      } 
      
      // Otherwise use the backend tokenService (server-side context)
      logger.debug('Getting auth token using tokenService (backend context)');
      
      try {
        const accessToken = await tokenService.getToken();
        
        // In case the token service returns an empty string (for development with auth=none)
        // we should allow it through rather than treating it as an error
        if (accessToken === '') {
          logger.debug('Empty token received from tokenService (likely in development mode)');
          return accessToken;
        }
        
        if (!accessToken) {
          throw new Error('Failed to get access token from tokenService');
        }
        
        logger.debug('Authentication token obtained from tokenService');
        return accessToken;
      } catch (tokenError) {
        // Handle token service errors based on auth type
        if (config.kernelApi?.authType?.toLowerCase() === 'none') {
          logger.debug('Token service failed, but auth type is "none" - proceeding with empty token');
          return '';
        }
        
        // Rethrow if we can't handle this error
        throw tokenError;
      }
    } catch (error) {
      logger.error('Error getting auth token:', error);
      
      // Check if we can proceed without a token
      if (config.kernelApi?.authType?.toLowerCase() === 'none') {
        logger.debug('Returning empty token because auth type is "none"');
        return '';
      }
      
      throw new Error('Failed to get authentication token: ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  
  /**
   * Create a kernel for a channel
   * @param channel The channel to create a kernel for
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns The kernel response
   */
  async createKernel(channel: Channel, authToken?: string): Promise<KernelResponse> {
    const url = `${this.apiBaseUrl}/api/kernel/create`;
    logger.debug(`Creating kernel for channel ${channel.id} at: ${url}`);

    // Update channel status to creating
    await channel.update({
      kernelStatus: 'creating',
      kernelLastUpdated: new Date()
    });

    // Determine the contextId - use folder slug if available, otherwise channel ID
    // This ensures the Qdrant collection name matches: cc-{userId}-{contextId}-default
    let contextId = channel.id;
    if (channel.folderId) {
      const folder = await Folder.findByPk(channel.folderId);
      if (folder && folder.slug) {
        contextId = folder.slug;
        logger.debug(`Using folder slug "${folder.slug}" as contextId for channel ${channel.id}`);
      }
    }

    // Prepare request payload
    const payload: KernelCreateRequest = {
      contextId: contextId,
      contextName: channel.name, // Include the channel name for the system description
      userId: channel.userId, // Include the channel's userId
      completionOptions: {
        modelId: config.kernelApi?.defaultModel || 'gpt-4',
        temperature: 0.7,
      },
      enabledPlugins: ['YouTubePlugin']
    };

    logger.debug(`Creating kernel with userId ${channel.userId}, contextId ${contextId}, contextName: ${channel.name}`);
    
    try {
      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();
      
      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        // Add custom headers for user identification when using pass-through authentication
        'X-User-Id': channel.userId, // Use the channel's userId
        'X-User-Name': 'Channel User' // Default name
      };
      
      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${channel.userId}`);
      }
      
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to create kernel: ${response.status} ${response.statusText} - ${errorText}`);
      }
      
      const data: KernelResponse = await response.json();
      
      // Update channel with success status
      await channel.update({
        kernelStatus: 'created',
        kernelCreatedAt: new Date(),
        kernelLastUpdated: new Date(),
        kernelError: null
      });
      
      logger.debug(`Successfully created kernel for channel ${channel.id}`);
      return data;
    } catch (error: any) {
      // Update channel with error status
      await channel.update({
        kernelStatus: 'failed',
        kernelLastUpdated: new Date(),
        kernelError: error.message || 'Unknown error',
        retryCount: channel.retryCount + 1
      });
      
      logger.error(`Error creating kernel for channel ${channel.id}:`, error);
      throw error;
    }
  }
  
  /**
   * Get information about a kernel
   * @param channelId The channel ID (used as context ID)
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns The kernel info
   */
  async getKernelInfo(channelId: string, authToken?: string): Promise<KernelResponse | null> {
    try {
      // Look up the channel first to get its name for the system description
      const channel = await Channel.findByPk(channelId);
      if (!channel) {
        logger.error(`Channel not found: ${channelId}`);
        return null;
      }

      // Determine the contextId - use folder slug if available, otherwise channel ID
      // This ensures the Qdrant collection name matches: cc-{userId}-{contextId}-default
      let contextId = channelId;
      if (channel.folderId) {
        const folder = await Folder.findByPk(channel.folderId);
        if (folder && folder.slug) {
          contextId = folder.slug;
          logger.debug(`Using folder slug "${folder.slug}" as contextId for channel ${channelId}`);
        }
      }

      const channelName = channel.name ? encodeURIComponent(channel.name) : '';
      const url = `${this.apiBaseUrl}/api/kernel/info?contextId=${contextId}${channelName ? `&contextName=${channelName}` : ''}`;
      logger.debug(`Fetching kernel info for channel ${channelId} (${channel.name}) at: ${url}`);
      
      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();
      
      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Accept': 'application/json',
        // Add custom headers for user identification when using pass-through authentication
        'X-User-Id': channel.userId, // Use the actual channel's userId
        'X-User-Name': 'Channel User'
      };
      
      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${channel.userId}`);
      }
      
      const response = await fetch(url, {
        method: 'GET',
        headers
      });
      
      if (response.status === 404) {
        logger.debug(`No kernel found for channel ${channelId}`);
        return null;
      }
      
      if (!response.ok) {
        throw new Error(`Failed to get kernel info: ${response.status} ${response.statusText}`);
      }
      
      const data: KernelResponse = await response.json();
      return data;
    } catch (error) {
      logger.error(`Error fetching kernel info for channel ${channelId}:`, error);
      return null;
    }
  }
  
  /**
   * Release a kernel
   * @param channelId The channel ID (used as context ID)
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns Whether the release was successful
   */
  async releaseKernel(channelId: string, authToken?: string): Promise<boolean> {
    try {
      // Look up the channel to get its userId and folderId
      const channel = await Channel.findByPk(channelId);
      if (!channel) {
        logger.error(`Channel not found: ${channelId}`);
        return false;
      }

      // Determine the contextId - use folder slug if available, otherwise channel ID
      let contextId = channelId;
      if (channel.folderId) {
        const folder = await Folder.findByPk(channel.folderId);
        if (folder && folder.slug) {
          contextId = folder.slug;
          logger.debug(`Using folder slug "${folder.slug}" as contextId for releasing channel ${channelId}`);
        }
      }

      const url = `${this.apiBaseUrl}/api/kernel/release?contextId=${contextId}`;
      logger.debug(`Releasing kernel for channel ${channelId} at: ${url}`);
      
      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();
      
      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Accept': 'application/json',
        // Add custom headers for user identification when using pass-through authentication
        'X-User-Id': channel.userId, // Use the actual channel's userId
        'X-User-Name': 'Channel User'
      };
      
      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${channel.userId}`);
      }
      
      const response = await fetch(url, {
        method: 'DELETE',
        headers
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        logger.error(`Failed to release kernel: ${response.status} ${response.statusText} - ${errorText}`);
        throw new Error(`Failed to release kernel: ${response.status} ${response.statusText} - ${errorText}`);
      }
      
      logger.debug(`Successfully released kernel for channel ${channelId} (userId: ${channel.userId})`);
      
      // Don't verify by calling getKernelInfo - it will recreate the kernel!
      // The chat-copilot service auto-creates kernels when you query for them
      
      return true;
    } catch (error) {
      logger.error(`Error releasing kernel for channel ${channelId}:`, error);
      return false;
    }
  }
  
  /**
   * Get the Qdrant collection name for a channel
   * Uses folder slug if available, otherwise falls back to channel ID
   * @param channel The channel
   * @returns The collection name prefix (without -default or -memory suffix)
   */
  async getCollectionNamePrefix(channel: Channel): Promise<string> {
    // If channel has a folder/collection, use its slug for the collection name
    if (channel.folderId) {
      const folder = await Folder.findByPk(channel.folderId);
      if (folder && folder.slug) {
        logger.debug(`Using folder slug "${folder.slug}" for channel ${channel.id} collection name`);
        return `cc-${channel.userId}-${folder.slug}`;
      }
    }

    // Fallback to channel ID for backwards compatibility
    logger.debug(`No folder slug found, using channel ID for collection name: ${channel.id}`);
    return `cc-${channel.userId}-${channel.id}`;
  }

  /**
   * Check and update Qdrant collection status for a channel
   * @param channel The channel to check
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   */
  async checkQdrantCollectionStatus(channel: Channel, _authToken?: string): Promise<void> {
    try {
      logger.debug(`Checking Qdrant collection status for channel ${channel.id}`);

      // Get the collection name using folder slug if available
      const collectionPrefix = await this.getCollectionNamePrefix(channel);
      const collectionName = `${collectionPrefix}-default`;

      logger.debug(`Checking for Qdrant collection: ${collectionName}`);

      // Check if collection exists in Qdrant
      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      const response = await fetch(`${qdrantUrl}/collections/${collectionName}`);

      if (response.ok) {
        // Collection exists, update status if not already marked as created
        if (channel.qdrantCollectionStatus !== 'created') {
          await channel.update({
            qdrantCollectionStatus: 'created',
            qdrantCollectionCreatedAt: new Date(),
            qdrantCollectionLastUpdated: new Date(),
            qdrantCollectionError: null
          });
          logger.info(`Updated channel ${channel.id} - Qdrant collection found and status set to created`);
        }
      } else if (response.status === 404) {
        // Collection doesn't exist yet
        logger.debug(`Qdrant collection not yet created for channel ${channel.id}: ${collectionName}`);
      } else {
        // Some other error
        logger.warn(`Error checking Qdrant collection for channel ${channel.id}: ${response.status} ${response.statusText}`);
      }
    } catch (error) {
      logger.error(`Error checking Qdrant collection status for channel ${channel.id}:`, error);
    }
  }
  
  /**
   * Retry kernel creation with exponential backoff
   * @param channel The channel to retry kernel creation for
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   */
  async retryKernelCreation(channel: Channel, authToken?: string): Promise<void> {
    if (channel.retryCount >= this.maxRetries) {
      logger.debug(`Maximum retry count (${this.maxRetries}) reached for channel ${channel.id}`);
      return;
    }

    // Calculate exponential backoff delay
    const delay = this.initialRetryDelay * Math.pow(2, channel.retryCount);

    logger.debug(`Scheduling retry #${channel.retryCount + 1} for channel ${channel.id} in ${delay}ms`);

    // Schedule retry
    setTimeout(async () => {
      try {
        // Get a fresh token for the retry if no manual token is provided
        // This is important as the token might expire between retries
        let token: string | undefined = authToken;
        if (!token) {
          try {
            token = await this.getAuthToken();
          } catch (tokenError) {
            logger.error(`Failed to get auth token for retry #${channel.retryCount + 1}:`, tokenError);
            // Continue with the retry attempt without a token
            // The createKernel method will try to get a token again
          }
        }

        await this.createKernel(channel, token);
      } catch (error) {
        logger.error(`Retry #${channel.retryCount} failed for channel ${channel.id}:`, error);
      }
    }, delay);
  }

  // ============================================================================
  // WIDGET-CENTRIC KERNEL METHODS
  // These methods allow widgets to own their own kernels independently of channels
  // ============================================================================

  /**
   * Get the context ID for a widget (used in Qdrant collection naming)
   * New pattern: Use widget.slug if available, otherwise widget.id
   * @param widget The widget
   * @returns The context ID string
   */
  getWidgetContextId(widget: Widget): string {
    return widget.slug || widget.id;
  }

  /**
   * Get the Qdrant collection name prefix for a widget
   * Uses widget.slug if available, otherwise widget.id
   * @param widget The widget
   * @returns The collection name prefix (without -default or -memory suffix)
   */
  getWidgetCollectionNamePrefix(widget: Widget): string {
    const userId = widget.userId;
    if (!userId) {
      throw new Error(`Widget ${widget.id} does not have a userId set`);
    }
    const contextId = this.getWidgetContextId(widget);
    logger.debug(`Using widget context "${contextId}" for widget ${widget.id} collection name`);
    return `cc-${userId}-${contextId}`;
  }

  /**
   * Get the full Qdrant collection name for a widget
   * @param widget The widget
   * @returns The full collection name (with -default suffix)
   */
  getWidgetCollectionName(widget: Widget): string {
    return `${this.getWidgetCollectionNamePrefix(widget)}-default`;
  }

  /**
   * Create a kernel for a widget
   * @param widget The widget to create a kernel for
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns The kernel response
   */
  async createKernelForWidget(widget: Widget, authToken?: string): Promise<KernelResponse> {
    const url = `${this.apiBaseUrl}/api/kernel/create`;
    logger.debug(`Creating kernel for widget ${widget.id} at: ${url}`);

    if (!widget.userId) {
      throw new Error(`Widget ${widget.id} does not have a userId set - cannot create kernel`);
    }

    // Update widget status to creating
    await widget.update({
      kernelStatus: 'creating',
      kernelLastUpdated: new Date()
    });

    // Get the context ID from widget directly (slug or id)
    const contextId = this.getWidgetContextId(widget);

    // Prepare request payload
    const payload: KernelCreateRequest = {
      contextId: contextId,
      contextName: widget.name, // Include the widget name for the system description
      userId: widget.userId,
      completionOptions: {
        modelId: config.kernelApi?.defaultModel || 'gpt-4',
        temperature: 0.7,
      },
      enabledPlugins: ['YouTubePlugin']
    };

    logger.debug(`Creating kernel with userId ${widget.userId}, contextId ${contextId}, contextName: ${widget.name}`);

    try {
      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();

      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        // Add custom headers for user identification when using pass-through authentication
        'X-User-Id': widget.userId,
        'X-User-Name': 'Widget User'
      };

      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${widget.userId}`);
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to create kernel: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const data: KernelResponse = await response.json();

      // Update widget with success status and collection name
      const collectionName = this.getWidgetCollectionName(widget);
      await widget.update({
        kernelStatus: 'created',
        kernelCreatedAt: new Date(),
        kernelLastUpdated: new Date(),
        kernelError: null,
        qdrantCollectionName: collectionName
      });

      logger.debug(`Successfully created kernel for widget ${widget.id}`);
      return data;
    } catch (error: any) {
      // Update widget with error status
      await widget.update({
        kernelStatus: 'failed',
        kernelLastUpdated: new Date(),
        kernelError: error.message || 'Unknown error',
        retryCount: widget.retryCount + 1
      });

      logger.error(`Error creating kernel for widget ${widget.id}:`, error);
      throw error;
    }
  }

  /**
   * Get information about a kernel for a widget
   * @param widget The widget
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns The kernel info or null if not found
   */
  async getKernelInfoForWidget(widget: Widget, authToken?: string): Promise<KernelResponse | null> {
    try {
      if (!widget.userId) {
        logger.error(`Widget ${widget.id} does not have a userId set`);
        return null;
      }

      const contextId = this.getWidgetContextId(widget);
      const widgetName = widget.name ? encodeURIComponent(widget.name) : '';
      const url = `${this.apiBaseUrl}/api/kernel/info?contextId=${contextId}${widgetName ? `&contextName=${widgetName}` : ''}`;
      logger.debug(`Fetching kernel info for widget ${widget.id} (${widget.name}) at: ${url}`);

      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();

      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Accept': 'application/json',
        'X-User-Id': widget.userId,
        'X-User-Name': 'Widget User'
      };

      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${widget.userId}`);
      }

      const response = await fetch(url, {
        method: 'GET',
        headers
      });

      if (response.status === 404) {
        logger.debug(`No kernel found for widget ${widget.id}`);
        return null;
      }

      if (!response.ok) {
        throw new Error(`Failed to get kernel info: ${response.status} ${response.statusText}`);
      }

      const data: KernelResponse = await response.json();
      return data;
    } catch (error) {
      logger.error(`Error fetching kernel info for widget ${widget.id}:`, error);
      return null;
    }
  }

  /**
   * Release a kernel for a widget
   * @param widget The widget
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   * @returns Whether the release was successful
   */
  async releaseKernelForWidget(widget: Widget, authToken?: string): Promise<boolean> {
    try {
      if (!widget.userId) {
        logger.error(`Widget ${widget.id} does not have a userId set`);
        return false;
      }

      const contextId = this.getWidgetContextId(widget);
      const url = `${this.apiBaseUrl}/api/kernel/release?contextId=${contextId}`;
      logger.debug(`Releasing kernel for widget ${widget.id} at: ${url}`);

      // Get auth token if not provided
      const token = authToken || await this.getAuthToken();

      // Prepare headers with Authorization
      const headers: Record<string, string> = {
        'Accept': 'application/json',
        'X-User-Id': widget.userId,
        'X-User-Name': 'Widget User'
      };

      // Only add Authorization header if token is not empty
      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        logger.debug('Making request without Authorization header - empty token');
        logger.debug(`Using X-User-Id header: ${widget.userId}`);
      }

      const response = await fetch(url, {
        method: 'DELETE',
        headers
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error(`Failed to release kernel: ${response.status} ${response.statusText} - ${errorText}`);
        throw new Error(`Failed to release kernel: ${response.status} ${response.statusText} - ${errorText}`);
      }

      logger.debug(`Successfully released kernel for widget ${widget.id} (userId: ${widget.userId})`);
      return true;
    } catch (error) {
      logger.error(`Error releasing kernel for widget ${widget.id}:`, error);
      return false;
    }
  }

  /**
   * Delete all vectors for a widget from Qdrant collection
   * Uses filter by widget_id to selectively delete only that widget's vectors
   * @param collectionName The Qdrant collection name
   * @param widgetId The widget ID to filter by
   */
  async deleteVectorsByWidgetId(collectionName: string, widgetId: string): Promise<void> {
    try {
      logger.info(`Deleting vectors for widget ${widgetId} from collection ${collectionName}`);

      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      const url = `${qdrantUrl}/collections/${collectionName}/points/delete`;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          filter: {
            must: [
              { key: 'widget_id', match: { value: widgetId } }
            ]
          }
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to delete vectors: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const result = await response.json();
      logger.info(`Deleted vectors for widget ${widgetId} from ${collectionName}:`, result);
    } catch (error: any) {
      logger.error(`Error deleting vectors for widget ${widgetId}:`, error);
      throw error;
    }
  }

  /**
   * Delete vectors for a specific content source from Qdrant collection.
   * Deletes vectors matching either the new content_id tag or the legacy video_id tag
   * to handle both old and new vector formats.
   * @param collectionName The Qdrant collection name
   * @param contentSourceId The content source ID to filter by
   */
  /**
   * Delete all vector points for a specific video from a Qdrant collection.
   * Removes points tagged with content_id:<videoId> and video_id:<videoId> (legacy format).
   * Tolerates a missing collection / 404 response — returns without throwing so callers
   * can treat the deletion as best-effort.
   * @param collectionName The Qdrant collection name (e.g. cc-{userId}-{slug}-default)
   * @param videoId The video DB UUID
   */
  async deleteVectorsByVideoId(collectionName: string, videoId: string): Promise<void> {
    try {
      logger.info(`Deleting vectors for video ${videoId} from collection ${collectionName}`);

      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      const url = `${qdrantUrl}/collections/${collectionName}/points/delete`;

      // Delete vectors with new tag format (content_id)
      const newTagResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filter: {
            must: [
              { key: 'tags', match: { value: `content_id:${videoId}` } }
            ]
          }
        })
      });

      if (!newTagResponse.ok) {
        if (newTagResponse.status === 404) {
          logger.warn(`Collection ${collectionName} not found when deleting vectors for video ${videoId} — skipping`);
          return;
        }
        const errorText = await newTagResponse.text();
        throw new Error(`Failed to delete vectors (content_id) for video ${videoId}: ${newTagResponse.status} ${newTagResponse.statusText} - ${errorText}`);
      }

      // Delete vectors with legacy tag format (video_id)
      const legacyTagResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filter: {
            must: [
              { key: 'tags', match: { value: `video_id:${videoId}` } }
            ]
          }
        })
      });

      if (!legacyTagResponse.ok) {
        if (legacyTagResponse.status === 404) {
          logger.warn(`Collection ${collectionName} not found when deleting legacy vectors for video ${videoId} — skipping`);
          return;
        }
        const errorText = await legacyTagResponse.text();
        throw new Error(`Failed to delete vectors (video_id) for video ${videoId}: ${legacyTagResponse.status} ${legacyTagResponse.statusText} - ${errorText}`);
      }

      logger.info(`Deleted vectors for video ${videoId} from ${collectionName}`);
    } catch (error: any) {
      logger.error(`Error deleting vectors for video ${videoId} from collection ${collectionName}:`, error);
      throw error;
    }
  }

  async deleteVectorsByContentSourceId(collectionName: string, contentSourceId: string): Promise<void> {
    try {
      logger.info(`Deleting vectors for content source ${contentSourceId} from collection ${collectionName}`);

      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      const url = `${qdrantUrl}/collections/${collectionName}/points/delete`;

      // Delete vectors with new tag format (content_id)
      const newTagResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filter: {
            must: [
              { key: 'tags', match: { value: `content_id:${contentSourceId}` } }
            ]
          }
        })
      });

      if (!newTagResponse.ok) {
        const errorText = await newTagResponse.text();
        throw new Error(`Failed to delete vectors (content_id): ${newTagResponse.status} ${newTagResponse.statusText} - ${errorText}`);
      }

      // Delete vectors with legacy tag format (video_id)
      const legacyTagResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filter: {
            must: [
              { key: 'tags', match: { value: `video_id:${contentSourceId}` } }
            ]
          }
        })
      });

      if (!legacyTagResponse.ok) {
        const errorText = await legacyTagResponse.text();
        throw new Error(`Failed to delete vectors (video_id): ${legacyTagResponse.status} ${legacyTagResponse.statusText} - ${errorText}`);
      }

      logger.info(`Deleted vectors for content source ${contentSourceId} from ${collectionName}`);
    } catch (error: any) {
      logger.error(`Error deleting vectors for content source ${contentSourceId}:`, error);
      throw error;
    }
  }

  /**
   * Check and update Qdrant collection status for a widget
   * @param widget The widget to check
   * @param _authToken Optional manual token override (not used for Qdrant, kept for API consistency)
   */
  async checkWidgetQdrantCollectionStatus(widget: Widget, _authToken?: string): Promise<void> {
    try {
      logger.debug(`Checking Qdrant collection status for widget ${widget.id}`);

      if (!widget.userId) {
        logger.error(`Widget ${widget.id} does not have a userId set - cannot check Qdrant status`);
        return;
      }

      // Get the collection name using widget context
      const collectionName = this.getWidgetCollectionName(widget);

      logger.debug(`Checking for Qdrant collection: ${collectionName}`);

      // Check if collection exists in Qdrant
      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
      const response = await fetch(`${qdrantUrl}/collections/${collectionName}`);

      if (response.ok) {
        // Collection exists, update status if not already marked as created
        if (widget.qdrantCollectionStatus !== 'created') {
          await widget.update({
            qdrantCollectionStatus: 'created',
            qdrantCollectionCreatedAt: new Date(),
            qdrantCollectionLastUpdated: new Date(),
            qdrantCollectionError: null,
            qdrantCollectionName: collectionName
          });
          logger.info(`Updated widget ${widget.id} - Qdrant collection found and status set to created`);
        }
      } else if (response.status === 404) {
        // Collection doesn't exist yet
        logger.debug(`Qdrant collection not yet created for widget ${widget.id}: ${collectionName}`);
      } else {
        // Some other error
        logger.warn(`Error checking Qdrant collection for widget ${widget.id}: ${response.status} ${response.statusText}`);
      }
    } catch (error) {
      logger.error(`Error checking Qdrant collection status for widget ${widget.id}:`, error);
    }
  }

  /**
   * Retry kernel creation for a widget with exponential backoff
   * @param widget The widget to retry kernel creation for
   * @param authToken Optional manual token override (if not provided, getAuthToken will be used)
   */
  async retryWidgetKernelCreation(widget: Widget, authToken?: string): Promise<void> {
    if (widget.retryCount >= this.maxRetries) {
      logger.debug(`Maximum retry count (${this.maxRetries}) reached for widget ${widget.id}`);
      return;
    }

    // Calculate exponential backoff delay
    const delay = this.initialRetryDelay * Math.pow(2, widget.retryCount);

    logger.debug(`Scheduling retry #${widget.retryCount + 1} for widget ${widget.id} in ${delay}ms`);

    // Schedule retry
    setTimeout(async () => {
      try {
        // Get a fresh token for the retry if no manual token is provided
        let token: string | undefined = authToken;
        if (!token) {
          try {
            token = await this.getAuthToken();
          } catch (tokenError) {
            logger.error(`Failed to get auth token for retry #${widget.retryCount + 1}:`, tokenError);
          }
        }

        await this.createKernelForWidget(widget, token);
      } catch (error) {
        logger.error(`Retry #${widget.retryCount} failed for widget ${widget.id}:`, error);
      }
    }, delay);
  }

  /**
   * Ensure a widget has a kernel ready (create if needed)
   * This is useful for lazy initialization when content is first added
   * @param widget The widget
   * @param authToken Optional manual token override
   * @returns The kernel response
   */
  async ensureWidgetKernel(widget: Widget, authToken?: string): Promise<KernelResponse | null> {
    // Refresh widget state to get current status
    await widget.reload();
    const currentStatus = widget.kernelStatus;

    // Check if kernel is already created
    if (currentStatus === 'created') {
      logger.debug(`Widget ${widget.id} already has a kernel`);
      return this.getKernelInfoForWidget(widget, authToken);
    }

    // If kernel is currently being created, wait a bit and check again
    if (currentStatus === 'creating') {
      logger.debug(`Widget ${widget.id} kernel is being created, waiting...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
      // Refresh widget state again
      await widget.reload();
      if (widget.kernelStatus === 'created') {
        return this.getKernelInfoForWidget(widget, authToken);
      }
      // If still creating after wait, return null (caller should retry later)
      if (widget.kernelStatus === 'creating') {
        logger.debug(`Widget ${widget.id} kernel still being created after wait`);
        return null;
      }
    }

    // Create kernel if not created or failed
    if (currentStatus === 'pending' || currentStatus === 'failed') {
      logger.debug(`Creating kernel for widget ${widget.id} (status: ${currentStatus})`);
      return this.createKernelForWidget(widget, authToken);
    }

    return null;
  }
}

// Export a singleton instance
export const kernelService = new KernelService();
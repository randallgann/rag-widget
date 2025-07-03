import { YouTubeChannelListResponse, YouTubeSearchListResponse } from './types';
import fetch from 'node-fetch';

// Default API URL if not provided
const YOUTUBE_API_BASE_URL = 'https://www.googleapis.com/youtube/v3';

/**
 * Extract a channel identifier from various YouTube URL formats
 * @param input The URL or handle to extract from
 * @returns The extracted channel identifier
 */
export function extractChannelIdentifier(input: string): string {
  // Remove whitespace
  const trimmedInput = input.trim();
  
  try {
    // Check if it's a URL
    if (trimmedInput.includes('youtube.com') || trimmedInput.includes('youtu.be')) {
      try {
        const url = new URL(trimmedInput);
        
        // Handle /channel/ID format
        if (url.pathname.includes('/channel/')) {
          const match = url.pathname.match(/\/channel\/([^/]+)/);
          if (match && match[1]) return match[1];
        }
        
        // Handle /c/NAME format
        if (url.pathname.includes('/c/')) {
          const match = url.pathname.match(/\/c\/([^/]+)/);
          if (match && match[1]) return match[1];
        }
        
        // Handle /user/NAME format
        if (url.pathname.includes('/user/')) {
          const match = url.pathname.match(/\/user\/([^/]+)/);
          if (match && match[1]) return match[1];
        }
        
        // Handle /@handle format
        if (url.pathname.includes('/@')) {
          const match = url.pathname.match(/\/@([^/]+)/);
          if (match && match[1]) return match[1];
        }
      } catch (urlError) {
        // URL parsing failed, continue with original input
      }
    }
    
    // Handle @handle format (not a URL)
    if (trimmedInput.startsWith('@')) {
      return trimmedInput.substring(1);
    }
    
    // Return as-is for channel IDs or other formats
    return trimmedInput;
  } catch (error) {
    console.error('Error extracting channel identifier:', error);
    return trimmedInput;
  }
}

/**
 * Validates a YouTube channel by ID, handle, or custom URL
 * @param channelIdentifier Channel ID, handle, or custom URL
 * @param apiKey YouTube API key
 * @param fetch Optional fetch implementation
 * @returns The validated channel data or null if not found
 */
export async function validateYouTubeChannel(
  channelIdentifier: string,
  apiKey: string,
  customFetch = fetch
): Promise<YouTubeChannelListResponse | null> {
  try {
    console.log(`Starting channel validation for identifier: "${channelIdentifier}"`);
    
    // Extract clean identifier from URL or handle
    const cleanIdentifier = extractChannelIdentifier(channelIdentifier);
    console.log(`Extracted clean identifier: "${cleanIdentifier}" from input: "${channelIdentifier}"`);
    
    // Check if this is a handle (either starts with @ or was extracted from a @handle URL)
    const isHandle = channelIdentifier.includes('@') || cleanIdentifier.match(/^[a-zA-Z0-9_-]+$/);
    
    // If it looks like a handle, try the handle API first
    if (isHandle && !cleanIdentifier.startsWith('UC')) {
      console.log(`Identifier appears to be a handle, trying handle lookup first`);
      const handleResponse = await fetchChannelByHandle(cleanIdentifier, apiKey, customFetch);
      if (handleResponse && handleResponse.items && handleResponse.items.length > 0) {
        console.log(`Handle lookup successful:`, {
          channelId: handleResponse.items[0].id,
          channelTitle: handleResponse.items[0].snippet.title,
          videoCount: handleResponse.items[0].statistics.videoCount,
          subscriberCount: handleResponse.items[0].statistics.subscriberCount
        });
        return handleResponse;
      }
    }
    
    // Try direct channel ID lookup
    console.log(`Attempting direct channel ID lookup for: ${cleanIdentifier}`);
    const channelResponse = await fetchChannelById(cleanIdentifier, apiKey, customFetch);
    if (channelResponse && channelResponse.items && channelResponse.items.length > 0) {
      console.log(`Direct channel ID lookup successful:`, {
        channelId: channelResponse.items[0].id,
        channelTitle: channelResponse.items[0].snippet.title,
        videoCount: channelResponse.items[0].statistics.videoCount,
        subscriberCount: channelResponse.items[0].statistics.subscriberCount
      });
      return channelResponse;
    }

    // If both handle and ID lookup fail, try searching for the channel as last resort
    console.log(`Direct lookups failed, attempting search for: ${cleanIdentifier}`);
    const searchResponse = await searchForChannel(cleanIdentifier, apiKey, customFetch);
    if (searchResponse && searchResponse.items && searchResponse.items.length > 0) {
      // Get the first result's channel ID
      const channelId = searchResponse.items[0].id.channelId;
      console.log(`Search found channel:`, {
        searchQuery: cleanIdentifier,
        foundChannelId: channelId,
        foundChannelTitle: searchResponse.items[0].snippet.title
      });
      
      if (channelId) {
        // Look up the full channel details
        console.log(`Fetching full details for found channel: ${channelId}`);
        const fullChannelResponse = await fetchChannelById(channelId, apiKey, customFetch);
        if (fullChannelResponse && fullChannelResponse.items && fullChannelResponse.items.length > 0) {
          console.log(`Full channel details retrieved:`, {
            channelId: fullChannelResponse.items[0].id,
            channelTitle: fullChannelResponse.items[0].snippet.title,
            videoCount: fullChannelResponse.items[0].statistics.videoCount,
            subscriberCount: fullChannelResponse.items[0].statistics.subscriberCount
          });
        }
        return fullChannelResponse;
      }
    }

    console.log(`Channel validation failed for identifier: ${channelIdentifier}`);
    return null;
  } catch (error) {
    console.error('Error validating YouTube channel:', error);
    return null;
  }
}

/**
 * Fetches a YouTube channel by ID
 * @param channelId Channel ID
 * @param apiKey YouTube API key
 * @param fetch Optional fetch implementation
 * @returns Channel data or null if not found
 */
export async function fetchChannelById(
  channelId: string,
  apiKey: string,
  customFetch = fetch
): Promise<YouTubeChannelListResponse | null> {
  try {
    const url = new URL(`${YOUTUBE_API_BASE_URL}/channels`);
    url.searchParams.append('part', 'snippet,statistics');
    url.searchParams.append('id', channelId);
    url.searchParams.append('key', apiKey);

    const response = await customFetch(url.toString());
    if (!response.ok) {
      throw new Error(`Failed to fetch channel: ${response.statusText}`);
    }

    const data: YouTubeChannelListResponse = await response.json();
    return data;
  } catch (error) {
    console.error('Error fetching channel by ID:', error);
    return null;
  }
}

/**
 * Fetches a YouTube channel by handle (e.g., @channelname)
 * @param handle Channel handle without @ symbol
 * @param apiKey YouTube API key
 * @param fetch Optional fetch implementation
 * @returns Channel data or null if not found
 */
export async function fetchChannelByHandle(
  handle: string,
  apiKey: string,
  customFetch = fetch
): Promise<YouTubeChannelListResponse | null> {
  try {
    console.log(`Attempting to fetch channel by handle: @${handle}`);
    
    const url = new URL(`${YOUTUBE_API_BASE_URL}/channels`);
    url.searchParams.append('part', 'snippet,statistics');
    url.searchParams.append('forHandle', handle);
    url.searchParams.append('key', apiKey);

    const response = await customFetch(url.toString());
    if (!response.ok) {
      console.log(`Handle lookup failed with status ${response.status}`);
      return null;
    }

    const data: YouTubeChannelListResponse = await response.json();
    
    if (data.items && data.items.length > 0) {
      console.log(`Handle lookup successful for @${handle}:`, {
        channelId: data.items[0].id,
        channelTitle: data.items[0].snippet.title,
        videoCount: data.items[0].statistics.videoCount
      });
    }
    
    return data;
  } catch (error) {
    console.error('Error fetching channel by handle:', error);
    return null;
  }
}

/**
 * Searches for a YouTube channel by handle or custom URL
 * @param query Channel handle or custom URL
 * @param apiKey YouTube API key
 * @param fetch Optional fetch implementation
 * @returns Search results or null if error
 */
export async function searchForChannel(
  query: string,
  apiKey: string,
  customFetch = fetch
): Promise<YouTubeSearchListResponse | null> {
  try {
    // Clean up the query (remove @ symbol if present)
    const cleanQuery = query.startsWith('@') ? query.substring(1) : query;
    
    const url = new URL(`${YOUTUBE_API_BASE_URL}/search`);
    url.searchParams.append('part', 'snippet');
    url.searchParams.append('q', cleanQuery);
    url.searchParams.append('type', 'channel');
    url.searchParams.append('maxResults', '1');
    url.searchParams.append('key', apiKey);

    const response = await customFetch(url.toString());
    if (!response.ok) {
      throw new Error(`Failed to search for channel: ${response.statusText}`);
    }

    const data: YouTubeSearchListResponse = await response.json();
    return data;
  } catch (error) {
    console.error('Error searching for channel:', error);
    return null;
  }
}
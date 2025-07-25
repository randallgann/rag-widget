// System Description API Service
// Handles communication with chat-copilot system description endpoints

interface SystemDescriptionResponse {
  contextId: string;
  systemDescription: string;
  hasCustomSystemDescription?: boolean;
  safeSystemDescription?: string;
}

interface SystemDescriptionUpdateRequest {
  contextId: string;
  systemDescription: string;
}

interface SystemDescriptionResetResponse {
  success: boolean;
  contextId: string;
  message: string;
}

class SystemDescriptionService {
  private baseUrl: string = '';

  // Set the API base URL (will be configured by the chat config service)
  setApiUrl(url: string) {
    this.baseUrl = url;
  }

  /**
   * Get system description for a context
   * @param contextId The context ID (e.g., channel ID)
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getSystemDescription(contextId: string, authToken: string, userId?: string, userName?: string): Promise<SystemDescriptionResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription?contextId=${encodeURIComponent(contextId)}`;
    
    console.debug(`Fetching system description for context ${contextId} from: ${url}`);
    
    // Build headers object
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    // Add Authorization header if token is provided
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    // Add user identification headers if provided
    if (userId) {
      headers['X-User-Id'] = userId;
      console.debug(`Including X-User-Id header: ${userId}`);
    }

    if (userName) {
      headers['X-User-Name'] = userName;
      console.debug(`Including X-User-Name header: ${userName}`);
    }

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get system description: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('System description retrieved successfully:', data);
    console.debug('Response systemDescription field:', data.systemDescription);
    console.debug('Response hasCustomSystemDescription field:', data.hasCustomSystemDescription);
    return data;
  }

  /**
   * Update system description for a context
   * @param contextId The context ID (e.g., channel ID)
   * @param systemDescription The new system description
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async updateSystemDescription(
    contextId: string, 
    systemDescription: string, 
    authToken: string,
    userId?: string,
    userName?: string
  ): Promise<SystemDescriptionResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription`;
    
    console.debug(`Updating system description for context ${contextId}`);
    
    const payload: SystemDescriptionUpdateRequest = {
      contextId,
      systemDescription
    };

    // Build headers object
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    // Add Authorization header if token is provided
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    // Add user identification headers if provided
    if (userId) {
      headers['X-User-Id'] = userId;
      console.debug(`Including X-User-Id header: ${userId}`);
    }

    if (userName) {
      headers['X-User-Name'] = userName;
      console.debug(`Including X-User-Name header: ${userName}`);
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`Failed to update system description: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('System description updated successfully');
    return data;
  }

  /**
   * Reset system description to default for a context
   * @param contextId The context ID (e.g., channel ID)
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async resetSystemDescription(contextId: string, authToken: string, userId?: string, userName?: string): Promise<SystemDescriptionResetResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription/reset?contextId=${encodeURIComponent(contextId)}`;
    
    console.debug(`Resetting system description for context ${contextId}`);
    
    // Build headers object
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    // Add Authorization header if token is provided
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    // Add user identification headers if provided
    if (userId) {
      headers['X-User-Id'] = userId;
      console.debug(`Including X-User-Id header: ${userId}`);
    }

    if (userName) {
      headers['X-User-Name'] = userName;
      console.debug(`Including X-User-Name header: ${userName}`);
    }

    const response = await fetch(url, {
      method: 'POST',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to reset system description: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('System description reset successfully');
    return data;
  }
}

// Export singleton instance
export const systemDescriptionService = new SystemDescriptionService();
export type { SystemDescriptionResponse, SystemDescriptionUpdateRequest, SystemDescriptionResetResponse };
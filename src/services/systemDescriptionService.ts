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
   */
  async getSystemDescription(contextId: string, authToken: string): Promise<SystemDescriptionResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription?contextId=${encodeURIComponent(contextId)}`;
    
    console.debug(`Fetching system description for context ${contextId} from: ${url}`);
    
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${authToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to get system description: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('System description retrieved successfully');
    return data;
  }

  /**
   * Update system description for a context
   * @param contextId The context ID (e.g., channel ID)
   * @param systemDescription The new system description
   * @param authToken Authentication token
   */
  async updateSystemDescription(
    contextId: string, 
    systemDescription: string, 
    authToken: string
  ): Promise<SystemDescriptionResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription`;
    
    console.debug(`Updating system description for context ${contextId}`);
    
    const payload: SystemDescriptionUpdateRequest = {
      contextId,
      systemDescription
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${authToken}`,
        'Content-Type': 'application/json'
      },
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
   */
  async resetSystemDescription(contextId: string, authToken: string): Promise<SystemDescriptionResetResponse> {
    const url = `${this.baseUrl}/userconfig/systemdescription/reset?contextId=${encodeURIComponent(contextId)}`;
    
    console.debug(`Resetting system description for context ${contextId}`);
    
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${authToken}`,
        'Content-Type': 'application/json'
      }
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
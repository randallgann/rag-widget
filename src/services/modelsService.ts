// Models API Service
// Handles communication with chat-copilot models and model selection endpoints

import {
  AvailableModel,
  SelectedModelResponse,
  UpdateSelectedModelRequest,
  UpdateSelectedModelResponse
} from '../types/api';

interface DefaultModelResponse {
  defaultModelId: string;
  model: AvailableModel | null;
}

interface ModelsByProviderResponse {
  [provider: string]: AvailableModel[];
}

class ModelsService {
  private baseUrl: string = '';

  // Set the API base URL (will be configured by the chat config service)
  setApiUrl(url: string) {
    this.baseUrl = url;
  }

  /**
   * Get all available models
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getAvailableModels(authToken: string, userId?: string, userName?: string): Promise<AvailableModel[]> {
    const url = `${this.baseUrl}/api/models`;

    console.debug(`Fetching available models from: ${url}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get available models: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('Available models retrieved successfully:', data);
    return data;
  }

  /**
   * Get a specific model by ID
   * @param modelId The model ID
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getModel(modelId: string, authToken: string, userId?: string, userName?: string): Promise<AvailableModel> {
    const url = `${this.baseUrl}/api/models/${encodeURIComponent(modelId)}`;

    console.debug(`Fetching model ${modelId} from: ${url}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get model: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('Model retrieved successfully:', data);
    return data;
  }

  /**
   * Get the default model
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getDefaultModel(authToken: string, userId?: string, userName?: string): Promise<DefaultModelResponse> {
    const url = `${this.baseUrl}/api/models/default`;

    console.debug(`Fetching default model from: ${url}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get default model: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('Default model retrieved successfully:', data);
    return data;
  }

  /**
   * Get models grouped by provider
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getModelsByProvider(authToken: string, userId?: string, userName?: string): Promise<ModelsByProviderResponse> {
    const url = `${this.baseUrl}/api/models/by-provider`;

    console.debug(`Fetching models by provider from: ${url}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get models by provider: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('Models by provider retrieved successfully:', data);
    return data;
  }

  /**
   * Get the currently selected model for a context
   * @param contextId The context ID (e.g., channel ID)
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async getSelectedModel(contextId: string, authToken: string, userId?: string, userName?: string): Promise<SelectedModelResponse> {
    const url = `${this.baseUrl}/userconfig/model?contextId=${encodeURIComponent(contextId)}`;

    console.debug(`Fetching selected model for context ${contextId} from: ${url}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'GET',
      headers
    });

    if (!response.ok) {
      throw new Error(`Failed to get selected model: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    console.debug('Selected model retrieved successfully:', data);
    return data;
  }

  /**
   * Update the selected model for a context
   * @param request The update request containing contextId and modelId
   * @param authToken Authentication token
   * @param userId The ID of the user making the request
   * @param userName The name of the user making the request
   */
  async updateSelectedModel(
    request: UpdateSelectedModelRequest,
    authToken: string,
    userId?: string,
    userName?: string
  ): Promise<UpdateSelectedModelResponse> {
    const url = `${this.baseUrl}/userconfig/model`;

    console.debug(`Updating selected model for context ${request.contextId}`);

    const headers = this.buildHeaders(authToken, userId, userName);

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(request)
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => null);
      const errorMessage = errorData?.error || `${response.status} ${response.statusText}`;
      throw new Error(`Failed to update selected model: ${errorMessage}`);
    }

    const data = await response.json();
    console.debug('Selected model updated successfully:', data);
    return data;
  }

  /**
   * Build headers object with optional auth and user identification
   */
  private buildHeaders(authToken?: string, userId?: string, userName?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    if (userId) {
      headers['X-User-Id'] = userId;
      console.debug(`Including X-User-Id header: ${userId}`);
    }

    if (userName) {
      headers['X-User-Name'] = userName;
      console.debug(`Including X-User-Name header: ${userName}`);
    }

    return headers;
  }
}

// Export singleton instance
export const modelsService = new ModelsService();
export type { DefaultModelResponse, ModelsByProviderResponse };

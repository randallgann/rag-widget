interface ChatConfig {
  chatApiUrl: string;
}

class ConfigService {
  private config: ChatConfig | null = null;
  private configPromise: Promise<ChatConfig> | null = null;

  /**
   * Fetch the chat configuration from the API
   * Uses caching to avoid multiple requests
   */
  async getChatConfig(): Promise<ChatConfig> {
    // If we already have the config, return it
    if (this.config) {
      return this.config;
    }

    // If a request is already in progress, wait for it
    if (this.configPromise) {
      return this.configPromise;
    }

    // Start a new request
    this.configPromise = fetch('/api/config/chat')
      .then((response: Response) => response.json())
      .then((config: ChatConfig) => {
        this.config = config;
        this.configPromise = null;
        console.debug('Chat configuration loaded:', config);
        return config;
      })
      .catch((error: any) => {
        console.error('Failed to load chat configuration:', error);
        this.configPromise = null;
        // Return default configuration on error
        return { chatApiUrl: 'http://localhost:3080' };
      });

    return this.configPromise;
  }

  /**
   * Clear the cached configuration
   * Useful for testing or when configuration might have changed
   */
  clearCache(): void {
    this.config = null;
    this.configPromise = null;
  }
}

// Export singleton instance
export const configService = new ConfigService();
import UserApiKey, { AIProvider, ValidationStatus } from '../db/models/UserApiKey';
import { ApiKeyEncryptionService } from './encryption/apiKeyEncryptionService';
import { logger } from '../config/logger';

interface CreateKeyParams {
  userId: string;
  provider: AIProvider;
  apiKey: string;
  keyName?: string;
}

interface KeyValidationResult {
  isValid: boolean;
  error?: string;
}

interface UserApiKeyInfo {
  id: string;
  provider: AIProvider;
  keyName: string;
  validationStatus: ValidationStatus;
  lastValidatedAt: Date | null;
  maskedKey: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Service for managing user-owned API keys for AI providers (BYOK - Bring Your Own Key)
 */
export class UserApiKeyService {
  private encryptionService: ApiKeyEncryptionService;

  constructor() {
    this.encryptionService = new ApiKeyEncryptionService();
  }

  /**
   * Create a new API key for a user
   */
  async createKey(params: CreateKeyParams): Promise<UserApiKey> {
    const { userId, provider, apiKey, keyName } = params;

    // Validate key format
    const formatValid = this.validateKeyFormat(provider, apiKey);
    if (!formatValid.isValid) {
      throw new Error(formatValid.error);
    }

    // Check if user already has a key for this provider with the same name
    const existingKey = await UserApiKey.findOne({
      where: {
        userId,
        provider,
        keyName: keyName || 'default',
        isActive: true,
      },
    });

    if (existingKey) {
      throw new Error(`You already have an active ${provider} API key with name "${keyName || 'default'}". Delete it first or use a different name.`);
    }

    // Validate key with provider API
    const providerValid = await this.validateWithProvider(provider, apiKey);

    const encryptedKey = this.encryptionService.encrypt(apiKey);

    const key = await UserApiKey.create({
      userId,
      provider,
      encryptedKey,
      keyName: keyName || 'default',
      validationStatus: providerValid.isValid ? 'valid' : 'invalid',
      lastValidatedAt: new Date(),
    });

    logger.info(`API key created for user ${userId}, provider ${provider}, status: ${key.validationStatus}`);
    return key;
  }

  /**
   * Get the decrypted API key for a user and provider
   */
  async getDecryptedKey(userId: string, provider: AIProvider): Promise<string | null> {
    const key = await UserApiKey.findOne({
      where: { userId, provider, isActive: true },
    });

    if (!key) return null;

    return this.encryptionService.decrypt(key.encryptedKey);
  }

  /**
   * List all API keys for a user (with masked key values)
   */
  async listUserKeys(userId: string): Promise<UserApiKeyInfo[]> {
    const keys = await UserApiKey.findAll({
      where: { userId, isActive: true },
      order: [['createdAt', 'DESC']],
    });

    return keys.map(key => {
      const decrypted = this.encryptionService.decrypt(key.encryptedKey);
      return {
        id: key.id,
        provider: key.provider,
        keyName: key.keyName,
        validationStatus: key.validationStatus,
        lastValidatedAt: key.lastValidatedAt,
        maskedKey: this.encryptionService.maskKey(decrypted),
        isActive: key.isActive,
        createdAt: key.createdAt,
        updatedAt: key.updatedAt,
      };
    });
  }

  /**
   * Delete (soft delete) an API key
   */
  async deleteKey(userId: string, keyId: string): Promise<void> {
    const result = await UserApiKey.update(
      { isActive: false },
      { where: { id: keyId, userId } }
    );

    if (result[0] === 0) {
      throw new Error('API key not found or already deleted');
    }

    logger.info(`API key ${keyId} deleted for user ${userId}`);
  }

  /**
   * Check if user has a valid key for a provider
   */
  async hasKeyForProvider(userId: string, provider: AIProvider): Promise<boolean> {
    const count = await UserApiKey.count({
      where: { userId, provider, isActive: true, validationStatus: 'valid' },
    });
    return count > 0;
  }

  /**
   * Get all provider statuses for a user
   */
  async getProviderStatuses(userId: string): Promise<Record<AIProvider, {
    hasKey: boolean;
    validationStatus: ValidationStatus | null;
    keyId?: string;
    maskedKey?: string;
    lastValidatedAt?: Date | null;
  }>> {
    const providers: AIProvider[] = ['openai', 'google', 'anthropic', 'xai'];
    const result: Record<AIProvider, {
      hasKey: boolean;
      validationStatus: ValidationStatus | null;
      keyId?: string;
      maskedKey?: string;
      lastValidatedAt?: Date | null;
    }> = {
      openai: { hasKey: false, validationStatus: null },
      google: { hasKey: false, validationStatus: null },
      anthropic: { hasKey: false, validationStatus: null },
      xai: { hasKey: false, validationStatus: null },
    };

    const keys = await UserApiKey.findAll({
      where: { userId, isActive: true },
      attributes: ['id', 'provider', 'validationStatus', 'encryptedKey', 'lastValidatedAt'],
    });

    for (const key of keys) {
      if (providers.includes(key.provider)) {
        const decrypted = this.encryptionService.decrypt(key.encryptedKey);
        result[key.provider] = {
          hasKey: true,
          validationStatus: key.validationStatus,
          keyId: key.id,
          maskedKey: this.encryptionService.maskKey(decrypted),
          lastValidatedAt: key.lastValidatedAt,
        };
      }
    }

    return result;
  }

  /**
   * Re-validate an existing API key
   */
  async revalidateKey(userId: string, keyId: string): Promise<{ isValid: boolean; error?: string }> {
    const key = await UserApiKey.findOne({
      where: { id: keyId, userId, isActive: true },
    });

    if (!key) {
      throw new Error('API key not found');
    }

    const decryptedKey = this.encryptionService.decrypt(key.encryptedKey);
    const validationResult = await this.validateWithProvider(key.provider, decryptedKey);

    await key.update({
      validationStatus: validationResult.isValid ? 'valid' : 'invalid',
      lastValidatedAt: new Date(),
    });

    logger.info(`API key ${keyId} revalidated for user ${userId}, status: ${validationResult.isValid ? 'valid' : 'invalid'}`);

    return validationResult;
  }

  /**
   * Validate API key format based on provider patterns
   * Note: Patterns are intentionally permissive - actual validation happens via API call
   */
  private validateKeyFormat(provider: AIProvider, key: string): KeyValidationResult {
    const patterns: Record<AIProvider, { pattern: RegExp; description: string }> = {
      openai: {
        // OpenAI keys: sk-xxx, sk-proj-xxx, sk-org-xxx formats
        pattern: /^sk-[a-zA-Z0-9_-]{20,}$/,
        description: 'OpenAI keys should start with "sk-" followed by alphanumeric characters',
      },
      google: {
        // Google API keys start with AIza
        pattern: /^AIza[a-zA-Z0-9_-]{30,}$/,
        description: 'Google API keys should start with "AIza"',
      },
      anthropic: {
        // Anthropic keys: sk-ant-api03-xxx or similar formats with hyphens and underscores
        pattern: /^sk-ant-[a-zA-Z0-9_-]{20,}$/,
        description: 'Anthropic keys should start with "sk-ant-"',
      },
      xai: {
        // xAI keys start with xai-
        pattern: /^xai-[a-zA-Z0-9_-]{20,}$/,
        description: 'xAI keys should start with "xai-"',
      },
    };

    const { pattern, description } = patterns[provider];

    if (!pattern.test(key)) {
      return { isValid: false, error: `Invalid ${provider} API key format. ${description}` };
    }
    return { isValid: true };
  }

  /**
   * Validate API key by making a minimal API call to the provider
   */
  private async validateWithProvider(provider: AIProvider, key: string): Promise<KeyValidationResult> {
    try {
      const endpoints: Record<AIProvider, { url: string; method: string; headers: Record<string, string>; body?: string }> = {
        openai: {
          url: 'https://api.openai.com/v1/models',
          method: 'GET',
          headers: { 'Authorization': `Bearer ${key}` },
        },
        google: {
          url: `https://generativelanguage.googleapis.com/v1/models?key=${key}`,
          method: 'GET',
          headers: {},
        },
        anthropic: {
          url: 'https://api.anthropic.com/v1/messages',
          method: 'POST',
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'claude-3-haiku-20240307',
            max_tokens: 1,
            messages: [{ role: 'user', content: 'test' }],
          }),
        },
        xai: {
          url: 'https://api.x.ai/v1/models',
          method: 'GET',
          headers: { 'Authorization': `Bearer ${key}` },
        },
      };

      const config = endpoints[provider];
      const response = await fetch(config.url, {
        method: config.method,
        headers: config.headers,
        body: config.body,
      });

      // 401/403 = invalid key, other errors might be rate limiting etc.
      if (response.status === 401 || response.status === 403) {
        return { isValid: false, error: 'Invalid API key - authentication failed' };
      }

      // For Anthropic, a 400 with invalid model or other issues is still a valid key
      // 200-299 or certain 4xx errors indicate the key is valid
      if (response.status >= 200 && response.status < 500) {
        return { isValid: true };
      }

      return { isValid: false, error: `Provider returned status ${response.status}` };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error(`Error validating ${provider} key:`, error);
      // Network errors shouldn't invalidate the key - mark as pending
      return { isValid: false, error: `Failed to validate key: ${errorMessage}` };
    }
  }
}

// Singleton instance for easy import
export const userApiKeyService = new UserApiKeyService();

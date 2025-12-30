import crypto from 'crypto';
import { logger } from '../../config/logger';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

// Default development encryption key (32 bytes = 64 hex chars)
// WARNING: This should NEVER be used in production!
const DEV_ENCRYPTION_KEY = 'a'.repeat(64);

/**
 * Service for encrypting and decrypting user API keys using AES-256-GCM
 *
 * The encryption uses:
 * - AES-256-GCM for authenticated encryption
 * - Random IV (initialization vector) for each encryption
 * - Authentication tag to verify data integrity
 *
 * Format of encrypted data: iv:authTag:encryptedData (all in hex)
 */
export class ApiKeyEncryptionService {
  private encryptionKey: Buffer;

  constructor() {
    const key = process.env.API_KEY_ENCRYPTION_SECRET;

    if (!key) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('API_KEY_ENCRYPTION_SECRET must be set in production');
      }
      // Use development key and log warning
      logger.warn('API_KEY_ENCRYPTION_SECRET not set - using development default. DO NOT use in production!');
      this.encryptionKey = Buffer.from(DEV_ENCRYPTION_KEY, 'hex');
    } else if (key.length !== 64) {
      throw new Error('API_KEY_ENCRYPTION_SECRET must be 64 hex characters (32 bytes)');
    } else {
      this.encryptionKey = Buffer.from(key, 'hex');
    }
  }

  /**
   * Encrypt an API key
   * @param apiKey - The plaintext API key to encrypt
   * @returns Encrypted string in format: iv:authTag:encryptedData
   */
  encrypt(apiKey: string): string {
    if (!apiKey || typeof apiKey !== 'string') {
      throw new Error('API key must be a non-empty string');
    }

    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, this.encryptionKey, iv);

    let encrypted = cipher.update(apiKey, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    // Format: iv:authTag:encryptedData
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
  }

  /**
   * Decrypt an encrypted API key
   * @param encryptedData - The encrypted string in format: iv:authTag:encryptedData
   * @returns The decrypted plaintext API key
   */
  decrypt(encryptedData: string): string {
    if (!encryptedData || typeof encryptedData !== 'string') {
      throw new Error('Encrypted data must be a non-empty string');
    }

    const parts = encryptedData.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted data format');
    }

    const [ivHex, authTagHex, encrypted] = parts;

    if (!ivHex || !authTagHex || !encrypted) {
      throw new Error('Invalid encrypted data format - missing components');
    }

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    if (iv.length !== IV_LENGTH) {
      throw new Error('Invalid IV length');
    }

    if (authTag.length !== AUTH_TAG_LENGTH) {
      throw new Error('Invalid auth tag length');
    }

    const decipher = crypto.createDecipheriv(ALGORITHM, this.encryptionKey, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  /**
   * Mask an API key for display (show first 4 and last 4 characters)
   * @param key - The API key to mask
   * @returns Masked key like "sk-a...xyz1"
   */
  maskKey(key: string): string {
    if (!key || key.length <= 8) {
      return '****';
    }
    return key.substring(0, 4) + '...' + key.substring(key.length - 4);
  }

  /**
   * Generate a new encryption key (for key rotation)
   * @returns A new 64-character hex string suitable for API_KEY_ENCRYPTION_SECRET
   */
  static generateEncryptionKey(): string {
    return crypto.randomBytes(32).toString('hex');
  }
}

// Singleton instance for easy import
export const apiKeyEncryptionService = new ApiKeyEncryptionService();

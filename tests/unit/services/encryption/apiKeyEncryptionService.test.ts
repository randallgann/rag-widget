import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { ApiKeyEncryptionService } from '../../../../src/services/encryption/apiKeyEncryptionService';

describe('ApiKeyEncryptionService', () => {
  const VALID_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    // Save original env
    originalEnv = { ...process.env };
    // Set test encryption key
    process.env.API_KEY_ENCRYPTION_SECRET = VALID_KEY;
  });

  afterEach(() => {
    // Restore original env
    process.env = originalEnv;
  });

  describe('constructor', () => {
    it('should initialize with valid 64-character hex key', () => {
      expect(() => new ApiKeyEncryptionService()).not.toThrow();
    });

    it('should throw error for invalid key length', () => {
      process.env.API_KEY_ENCRYPTION_SECRET = 'short';
      expect(() => new ApiKeyEncryptionService()).toThrow('API_KEY_ENCRYPTION_SECRET must be 64 hex characters');
    });

    it('should throw error in production when key is missing', () => {
      delete process.env.API_KEY_ENCRYPTION_SECRET;
      process.env.NODE_ENV = 'production';
      expect(() => new ApiKeyEncryptionService()).toThrow('API_KEY_ENCRYPTION_SECRET must be set in production');
    });

    it('should use development default when key is missing in non-production', () => {
      delete process.env.API_KEY_ENCRYPTION_SECRET;
      process.env.NODE_ENV = 'development';
      // Should not throw, uses dev default
      expect(() => new ApiKeyEncryptionService()).not.toThrow();
    });
  });

  describe('encrypt', () => {
    let service: ApiKeyEncryptionService;

    beforeEach(() => {
      service = new ApiKeyEncryptionService();
    });

    it('should encrypt an API key', () => {
      const apiKey = 'sk-test-key-12345';
      const encrypted = service.encrypt(apiKey);

      expect(encrypted).toBeDefined();
      expect(typeof encrypted).toBe('string');
      expect(encrypted).not.toBe(apiKey);
    });

    it('should produce output in correct format (iv:authTag:encrypted)', () => {
      const apiKey = 'sk-test-key-12345';
      const encrypted = service.encrypt(apiKey);

      const parts = encrypted.split(':');
      expect(parts.length).toBe(3);

      // IV should be 32 hex chars (16 bytes)
      expect(parts[0].length).toBe(32);
      // Auth tag should be 32 hex chars (16 bytes)
      expect(parts[1].length).toBe(32);
      // Encrypted data should be present
      expect(parts[2].length).toBeGreaterThan(0);
    });

    it('should produce different outputs for same input (due to random IV)', () => {
      const apiKey = 'sk-test-key-12345';
      const encrypted1 = service.encrypt(apiKey);
      const encrypted2 = service.encrypt(apiKey);

      expect(encrypted1).not.toBe(encrypted2);
    });

    it('should throw error for empty string', () => {
      expect(() => service.encrypt('')).toThrow('API key must be a non-empty string');
    });

    it('should throw error for null input', () => {
      expect(() => service.encrypt(null as unknown as string)).toThrow('API key must be a non-empty string');
    });

    it('should throw error for undefined input', () => {
      expect(() => service.encrypt(undefined as unknown as string)).toThrow('API key must be a non-empty string');
    });

    it('should handle special characters', () => {
      const apiKey = 'sk-ant-api01-unicode-🔑-special!@#$%^&*()';
      const encrypted = service.encrypt(apiKey);
      expect(encrypted).toBeDefined();
    });

    it('should handle very long API keys', () => {
      const apiKey = 'sk-' + 'a'.repeat(1000);
      const encrypted = service.encrypt(apiKey);
      expect(encrypted).toBeDefined();
    });
  });

  describe('decrypt', () => {
    let service: ApiKeyEncryptionService;

    beforeEach(() => {
      service = new ApiKeyEncryptionService();
    });

    it('should decrypt an encrypted API key', () => {
      const originalKey = 'sk-test-key-12345';
      const encrypted = service.encrypt(originalKey);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(originalKey);
    });

    it('should correctly decrypt special characters', () => {
      const originalKey = 'sk-ant-api01-unicode-🔑-special!@#$%^&*()';
      const encrypted = service.encrypt(originalKey);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(originalKey);
    });

    it('should correctly decrypt very long API keys', () => {
      const originalKey = 'sk-' + 'a'.repeat(1000);
      const encrypted = service.encrypt(originalKey);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(originalKey);
    });

    it('should throw error for empty string', () => {
      expect(() => service.decrypt('')).toThrow('Encrypted data must be a non-empty string');
    });

    it('should throw error for null input', () => {
      expect(() => service.decrypt(null as unknown as string)).toThrow('Encrypted data must be a non-empty string');
    });

    it('should throw error for invalid format (missing parts)', () => {
      expect(() => service.decrypt('onlyonepart')).toThrow('Invalid encrypted data format');
    });

    it('should throw error for invalid format (only two parts)', () => {
      expect(() => service.decrypt('part1:part2')).toThrow('Invalid encrypted data format');
    });

    it('should throw error for tampered auth tag', () => {
      const originalKey = 'sk-test-key-12345';
      const encrypted = service.encrypt(originalKey);
      const parts = encrypted.split(':');
      // Tamper with auth tag
      parts[1] = 'f'.repeat(32);
      const tampered = parts.join(':');

      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('should throw error for tampered encrypted data', () => {
      const originalKey = 'sk-test-key-12345';
      const encrypted = service.encrypt(originalKey);
      const parts = encrypted.split(':');
      // Tamper with encrypted data: flip every bit of the first byte, so it always changes
      // (overwriting it with 'ff' was a no-op whenever the ciphertext already began with ff).
      const flipped = (parseInt(parts[2].substring(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0');
      parts[2] = flipped + parts[2].substring(2);
      const tampered = parts.join(':');

      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('should throw error for invalid IV length', () => {
      expect(() => service.decrypt('abc:' + 'f'.repeat(32) + ':encrypted')).toThrow('Invalid IV length');
    });

    it('should throw error for invalid auth tag length', () => {
      expect(() => service.decrypt('f'.repeat(32) + ':abc:encrypted')).toThrow('Invalid auth tag length');
    });
  });

  describe('encrypt/decrypt round-trip', () => {
    let service: ApiKeyEncryptionService;

    beforeEach(() => {
      service = new ApiKeyEncryptionService();
    });

    const testCases = [
      { name: 'OpenAI key', key: 'sk-proj-abc123xyz789' },
      { name: 'Anthropic key', key: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' },
      { name: 'Google key', key: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ12345678' },
      { name: 'xAI key', key: 'xai-abc123xyz789def456' },
      { name: 'key with spaces', key: 'sk-test with spaces 123' },
      { name: 'key with newlines', key: 'sk-test\nwith\nnewlines' },
      { name: 'unicode key', key: 'sk-测试密钥-🔐' },
      { name: 'empty-ish key', key: ' ' },
    ];

    testCases.forEach(({ name, key }) => {
      it(`should round-trip ${name}`, () => {
        const encrypted = service.encrypt(key);
        const decrypted = service.decrypt(encrypted);
        expect(decrypted).toBe(key);
      });
    });
  });

  describe('maskKey', () => {
    let service: ApiKeyEncryptionService;

    beforeEach(() => {
      service = new ApiKeyEncryptionService();
    });

    it('should mask a normal API key', () => {
      const key = 'sk-proj-abc123xyz789';
      const masked = service.maskKey(key);

      expect(masked).toBe('sk-p...z789');
    });

    it('should mask showing first 4 and last 4 characters', () => {
      const key = 'abcdefghijklmnop';
      const masked = service.maskKey(key);

      expect(masked).toBe('abcd...mnop');
    });

    it('should return **** for short keys', () => {
      expect(service.maskKey('short')).toBe('****');
      expect(service.maskKey('12345678')).toBe('****');
    });

    it('should return **** for empty key', () => {
      expect(service.maskKey('')).toBe('****');
    });

    it('should return **** for null/undefined', () => {
      expect(service.maskKey(null as unknown as string)).toBe('****');
      expect(service.maskKey(undefined as unknown as string)).toBe('****');
    });

    it('should handle key with exactly 9 characters', () => {
      const key = '123456789';
      const masked = service.maskKey(key);
      expect(masked).toBe('1234...6789');
    });
  });

  describe('generateEncryptionKey', () => {
    it('should generate a 64-character hex string', () => {
      const key = ApiKeyEncryptionService.generateEncryptionKey();

      expect(key.length).toBe(64);
      expect(/^[0-9a-f]+$/.test(key)).toBe(true);
    });

    it('should generate unique keys each time', () => {
      const key1 = ApiKeyEncryptionService.generateEncryptionKey();
      const key2 = ApiKeyEncryptionService.generateEncryptionKey();

      expect(key1).not.toBe(key2);
    });

    it('should generate keys that can be used for encryption', () => {
      const generatedKey = ApiKeyEncryptionService.generateEncryptionKey();
      process.env.API_KEY_ENCRYPTION_SECRET = generatedKey;

      const service = new ApiKeyEncryptionService();
      const apiKey = 'sk-test-key-12345';

      const encrypted = service.encrypt(apiKey);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(apiKey);
    });
  });

  describe('cross-instance encryption', () => {
    it('should decrypt with a different instance using same key', () => {
      const service1 = new ApiKeyEncryptionService();
      const service2 = new ApiKeyEncryptionService();

      const apiKey = 'sk-test-key-12345';
      const encrypted = service1.encrypt(apiKey);
      const decrypted = service2.decrypt(encrypted);

      expect(decrypted).toBe(apiKey);
    });

    it('should fail to decrypt with different encryption key', () => {
      const service1 = new ApiKeyEncryptionService();
      const apiKey = 'sk-test-key-12345';
      const encrypted = service1.encrypt(apiKey);

      // Change the encryption key
      process.env.API_KEY_ENCRYPTION_SECRET = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
      const service2 = new ApiKeyEncryptionService();

      expect(() => service2.decrypt(encrypted)).toThrow();
    });
  });

  describe('security properties', () => {
    let service: ApiKeyEncryptionService;

    beforeEach(() => {
      service = new ApiKeyEncryptionService();
    });

    it('should not leak key information in encrypted output', () => {
      const apiKey = 'sk-proj-abc123xyz789';
      const encrypted = service.encrypt(apiKey);

      // Encrypted output should not contain plaintext key
      expect(encrypted.includes(apiKey)).toBe(false);
      expect(encrypted.includes('sk-proj')).toBe(false);
    });

    it('should produce cryptographically random IVs', () => {
      const apiKey = 'sk-test-key';
      const ivs = new Set<string>();

      // Generate 100 encrypted values and collect IVs
      for (let i = 0; i < 100; i++) {
        const encrypted = service.encrypt(apiKey);
        const iv = encrypted.split(':')[0];
        ivs.add(iv);
      }

      // All IVs should be unique
      expect(ivs.size).toBe(100);
    });

    it('should fail gracefully on corrupted data', () => {
      const encrypted = 'corrupted:data:here';
      expect(() => service.decrypt(encrypted)).toThrow();
    });
  });
});

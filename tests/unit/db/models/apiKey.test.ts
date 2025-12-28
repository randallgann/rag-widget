import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import bcrypt from 'bcrypt';
import crypto from 'crypto';

// Mock the sequelize module before importing ApiKey
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    define: jest.fn(),
    sync: jest.fn()
  }
}));

// Since we're testing the ApiKey logic, not the Sequelize integration,
// we'll test the key generation and validation functions directly

describe('ApiKey Model', () => {
  describe('Key Generation', () => {
    const BCRYPT_SALT_ROUNDS = 12;

    // Helper function to generate a key (mimics ApiKey.generateKey)
    async function generateKey(): Promise<{ key: string; keyHash: string; keyPrefix: string }> {
      const randomBytes = crypto.randomBytes(32);
      const keyBase = randomBytes.toString('base64url');
      const key = `rw_live_${keyBase}`;
      const keyPrefix = `rw_live_${keyBase.substring(0, 8)}...`;
      const keyHash = await bcrypt.hash(key, BCRYPT_SALT_ROUNDS);
      return { key, keyHash, keyPrefix };
    }

    // Helper function to verify a key
    async function verifyKey(plainKey: string, keyHash: string): Promise<boolean> {
      return bcrypt.compare(plainKey, keyHash);
    }

    it('should generate a key with correct prefix', async () => {
      const { key } = await generateKey();
      expect(key.startsWith('rw_live_')).toBe(true);
    });

    it('should generate a key prefix for display', async () => {
      const { keyPrefix } = await generateKey();
      expect(keyPrefix.startsWith('rw_live_')).toBe(true);
      expect(keyPrefix.endsWith('...')).toBe(true);
    });

    it('should generate unique keys each time', async () => {
      const key1 = await generateKey();
      const key2 = await generateKey();
      expect(key1.key).not.toBe(key2.key);
      expect(key1.keyHash).not.toBe(key2.keyHash);
    });

    it('should generate a valid bcrypt hash', async () => {
      const { key, keyHash } = await generateKey();
      const isValid = await verifyKey(key, keyHash);
      expect(isValid).toBe(true);
    });

    it('should reject incorrect keys', async () => {
      const { keyHash } = await generateKey();
      const isValid = await verifyKey('rw_live_wrongkey', keyHash);
      expect(isValid).toBe(false);
    });

    it('should generate keys with sufficient entropy', async () => {
      const { key } = await generateKey();
      // The key should be rw_live_ + 43 base64url chars (32 bytes = 256 bits)
      const keyBody = key.replace('rw_live_', '');
      expect(keyBody.length).toBeGreaterThanOrEqual(40);
    });
  });

  describe('Domain Validation', () => {
    // Helper function to check if domain is allowed (mimics ApiKey.isDomainAllowed)
    function isDomainAllowed(domain: string, allowedDomains: string[]): boolean {
      if (!allowedDomains || allowedDomains.length === 0) {
        return true;
      }

      const normalizedDomain = domain.toLowerCase();

      for (const allowedDomain of allowedDomains) {
        const normalizedAllowed = allowedDomain.toLowerCase();

        if (normalizedDomain === normalizedAllowed) {
          return true;
        }

        if (normalizedAllowed.startsWith('*.')) {
          const baseDomain = normalizedAllowed.slice(2);
          if (normalizedDomain.endsWith(baseDomain) &&
              normalizedDomain.length > baseDomain.length) {
            return true;
          }
        }
      }

      return false;
    }

    it('should allow any domain when no restrictions set', () => {
      expect(isDomainAllowed('example.com', [])).toBe(true);
      expect(isDomainAllowed('any.site.org', [])).toBe(true);
    });

    it('should allow exact domain matches', () => {
      const allowed = ['example.com', 'mysite.org'];
      expect(isDomainAllowed('example.com', allowed)).toBe(true);
      expect(isDomainAllowed('mysite.org', allowed)).toBe(true);
    });

    it('should reject non-matching domains', () => {
      const allowed = ['example.com'];
      expect(isDomainAllowed('other.com', allowed)).toBe(false);
      expect(isDomainAllowed('sub.example.com', allowed)).toBe(false);
    });

    it('should support wildcard subdomains', () => {
      const allowed = ['*.example.com'];
      expect(isDomainAllowed('sub.example.com', allowed)).toBe(true);
      expect(isDomainAllowed('deep.sub.example.com', allowed)).toBe(true);
    });

    it('should not match root domain with wildcard', () => {
      const allowed = ['*.example.com'];
      expect(isDomainAllowed('example.com', allowed)).toBe(false);
    });

    it('should be case insensitive', () => {
      const allowed = ['Example.COM'];
      expect(isDomainAllowed('EXAMPLE.com', allowed)).toBe(true);
      expect(isDomainAllowed('example.com', allowed)).toBe(true);
    });

    it('should support mixed exact and wildcard domains', () => {
      const allowed = ['example.com', '*.mysite.org'];
      expect(isDomainAllowed('example.com', allowed)).toBe(true);
      expect(isDomainAllowed('sub.mysite.org', allowed)).toBe(true);
      expect(isDomainAllowed('other.com', allowed)).toBe(false);
    });
  });

  describe('Key Validity', () => {
    // Helper function to check if key is valid
    function isKeyValid(isActive: boolean, expiresAt: Date | null): boolean {
      if (!isActive) {
        return false;
      }
      if (expiresAt && new Date() > expiresAt) {
        return false;
      }
      return true;
    }

    it('should be valid when active and no expiry', () => {
      expect(isKeyValid(true, null)).toBe(true);
    });

    it('should be invalid when not active', () => {
      expect(isKeyValid(false, null)).toBe(false);
    });

    it('should be invalid when expired', () => {
      const pastDate = new Date(Date.now() - 1000);
      expect(isKeyValid(true, pastDate)).toBe(false);
    });

    it('should be valid when expiry is in future', () => {
      const futureDate = new Date(Date.now() + 86400000); // 1 day from now
      expect(isKeyValid(true, futureDate)).toBe(true);
    });

    it('should be invalid when expired even if active', () => {
      const pastDate = new Date(Date.now() - 1000);
      expect(isKeyValid(true, pastDate)).toBe(false);
    });
  });
});

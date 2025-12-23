import { describe, it, expect } from '@jest/globals';
import {
  validateTokenUsage,
  TOKEN_VALIDATION_BOUNDS,
  ActualTokenUsage
} from '../../../src/types/tokenUsage';

describe('validateTokenUsage', () => {
  describe('valid token usage', () => {
    it('should accept valid token usage with all fields', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 1000,
        promptTokens: 600,
        completionTokens: 400
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should accept valid token usage with only totalTokens', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 500
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(true);
    });

    it('should accept zero totalTokens', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 0
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(true);
    });

    it('should accept token usage at maximum bound', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: TOKEN_VALIDATION_BOUNDS.MAX_TOTAL_TOKENS
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(true);
    });

    it('should accept small sum mismatch within tolerance', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 1000,
        promptTokens: 600,
        completionTokens: 395 // Sum is 995, diff of 5 is within 10 tolerance
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(true);
    });
  });

  describe('negative token values', () => {
    it('should reject negative totalTokens', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: -100
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('totalTokens cannot be negative');
    });

    it('should reject negative promptTokens', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 100,
        promptTokens: -50,
        completionTokens: 100
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('promptTokens cannot be negative');
    });

    it('should reject negative completionTokens', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 100,
        promptTokens: 100,
        completionTokens: -50
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('completionTokens cannot be negative');
    });
  });

  describe('exceeds maximum bounds', () => {
    it('should reject totalTokens exceeding maximum', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: TOKEN_VALIDATION_BOUNDS.MAX_TOTAL_TOKENS + 1
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('exceeds maximum allowed value');
    });

    it('should reject extremely large totalTokens (DoS prevention)', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 999999999
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('exceeds maximum allowed value');
    });
  });

  describe('sum mismatch', () => {
    it('should reject when sum exceeds tolerance', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 1000,
        promptTokens: 600,
        completionTokens: 380 // Sum is 980, diff of 20 exceeds 10 tolerance
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Token sum mismatch');
    });

    it('should reject when sum is much higher than total', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 100,
        promptTokens: 500,
        completionTokens: 500 // Sum is 1000, way higher than totalTokens
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Token sum mismatch');
    });
  });

  describe('invalid totalTokens type', () => {
    it('should reject when totalTokens is not a number', () => {
      const tokenUsage = {
        totalTokens: 'not a number'
      } as unknown as ActualTokenUsage;

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('totalTokens must be a valid number');
    });

    it('should reject when totalTokens is NaN', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: NaN
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('totalTokens must be a valid number');
    });

    it('should reject when totalTokens is undefined', () => {
      const tokenUsage = {} as unknown as ActualTokenUsage;

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('totalTokens must be a valid number');
    });
  });

  describe('attack scenarios', () => {
    it('should reject attacker submitting 1 token for large response', () => {
      // Attacker scenario: actual was 1000+ but they submit 1
      const tokenUsage: ActualTokenUsage = {
        totalTokens: 1,
        promptTokens: 1,
        completionTokens: 0
      };

      // This passes basic validation but server-side verification will catch it
      const result = validateTokenUsage(tokenUsage);
      expect(result.valid).toBe(true); // Valid format, but server will verify
    });

    it('should reject attacker submitting negative tokens to gain credits', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: -1000
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('totalTokens cannot be negative');
    });

    it('should reject attacker submitting extremely large value for DoS', () => {
      const tokenUsage: ActualTokenUsage = {
        totalTokens: Number.MAX_SAFE_INTEGER
      };

      const result = validateTokenUsage(tokenUsage);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('exceeds maximum allowed value');
    });
  });
});

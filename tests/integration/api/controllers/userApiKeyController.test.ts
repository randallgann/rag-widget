import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Mock the auth middleware to bypass authentication for tests
jest.mock('../../../../src/api/middlewares/auth', () => ({
  validateAuth0Token: (_req: Request, _res: Response, next: NextFunction) => {
    next();
  },
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    // Mock authenticated user
    req.user = { userId: 'auth0|test-user-123', email: 'test@example.com' };
    next();
  }
}));

// Mock the user service
jest.mock('../../../../src/services/userService', () => ({
  userService: {
    getUserByAuth0Id: jest.fn().mockReturnValue(Promise.resolve({
      id: 'test-user-uuid-123',
      email: 'test@example.com',
      name: 'Test User'
    }))
  }
}));

// Mock the UserApiKey model
interface MockKeyData {
  id?: string;
  userId: string;
  provider: string;
  encryptedApiKey?: string;
  encryptedKey?: string;  // Alternative name used in some tests
  keyName?: string;
  isActive: boolean;
  validationStatus?: string;
  lastValidatedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
  [key: string]: unknown;  // Allow additional properties
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockKeys: any[] = [];
let mockKeyIdCounter = 1;

jest.mock('../../../../src/db/models/UserApiKey', () => {
  return {
    __esModule: true,
    default: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create: jest.fn().mockImplementation((data: any) => {
        const key = {
          id: `key-${mockKeyIdCounter++}`,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date()
        };
        mockKeys.push(key);
        return Promise.resolve(key);
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findOne: jest.fn().mockImplementation((options: any) => {
        const { where } = options;
        const key = mockKeys.find((k: MockKeyData) =>
          k.userId === where.userId &&
          (where.provider ? k.provider === where.provider : true) &&
          (where.isActive !== undefined ? k.isActive === where.isActive : true)
        );
        return Promise.resolve(key || null);
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findAll: jest.fn().mockImplementation((options: any) => {
        const { where } = options;
        const keys = mockKeys.filter((k: MockKeyData) =>
          k.userId === where.userId &&
          (where.isActive !== undefined ? k.isActive === where.isActive : true)
        );
        return Promise.resolve(keys);
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      count: jest.fn().mockImplementation((options: any) => {
        const { where } = options;
        const count = mockKeys.filter((k: MockKeyData) =>
          k.userId === where.userId &&
          k.provider === where.provider &&
          k.isActive === where.isActive &&
          k.validationStatus === where.validationStatus
        ).length;
        return Promise.resolve(count);
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update: jest.fn().mockImplementation((data: any, options: any) => {
        const { where } = options;
        const keyIndex = mockKeys.findIndex((k: MockKeyData) => k.id === where.id && k.userId === where.userId);
        if (keyIndex >= 0) {
          mockKeys[keyIndex] = { ...mockKeys[keyIndex], ...data };
          return Promise.resolve([1]);
        }
        return Promise.resolve([0]);
      })
    }
  };
});

// Mock the encryption service
jest.mock('../../../../src/services/encryption/apiKeyEncryptionService', () => ({
  ApiKeyEncryptionService: jest.fn().mockImplementation(() => ({
    encrypt: jest.fn().mockImplementation((key: unknown) => `encrypted:${key}`),
    decrypt: jest.fn().mockImplementation((encrypted: unknown) => String(encrypted).replace('encrypted:', '')),
    maskKey: jest.fn().mockImplementation((key: unknown) => {
      const keyStr = String(key);
      return keyStr.substring(0, 4) + '...' + keyStr.substring(keyStr.length - 4);
    })
  })),
  apiKeyEncryptionService: {
    encrypt: jest.fn().mockImplementation((key: unknown) => `encrypted:${key}`),
    decrypt: jest.fn().mockImplementation((encrypted: unknown) => String(encrypted).replace('encrypted:', '')),
    maskKey: jest.fn().mockImplementation((key: unknown) => {
      const keyStr = String(key);
      return keyStr.substring(0, 4) + '...' + keyStr.substring(keyStr.length - 4);
    })
  }
}));

// Import routes after mocks are set up
import userApiKeyRoutes from '../../../../src/api/routes/userApiKeyRoutes';

// Create test app
const app = express();
app.use(express.json());
app.use('/api/user-keys', userApiKeyRoutes);

// Error handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.statusCode || 500).json({
    success: false,
    error: err.message
  });
});

describe('User API Key Controller Integration Tests', () => {
  beforeEach(() => {
    // Clear mock keys before each test
    mockKeys.length = 0;
    mockKeyIdCounter = 1;
  });

  describe('POST /api/user-keys', () => {
    it('should create a new API key for OpenAI', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'openai',
          apiKey: 'sk-testkey1234567890abcdef',
          keyName: 'default'
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
      expect(response.body.data.provider).toBe('openai');
      expect(response.body.data.keyName).toBe('default');
    });

    it('should create a new API key for Google', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'google',
          apiKey: 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ1234567'
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.provider).toBe('google');
    });

    it('should create a new API key for Anthropic', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'anthropic',
          apiKey: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234567890abcdefghijklmnopqrstuvwxyz'
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.provider).toBe('anthropic');
    });

    it('should create a new API key for xAI', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'xai',
          apiKey: 'xai-abc1234567890abcdef12345'
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.provider).toBe('xai');
    });

    it('should return 400 when provider is missing', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          apiKey: 'sk-test-key-12345'
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('required');
    });

    it('should return 400 when API key is missing', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'openai'
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('required');
    });

    it('should return 400 for invalid provider', async () => {
      const response = await request(app)
        .post('/api/user-keys')
        .send({
          provider: 'invalid-provider',
          apiKey: 'sk-test-key-12345'
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('Invalid provider');
    });
  });

  describe('GET /api/user-keys', () => {
    beforeEach(async () => {
      // Add some test keys
      mockKeys.push({
        id: 'key-1',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
      mockKeys.push({
        id: 'key-2',
        userId: 'test-user-uuid-123',
        provider: 'anthropic',
        encryptedKey: 'encrypted:sk-ant-test-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
    });

    it('should list all API keys for authenticated user', async () => {
      const response = await request(app)
        .get('/api/user-keys');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBe(2);
    });
  });

  describe('GET /api/user-keys/:provider', () => {
    beforeEach(() => {
      mockKeys.push({
        id: 'key-1',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
    });

    it('should return hasKey: true for provider with key', async () => {
      const response = await request(app)
        .get('/api/user-keys/openai');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.hasKey).toBe(true);
    });

    it('should return hasKey: false for provider without key', async () => {
      const response = await request(app)
        .get('/api/user-keys/google');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.hasKey).toBe(false);
    });

    it('should return 400 for invalid provider', async () => {
      const response = await request(app)
        .get('/api/user-keys/invalid');

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('Invalid provider');
    });
  });

  describe('GET /api/user-keys/providers/status', () => {
    beforeEach(() => {
      mockKeys.push({
        id: 'key-1',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
    });

    it('should return status for all providers', async () => {
      const response = await request(app)
        .get('/api/user-keys/providers/status');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
      expect(response.body.data.openai).toBeDefined();
      expect(response.body.data.google).toBeDefined();
      expect(response.body.data.anthropic).toBeDefined();
      expect(response.body.data.xai).toBeDefined();
    });
  });

  describe('DELETE /api/user-keys/:keyId', () => {
    beforeEach(() => {
      mockKeys.push({
        id: 'key-to-delete',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
    });

    it('should delete an API key', async () => {
      const response = await request(app)
        .delete('/api/user-keys/key-to-delete');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.message).toContain('deleted');
    });

    it('should return 400 when key not found', async () => {
      const response = await request(app)
        .delete('/api/user-keys/non-existent-key');

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    });
  });

  describe('POST /api/user-keys/:keyId/validate', () => {
    beforeEach(() => {
      mockKeys.push({
        id: 'key-to-validate',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'pending',
        isActive: true,
        lastValidatedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        update: jest.fn().mockReturnValue(Promise.resolve(undefined))
      });
    });

    it('should revalidate an API key', async () => {
      const response = await request(app)
        .post('/api/user-keys/key-to-validate/validate');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
      expect(typeof response.body.data.isValid).toBe('boolean');
    });
  });

  describe('GET /api/user-keys/:provider/decrypted (Internal)', () => {
    beforeEach(() => {
      mockKeys.push({
        id: 'key-1',
        userId: 'test-user-uuid-123',
        provider: 'openai',
        encryptedKey: 'encrypted:sk-test-openai-key',
        keyName: 'default',
        validationStatus: 'valid',
        isActive: true,
        lastValidatedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
      });
    });

    it('should return 403 without internal service header', async () => {
      const response = await request(app)
        .get('/api/user-keys/openai/decrypted')
        .query({ userId: 'test-user-uuid-123' });

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('internal service');
    });

    it('should return decrypted key with valid internal service header', async () => {
      const response = await request(app)
        .get('/api/user-keys/openai/decrypted')
        .set('X-Internal-Service', 'chat-copilot')
        .query({ userId: 'test-user-uuid-123' });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.apiKey).toBeDefined();
    });

    it('should return 400 when userId is missing', async () => {
      const response = await request(app)
        .get('/api/user-keys/openai/decrypted')
        .set('X-Internal-Service', 'chat-copilot');

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('User ID is required');
    });
  });
});

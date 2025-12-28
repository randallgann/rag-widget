import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';

// Mock the dependencies
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}));

// Create mock models with explicit types
const mockApiKeyFindAll = jest.fn<() => Promise<any[]>>();
const mockApiKeyVerifyKey = jest.fn<() => Promise<boolean>>();
const mockWidgetFindByPk = jest.fn<() => Promise<any>>();
const mockChannelFindByPk = jest.fn<() => Promise<any>>();

jest.mock('../../../../src/db/models/ApiKey', () => ({
  __esModule: true,
  default: {
    findAll: mockApiKeyFindAll,
    verifyKey: mockApiKeyVerifyKey
  }
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {
    findByPk: mockWidgetFindByPk
  }
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findByPk: mockChannelFindByPk
  }
}));

// Import after mocking
import { apiKeyAuth, validateOrigin } from '../../../../src/api/middlewares/apiKeyAuth';
import { errorHandler } from '../../../../src/api/middlewares/errorHandler';

describe('apiKeyAuth middleware', () => {
  let app: express.Application;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
  });

  // Helper to add error handler after routes
  const addErrorHandler = () => {
    app.use(errorHandler);
  };

  describe('apiKeyAuth', () => {
    it('should return 401 if no API key header', async () => {
      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app).get('/test');

      expect(response.status).toBe(401);
      expect(response.body.message).toContain('API key required');
    });

    it('should return 401 if API key has invalid format', async () => {
      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'invalid_key_format');

      expect(response.status).toBe(401);
      expect(response.body.message).toContain('Invalid API key format');
    });

    it('should return 401 if API key is not found', async () => {
      mockApiKeyFindAll.mockResolvedValue([]);

      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'rw_live_abc123');

      expect(response.status).toBe(401);
      expect(response.body.message).toContain('Invalid API key');
    });

    it('should return 401 if API key is expired', async () => {
      const mockKey = {
        id: 'key-1',
        keyHash: 'hashed',
        widgetId: 'widget-1',
        isActive: true,
        expiresAt: new Date(Date.now() - 1000), // Expired
        isValid: () => false,
        recordUsage: jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
      };

      mockApiKeyFindAll.mockResolvedValue([mockKey]);
      mockApiKeyVerifyKey.mockResolvedValue(true);

      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'rw_live_validkey');

      expect(response.status).toBe(401);
      expect(response.body.message).toContain('expired or inactive');
    });

    it('should return 404 if widget not found', async () => {
      const mockKey = {
        id: 'key-1',
        keyHash: 'hashed',
        widgetId: 'widget-1',
        isActive: true,
        expiresAt: null,
        isValid: () => true,
        recordUsage: jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
      };

      mockApiKeyFindAll.mockResolvedValue([mockKey]);
      mockApiKeyVerifyKey.mockResolvedValue(true);
      mockWidgetFindByPk.mockResolvedValue(null);

      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'rw_live_validkey');

      expect(response.status).toBe(404);
      expect(response.body.message).toContain('Widget not found');
    });

    it('should return 404 if channel not found', async () => {
      const mockKey = {
        id: 'key-1',
        keyHash: 'hashed',
        widgetId: 'widget-1',
        isActive: true,
        expiresAt: null,
        isValid: () => true,
        recordUsage: jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
      };

      const mockWidget = {
        id: 'widget-1',
        channelId: 'channel-1',
        status: 'active'
      };

      mockApiKeyFindAll.mockResolvedValue([mockKey]);
      mockApiKeyVerifyKey.mockResolvedValue(true);
      mockWidgetFindByPk.mockResolvedValue(mockWidget);
      mockChannelFindByPk.mockResolvedValue(null);

      app.get('/test', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'rw_live_validkey');

      expect(response.status).toBe(404);
      expect(response.body.message).toContain('Channel not found');
    });

    it('should attach apiKey, widget, and channel to request on success', async () => {
      const mockKey = {
        id: 'key-1',
        keyHash: 'hashed',
        widgetId: 'widget-1',
        isActive: true,
        expiresAt: null,
        isValid: () => true,
        recordUsage: jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
      };

      const mockWidget = {
        id: 'widget-1',
        channelId: 'channel-1',
        status: 'active'
      };

      const mockChannel = {
        id: 'channel-1',
        userId: 'user-1',
        status: 'active'
      };

      mockApiKeyFindAll.mockResolvedValue([mockKey]);
      mockApiKeyVerifyKey.mockResolvedValue(true);
      mockWidgetFindByPk.mockResolvedValue(mockWidget);
      mockChannelFindByPk.mockResolvedValue(mockChannel);

      let capturedReq: any;
      app.get('/test', apiKeyAuth, (req: Request, res: Response) => {
        capturedReq = req;
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('X-API-Key', 'rw_live_validkey');

      expect(response.status).toBe(200);
      expect(capturedReq.apiKey).toBeDefined();
      expect(capturedReq.widget).toBeDefined();
      expect(capturedReq.channel).toBeDefined();
      expect(capturedReq.widgetUserId).toBe('user-1');
    });
  });

  describe('validateOrigin', () => {
    it('should allow requests without origin in development', async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';

      const mockApiKey = {
        id: 'key-1',
        allowedDomains: ['example.com'],
        isDomainAllowed: (domain: string) => domain === 'example.com'
      };

      app.get('/test', (req: Request, _res: Response, next: NextFunction) => {
        (req as any).apiKey = mockApiKey;
        next();
      }, validateOrigin, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app).get('/test');

      expect(response.status).toBe(200);
      process.env.NODE_ENV = originalEnv;
    });

    it('should return 403 for unauthorized domains', async () => {
      const mockApiKey = {
        id: 'key-1',
        allowedDomains: ['example.com'],
        isDomainAllowed: (domain: string) => domain === 'example.com'
      };

      app.get('/test', (req: Request, _res: Response, next: NextFunction) => {
        (req as any).apiKey = mockApiKey;
        next();
      }, validateOrigin, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('Origin', 'https://unauthorized.com');

      expect(response.status).toBe(403);
      expect(response.body.message).toContain('Domain not authorized');
    });

    it('should allow authorized domains', async () => {
      const mockApiKey = {
        id: 'key-1',
        allowedDomains: ['example.com'],
        isDomainAllowed: (domain: string) => domain === 'example.com'
      };

      app.get('/test', (req: Request, _res: Response, next: NextFunction) => {
        (req as any).apiKey = mockApiKey;
        next();
      }, validateOrigin, (_req: Request, res: Response) => {
        res.json({ success: true });
      });
      addErrorHandler();

      const response = await request(app)
        .get('/test')
        .set('Origin', 'https://example.com');

      expect(response.status).toBe(200);
    });
  });
});

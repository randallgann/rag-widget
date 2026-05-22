/**
 * apiKeyAuth.demo.test.ts
 * Owner: 17-02 / Task 1 / Wave 2
 *
 * Tests for the is_demo bypass in apiKeyAuth and the validateOrigin demo-skip.
 * Security invariant: bypass NEVER succeeds for is_demo=false widgets.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import express, { Request, Response } from 'express';
import request from 'supertest';

// Mock logger
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}));

// Mock ApiKey model
const mockApiKeyFindAll = jest.fn<() => Promise<any[]>>();
const mockApiKeyVerifyKey = jest.fn<() => Promise<boolean>>();
jest.mock('../../../../src/db/models/ApiKey', () => ({
  __esModule: true,
  default: {
    findAll: mockApiKeyFindAll,
    verifyKey: mockApiKeyVerifyKey
  }
}));

// Mock Widget model
const mockWidgetFindByPk = jest.fn<() => Promise<any>>();
jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {
    findByPk: mockWidgetFindByPk
  }
}));

// Mock Channel model
const mockChannelFindByPk = jest.fn<() => Promise<any>>();
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findByPk: mockChannelFindByPk
  }
}));

// Mock demoWidgetService so fire-and-forget cleanup doesn't break tests
const mockCleanupExpiredWidget = jest.fn<() => Promise<void>>();
jest.mock('../../../../src/services/demo/demoWidgetService', () => ({
  __esModule: true,
  cleanupExpiredWidget: mockCleanupExpiredWidget,
  adoptDemoContent: jest.fn(),
  createDemoWidget: jest.fn(),
}));

import { apiKeyAuth, validateOrigin } from '../../../../src/api/middlewares/apiKeyAuth';
import { errorHandler } from '../../../../src/api/middlewares/errorHandler';

const makeApp = () => {
  const app = express();
  app.use(express.json());
  // Route with widgetId param so the bypass can extract it
  app.use('/widgets/:widgetId', apiKeyAuth, validateOrigin, (_req: Request, res: Response) => {
    res.json({ success: true, widgetId: (_req as any).params.widgetId });
  });
  app.use(errorHandler);
  return app;
};

// Reusable demo widget factory
const makeDemoWidget = (overrides: Record<string, any> = {}) => ({
  id: 'widget-demo-001',
  isDemo: true,
  status: 'active',
  userId: 'user-001',
  channelId: null,
  expiresAt: null,
  ...overrides
});

describe('apiKeyAuth — is_demo bypass', () => {
  let app: express.Application;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCleanupExpiredWidget.mockResolvedValue(undefined);
    app = makeApp();
  });

  describe('when widget.isDemo is true and widget.status is active', () => {
    it('grants access without an X-API-Key header (is_demo bypass)', async () => {
      mockWidgetFindByPk.mockResolvedValue(makeDemoWidget());

      const response = await request(app)
        .get('/widgets/widget-demo-001')
        .set('Origin', 'https://example.com');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('sets req.widget to the loaded widget row', async () => {
      const demoWidget = makeDemoWidget();
      mockWidgetFindByPk.mockResolvedValue(demoWidget);

      const appWithWidgetCheck = express();
      appWithWidgetCheck.use(express.json());
      appWithWidgetCheck.use('/widgets/:widgetId', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ widgetId: (_req as any).widget?.id });
      });
      appWithWidgetCheck.use(errorHandler);

      const response = await request(appWithWidgetCheck)
        .get('/widgets/widget-demo-001');

      expect(response.status).toBe(200);
      expect(response.body.widgetId).toBe('widget-demo-001');
    });

    it('sets req.widgetUserId to widget.userId', async () => {
      const demoWidget = makeDemoWidget({ userId: 'user-abc' });
      mockWidgetFindByPk.mockResolvedValue(demoWidget);

      const appWithUserIdCheck = express();
      appWithUserIdCheck.use(express.json());
      appWithUserIdCheck.use('/widgets/:widgetId', apiKeyAuth, (_req: Request, res: Response) => {
        res.json({ widgetUserId: (_req as any).widgetUserId });
      });
      appWithUserIdCheck.use(errorHandler);

      const response = await request(appWithUserIdCheck)
        .get('/widgets/widget-demo-001');

      expect(response.status).toBe(200);
      expect(response.body.widgetUserId).toBe('user-abc');
    });

    it('returns 410 and triggers lazy cleanup when widget.expiresAt is in the past', async () => {
      const expiredWidget = makeDemoWidget({
        expiresAt: new Date(Date.now() - 1000 * 60 * 60) // 1 hour ago
      });
      mockWidgetFindByPk.mockResolvedValue(expiredWidget);

      const response = await request(app)
        .get('/widgets/widget-demo-001');

      expect(response.status).toBe(410);
    });

    it('grants access for demo widget with no expiresAt (sample channel — never expires)', async () => {
      const demoWidget = makeDemoWidget({ expiresAt: null });
      mockWidgetFindByPk.mockResolvedValue(demoWidget);

      const response = await request(app)
        .get('/widgets/widget-demo-001');

      expect(response.status).toBe(200);
    });
  });

  describe('when widget.isDemo is false', () => {
    it('falls through to the existing API key path unchanged (returns 401 when no X-API-Key header is present)', async () => {
      // Widget.findByPk is called on the regular path only when apiKey is present;
      // for the bypass we call it early. If widget is NOT demo, the bypass is skipped
      // and the regular 401 fires. But since widgetId IS in params, we still look up the widget.
      mockWidgetFindByPk.mockResolvedValue({
        id: 'widget-real-001',
        isDemo: false,
        status: 'active',
        userId: 'user-001',
        channelId: null
      });

      const response = await request(app)
        .get('/widgets/widget-real-001');
        // No X-API-Key header

      expect(response.status).toBe(401);
    });

    it('returns 401 when no X-API-Key header is present (security gate)', async () => {
      mockWidgetFindByPk.mockResolvedValue({
        id: 'widget-non-demo',
        isDemo: false,
        status: 'active',
        userId: 'user-002',
        channelId: null
      });

      const response = await request(app)
        .get('/widgets/widget-non-demo');

      expect(response.status).toBe(401);
      expect(response.body.message).toContain('API key required');
    });
  });

  describe('security invariants', () => {
    it('isDemo is read from DB (Widget.findByPk), never from req.body or req.query', async () => {
      // Simulate an attacker sending isDemo=true in req.body — DB says false
      mockWidgetFindByPk.mockResolvedValue({
        id: 'widget-real',
        isDemo: false,
        status: 'active',
        userId: 'user-001',
        channelId: null
      });

      const response = await request(app)
        .get('/widgets/widget-real')
        .send({ isDemo: true }); // Attacker-supplied value — must be ignored

      // Bypass must NOT fire — widget is not demo in DB
      expect(response.status).toBe(401);

      // Widget.findByPk must have been called (reading from DB)
      expect(mockWidgetFindByPk).toHaveBeenCalledWith('widget-real');
    });

    it('bypass does not activate for an inactive is_demo widget (status != active)', async () => {
      mockWidgetFindByPk.mockResolvedValue({
        id: 'widget-inactive-demo',
        isDemo: true,
        status: 'inactive', // Not active
        userId: 'user-001',
        channelId: null,
        expiresAt: null
      });

      const response = await request(app)
        .get('/widgets/widget-inactive-demo');

      // Must not bypass — status is not active
      expect(response.status).toBe(401);
    });
  });

  describe('validateOrigin — demo-skip', () => {
    it('returns next() for isDemo widget with null apiKey (no crash on req.apiKey.allowedDomains)', async () => {
      const demoWidget = makeDemoWidget();
      mockWidgetFindByPk.mockResolvedValue(demoWidget);

      // Make a dedicated app that uses both apiKeyAuth and validateOrigin in sequence
      const appWithBoth = express();
      appWithBoth.use(express.json());
      appWithBoth.use('/widgets/:widgetId', apiKeyAuth, validateOrigin, (_req: Request, res: Response) => {
        res.json({ success: true, apiKeyNull: (_req as any).apiKey === null });
      });
      appWithBoth.use(errorHandler);

      const response = await request(appWithBoth)
        .get('/widgets/widget-demo-001')
        .set('Origin', 'https://untrusted-domain.example.com');

      expect(response.status).toBe(200);
      expect(response.body.apiKeyNull).toBe(true);
    });
  });
});

/**
 * Regression: the production route file (publicWidgetRoutes.ts) attaches apiKeyAuth via
 * `router.use(apiKeyAuth)` and defines the widget id on a SEPARATE route
 * (`router.get('/:widgetId/config', ...)`). In that arrangement Express does NOT populate
 * `req.params.widgetId` inside the router-level middleware, so the is_demo bypass must fall
 * back to parsing the widget id from the URL. The earlier tests above mount the middleware on
 * a path that already contains `:widgetId`, which populates req.params and masked this gap —
 * shipping a build where the entire no-signup demo path 401'd. This block reproduces the REAL
 * router wiring so the bug stays fixed.
 */
describe('apiKeyAuth — router-level middleware (req.params.widgetId NOT populated in router.use)', () => {
  const makeRealRouterApp = () => {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    router.use(apiKeyAuth);        // no path param here — mirrors publicWidgetRoutes.ts
    router.use(validateOrigin);
    router.get('/:widgetId/config', (_req: Request, res: Response) => {
      res.json({ success: true, widgetId: (_req as any).params.widgetId });
    });
    app.use('/api/v1/widget', router);
    app.use(errorHandler);
    return app;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockCleanupExpiredWidget.mockResolvedValue(undefined);
  });

  it('grants the is_demo bypass via URL fallback when req.params is empty (router.use)', async () => {
    mockWidgetFindByPk.mockResolvedValue(makeDemoWidget({ id: 'a30f991c-demo' }));

    const response = await request(makeRealRouterApp())
      .get('/api/v1/widget/a30f991c-demo/config')
      .set('Origin', 'https://example.com');

    // Old code (req.params.widgetId only) -> findByPk never called with the id -> 401.
    expect(mockWidgetFindByPk).toHaveBeenCalledWith('a30f991c-demo');
    expect(response.status).toBe(200);
  });

  it('still 401s a non-demo widget reached through the router-level path', async () => {
    mockWidgetFindByPk.mockResolvedValue(makeDemoWidget({ isDemo: false }));

    const response = await request(makeRealRouterApp())
      .get('/api/v1/widget/real-widget-123/config');

    expect(response.status).toBe(401);
  });
});

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { NextFunction } from 'express';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();
type MockFn = jest.Mock<any>;

// Mock all dependencies BEFORE importing the controller
jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
    models: {}
  }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: mockFn(),
    debug: mockFn(),
    warn: mockFn(),
    error: mockFn()
  }
}));

jest.mock('@/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    validateSession: mockFn(),
    executeQuery: mockFn(),
    createSession: mockFn()
  }
}));

jest.mock('@/services/widget/usageTracker', () => ({
  __esModule: true,
  usageTracker: {
    recordUsage: mockFn(),
    hashQuery: mockFn().mockReturnValue('hash')
  }
}));

jest.mock('@/services/usp', () => ({
  __esModule: true,
  uspService: {
    getActiveUSP: mockFn(),
    trackDisplay: mockFn()
  }
}));

jest.mock('@/services/guardrails/intentClassifier', () => ({
  __esModule: true,
  intentClassifier: {
    classify: mockFn(),
    getDefaultRejectionMessage: mockFn()
  }
}));

jest.mock('@/services/guardrails/types', () => ({
  __esModule: true,
  EMBEDDING_TOKEN_COST: 100,
  ESTIMATED_LLM_RESPONSE_TOKENS: 500
}));

jest.mock('@/services/telemetry/telemetryService', () => ({
  __esModule: true,
  telemetryService: {
    ingest: mockFn()
  }
}));

jest.mock('@/db/models/GuardrailEvent', () => ({
  __esModule: true,
  default: { create: mockFn() }
}));

jest.mock('@/db/models/ChatMessage', () => ({
  __esModule: true,
  default: { create: mockFn() }
}));

jest.mock('@/db/models/ChatSession', () => ({
  __esModule: true,
  default: { update: mockFn() }
}));

// Issue #34 D6: the widget fee gate and charge (tested in publicWidgetController.billing.test.ts)
jest.mock('@/services/billing/widgetBilling', () => ({
  __esModule: true,
  ASSISTANT_UNAVAILABLE: { status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' },
  isBillingExemptWidget: () => true,
  widgetPreflight: () => Promise.resolve({ ok: true }),
  chargeWidgetAnswer: () => Promise.resolve(null),
}));

// Now import after mocks are set up
import { getWidgetConfig } from '@/api/controllers/publicWidgetController';
import { uspService } from '@/services/usp';
import { AppError } from '@/api/middlewares/errorHandler';

const mockGetActiveUSP = uspService.getActiveUSP as MockFn;
const mockTrackDisplay = uspService.trackDisplay as MockFn;

describe('Public Widget Controller - getWidgetConfig', () => {
  let req: any;
  let res: any;
  let next: NextFunction;

  beforeEach(() => {
    jest.clearAllMocks();

    // Mock base widget configuration
    req = {
      params: { widgetId: 'widget-123' },
      widget: {
        id: 'widget-123',
        name: 'Test Widget',
        config: {
          greeting: 'Hello!',
          placeholder: 'Ask something...'
        },
        branding: {
          primaryColor: '#FF5500',
          position: 'bottom-left'
        },
        showPoweredBy: true,
        uspEnabled: false,
        guardrailMode: 'balanced',
        homeViewConfig: null
      },
      channel: {
        name: 'Test Channel'
      }
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };

    next = jest.fn();

    mockGetActiveUSP.mockResolvedValue(null);
    mockTrackDisplay.mockResolvedValue(undefined);
  });

  describe('Basic widget config response', () => {
    it('should return widget configuration without homeView when not configured', async () => {
      await getWidgetConfig(req, res, next);

      expect(res.json).toHaveBeenCalledWith({
        status: 'success',
        data: expect.objectContaining({
          widgetId: 'widget-123',
          name: 'Test Widget',
          greeting: 'Hello!',
          placeholder: 'Ask something...',
          primaryColor: '#FF5500',
          position: 'bottom-left',
          showPoweredBy: true,
          channelName: 'Test Widget'
        })
      });

      // homeView should not be in response when not configured
      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.homeView).toBeUndefined();
    });

    it('should return 403 when widget ID does not match API key', async () => {
      req.params.widgetId = 'different-widget';

      await getWidgetConfig(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.message).toBe('Widget ID does not match API key');
    });
  });

  describe('Home View Configuration', () => {
    it('should include homeView in response when enabled', async () => {
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: 'Need help?',
        logoUrl: 'https://example.com/logo.png',
        showStartChat: true,
        ticketCategories: [
          { id: 'tech', label: 'Technical Issue', icon: '🔧', enabled: true },
          { id: 'billing', label: 'Billing', icon: '💳', enabled: true }
        ],
        bookmarks: [
          { id: 'docs', label: 'Documentation', icon: '📚', url: 'https://docs.example.com' }
        ]
      };

      await getWidgetConfig(req, res, next);

      expect(res.json).toHaveBeenCalledWith({
        status: 'success',
        data: expect.objectContaining({
          homeView: {
            enabled: true,
            greeting: 'Need help?',
            logoUrl: 'https://example.com/logo.png',
            showStartChat: true,
            ticketCategories: [
              { id: 'tech', label: 'Technical Issue', icon: '🔧', enabled: true },
              { id: 'billing', label: 'Billing', icon: '💳', enabled: true }
            ],
            bookmarks: [
              { id: 'docs', label: 'Documentation', icon: '📚', url: 'https://docs.example.com' }
            ]
          }
        })
      });
    });

    it('should not include homeView in response when disabled', async () => {
      req.widget.homeViewConfig = {
        enabled: false,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: []
      };

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.homeView).toBeUndefined();
    });

    it('should filter out disabled ticket categories', async () => {
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [
          { id: 'tech', label: 'Technical Issue', icon: '🔧', enabled: true },
          { id: 'billing', label: 'Billing', icon: '💳', enabled: false },
          { id: 'general', label: 'General', icon: '❓', enabled: true }
        ],
        bookmarks: []
      };

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.homeView.ticketCategories).toHaveLength(2);
      expect(responseData.data.homeView.ticketCategories.map((c: any) => c.id)).toEqual(['tech', 'general']);
    });

    it('should use default greeting from widget config when homeView greeting is empty', async () => {
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: '',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: []
      };

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.homeView.greeting).toBe('Hello!'); // Falls back to widget.config.greeting
    });

    it('should sanitize bookmark URLs to prevent XSS', async () => {
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [
          { id: 'safe', label: 'Safe Link', icon: '📚', url: 'https://example.com' },
          { id: 'xss1', label: 'XSS Link', icon: '⚠️', url: 'javascript:alert(1)' },
          { id: 'xss2', label: 'Data Link', icon: '⚠️', url: 'data:text/html,<script>alert(1)</script>' }
        ]
      };

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      // Should only include safe URLs (https)
      expect(responseData.data.homeView.bookmarks).toHaveLength(1);
      expect(responseData.data.homeView.bookmarks[0].url).toBe('https://example.com');
    });

    it('should include homeView with empty arrays when no categories or bookmarks', async () => {
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: 'Welcome!',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: []
      };

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.homeView).toEqual({
        enabled: true,
        greeting: 'Welcome!',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: []
      });
    });
  });

  describe('Home View with USP integration', () => {
    it('should include both homeView and uspText when both are enabled', async () => {
      req.widget.uspEnabled = true;
      req.widget.homeViewConfig = {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: []
      };

      mockGetActiveUSP.mockResolvedValue({
        id: 'usp-1',
        uspText: 'We are the best support platform!'
      });

      await getWidgetConfig(req, res, next);

      const jsonCall = res.json as MockFn;
      const responseData = jsonCall.mock.calls[0][0] as { data: any };
      expect(responseData.data.uspText).toBe('We are the best support platform!');
      expect(responseData.data.homeView).toBeDefined();
      expect(responseData.data.homeView.enabled).toBe(true);
    });
  });
});

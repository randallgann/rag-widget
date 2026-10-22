/**
 * publicWidgetController.demo.test.ts
 * Owner: 17-02 / Task 2 / Wave 2
 *
 * Tests for the SERVER-SIDE anonymous message-cap (DEMO-02) in sendWidgetMessage.
 * The cap is enforced via ChatMessage.count, NOT by a client-supplied count.
 *
 * ANONYMOUS_MESSAGE_CAP (default 5) is read from env. Tests set it to a small
 * value to keep setup minimal.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// ---- mock all heavyweight deps before any import ----
jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: jest.fn().mockReturnValue({}),
    sync: jest.fn(),
    authenticate: jest.fn(),
    models: {}
  }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}));

const mockValidateSession = jest.fn<() => Promise<boolean>>();
const mockExecuteQuery = jest.fn<() => Promise<any>>();
const mockCreateSession = jest.fn<() => Promise<any>>();
jest.mock('@/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    validateSession: mockValidateSession,
    executeQuery: mockExecuteQuery,
    createSession: mockCreateSession
  }
}));

const mockRecordUsage = jest.fn<() => Promise<void>>();
const mockHashQuery = jest.fn<() => string>();
jest.mock('@/services/widget/usageTracker', () => ({
  __esModule: true,
  usageTracker: {
    recordUsage: mockRecordUsage,
    hashQuery: mockHashQuery
  }
}));

jest.mock('@/services/usp', () => ({
  __esModule: true,
  uspService: {
    getActiveUSP: jest.fn(),
    trackDisplay: jest.fn()
  }
}));

jest.mock('@/services/guardrails/intentClassifier', () => ({
  __esModule: true,
  intentClassifier: {
    classify: jest.fn<() => Promise<any>>(),
    getDefaultRejectionMessage: jest.fn()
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
    ingest: jest.fn<() => Promise<void>>().mockResolvedValue(undefined as unknown as void)
  }
}));

jest.mock('@/db/models/GuardrailEvent', () => ({
  __esModule: true,
  default: { create: jest.fn() }
}));

const mockChatMessageCreate = jest.fn<() => Promise<any>>();
const mockChatMessageCount = jest.fn<() => Promise<number>>();
jest.mock('@/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    create: mockChatMessageCreate,
    count: mockChatMessageCount
  }
}));

const mockChatSessionUpdate = jest.fn<() => Promise<any>>();
jest.mock('@/db/models/ChatSession', () => ({
  __esModule: true,
  default: { update: mockChatSessionUpdate }
}));

// Import after mocks
// Issue #34 D6: the widget fee gate and charge (tested in publicWidgetController.billing.test.ts)
jest.mock('@/services/billing/widgetBilling', () => ({
  __esModule: true,
  ASSISTANT_UNAVAILABLE: { status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' },
  isBillingExemptWidget: () => true,
  widgetPreflight: () => Promise.resolve({ ok: true }),
  chargeWidgetAnswer: () => Promise.resolve(null),
}));

import { sendWidgetMessage, createWidgetSession } from '@/api/controllers/publicWidgetController';

// ---- helpers ----

const makeDemoWidget = (overrides: Record<string, any> = {}) => ({
  id: 'widget-demo-001',
  isDemo: true,
  status: 'active',
  userId: 'user-owner-001',
  channelId: null,
  expiresAt: null,
  guardrailMode: 'disabled',
  config: { greeting: 'Hello!' },
  ...overrides
});

const makeRealWidget = (overrides: Record<string, any> = {}) => ({
  id: 'widget-real-001',
  isDemo: false,
  status: 'active',
  userId: 'user-owner-002',
  channelId: null,
  expiresAt: null,
  guardrailMode: 'disabled',
  config: { greeting: 'Hello!' },
  ...overrides
});

const makeMockApiKey = () => ({
  id: 'apikey-001',
  widgetId: 'widget-real-001'
});

const makeReq = (overrides: Record<string, any> = {}) => ({
  params: { widgetId: 'widget-demo-001', sessionId: 'session-001' },
  body: { message: 'Hello demo' },
  headers: { accept: 'application/json' },
  widget: makeDemoWidget(),
  apiKey: null,    // demo path: no API key
  widgetUserId: 'user-owner-001',
  ...overrides
});

const makeRes = () => {
  const headers: Record<string, string | number> = {};
  return {
    setHeader: jest.fn((k: string, v: string | number) => { headers[k] = v; }),
    getHeader: jest.fn((k: string) => headers[k]),
    json: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    _headers: headers
  };
};

const makeNext = () => jest.fn();

const DEFAULT_ANSWER = 'The answer is 42.';
const DEFAULT_QUERY_RESULT = {
  answer: DEFAULT_ANSWER,
  sources: [],
  usage: { promptTokens: 50, completionTokens: 30 }
};

// ---- tests ----

describe('publicWidgetController — server-side anonymous message cap (DEMO-02)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Default happy-path mocks
    mockValidateSession.mockResolvedValue(true);
    mockExecuteQuery.mockResolvedValue(DEFAULT_QUERY_RESULT);
    mockChatMessageCreate.mockResolvedValue({});
    mockChatSessionUpdate.mockResolvedValue([1]);
    mockRecordUsage.mockResolvedValue(undefined);
    mockHashQuery.mockReturnValue('hash-abc');
    // Default message count (0 messages so far)
    mockChatMessageCount.mockResolvedValue(0);

    // Cap = 5 (default)
    delete process.env.ANONYMOUS_MESSAGE_CAP;
  });

  describe('sendWidgetMessage — demo session message cap', () => {
    it('X-Demo-Messages-Remaining header is decremented on each demo session message', async () => {
      // 2 messages already in session
      mockChatMessageCount.mockResolvedValue(2);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // cap=5, count=2 after this call → remaining = 5 - 2 = 3
      expect(res.setHeader).toHaveBeenCalledWith('X-Demo-Messages-Remaining', 3);
      expect(res.json).toHaveBeenCalled();
      const jsonArg = (res.json as jest.Mock).mock.calls[0][0] as any;
      expect(jsonArg.data.answer).toBe(DEFAULT_ANSWER);
    });

    it('CR-02: cap is ENFORCED — blocks with 429 when used user-messages >= cap', async () => {
      // Count equals cap (5 user messages already used): must block
      mockChatMessageCount.mockResolvedValue(5);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // LLM must NOT have been called
      expect(mockExecuteQuery).not.toHaveBeenCalled();
      // next() must have been called with an error (429)
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
      // No response body sent
      expect(res.json).not.toHaveBeenCalled();
    });

    it('cap is enforced by ChatMessage.count in sendWidgetMessage, not by a client-supplied count', async () => {
      // Simulate: client tries to pass its own count in body — must be ignored
      const req = makeReq({
        body: { message: 'Hello demo', messageCount: 0 } // attacker-supplied
      });
      mockChatMessageCount.mockResolvedValue(4); // real DB count

      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // ChatMessage.count must have been called (server-side enforcement)
      expect(mockChatMessageCount).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ chatSessionId: 'session-001' }) })
      );

      // The header reflects the DB count, not the client-supplied value
      // cap=5, dbCount=4 → remaining = 1
      expect(res.setHeader).toHaveBeenCalledWith('X-Demo-Messages-Remaining', 1);
    });

    it('non-demo widget requests receive no X-Demo-Messages-Remaining cap header', async () => {
      const req = makeReq({
        params: { widgetId: 'widget-real-001', sessionId: 'session-002' },
        widget: makeRealWidget(),
        apiKey: makeMockApiKey() // real widget has an API key
      });

      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      expect(res.setHeader).not.toHaveBeenCalledWith(
        'X-Demo-Messages-Remaining',
        expect.anything()
      );
      expect(res.json).toHaveBeenCalled();
    });
  });

  describe('sendWidgetMessage — cap boundary conditions', () => {
    it('first message on a demo session sets X-Demo-Messages-Remaining to (cap - 1)', async () => {
      // 1 message after this (counting after persist = 1)
      mockChatMessageCount.mockResolvedValue(1);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // cap=5, count=1 → remaining = 4
      expect(res.setHeader).toHaveBeenCalledWith('X-Demo-Messages-Remaining', 4);
    });

    it('CR-02: message at cap boundary (count = cap) is blocked with 429', async () => {
      // At boundary: 5 user messages used, cap = 5 → 5 >= 5 → blocked
      mockChatMessageCount.mockResolvedValue(5);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // LLM must NOT have been called
      expect(mockExecuteQuery).not.toHaveBeenCalled();
      // next() called with 429 error
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
      expect(res.json).not.toHaveBeenCalled();
    });

    it('CR-02: message beyond cap (count > cap) is blocked with 429', async () => {
      // Count exceeds cap (edge case: e.g. concurrent requests)
      mockChatMessageCount.mockResolvedValue(7);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // LLM must NOT have been called
      expect(mockExecuteQuery).not.toHaveBeenCalled();
      // next() called with 429 error
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
      expect(res.json).not.toHaveBeenCalled();
    });

    it('CR-02: message just under cap (count = cap - 1) proceeds normally', async () => {
      // 4 user messages used, cap = 5 → 4 < 5 → allowed
      mockChatMessageCount.mockResolvedValue(4);

      const req = makeReq();
      const res = makeRes();
      const next = makeNext();

      await sendWidgetMessage(req as any, res as any, next as any);

      // LLM IS called
      expect(mockExecuteQuery).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalled();
      expect(next).not.toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
    });
  });
});

// ============================================================================
// CR-01: createWidgetSession — demo session support
// ============================================================================

describe('publicWidgetController — createWidgetSession demo path (CR-01)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateSession.mockResolvedValue({
      id: 'session-new-001',
      chatId: 'chat-001',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    });
  });

  it('CR-01: demo widget creates session without an API key (apiKey is null on demo path)', async () => {
    const req: any = {
      params: { widgetId: 'widget-demo-001' },
      body: {},
      headers: { referer: 'https://example.com' },
      widget: {
        id: 'widget-demo-001',
        isDemo: true,
        status: 'active',
        userId: 'user-owner-001',
        channelId: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        guardrailMode: 'disabled',
        config: { greeting: 'Hello!' },
      },
      apiKey: null,  // demo path: no API key
      widgetUserId: 'user-owner-001',
      channel: undefined,
    };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    await createWidgetSession(req, res, next);

    // Must NOT throw / call next with error
    expect(next).not.toHaveBeenCalled();
    // Session service must have been called with sentinel apiKeyId
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ apiKeyId: 'demo', sessionOrigin: 'embed' })
    );
    // Response must be 201 with session data
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'success' })
    );
  });

  it('CR-01: real (non-demo) widget creates session using the actual API key id', async () => {
    const req: any = {
      params: { widgetId: 'widget-real-001' },
      body: {},
      headers: {},
      widget: {
        id: 'widget-real-001',
        isDemo: false,
        status: 'active',
        userId: 'user-real-002',
        channelId: null,
        guardrailMode: 'disabled',
        config: {}
      },
      apiKey: { id: 'apikey-real-001' },
      widgetUserId: 'user-real-002',
      channel: undefined,
    };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    await createWidgetSession(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ apiKeyId: 'apikey-real-001', sessionOrigin: 'embed' })
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });
});

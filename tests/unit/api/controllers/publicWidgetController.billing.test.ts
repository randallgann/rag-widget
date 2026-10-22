/**
 * publicWidgetController.billing.test.ts (Issue #34 D6 / P3-R7)
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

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
const mockExecuteQuery = jest.fn<AsyncFn>();
const mockCreateSession = jest.fn<AsyncFn>();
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
    classify: jest.fn<AsyncFn>(),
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
  // The controller chains .catch() on it, as on the real model's promise.
  default: { create: jest.fn(() => Promise.resolve({})) }
}));

const mockChatMessageCreate = jest.fn<AsyncFn>();
const mockChatMessageCount = jest.fn<() => Promise<number>>();
jest.mock('@/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    create: mockChatMessageCreate,
    count: mockChatMessageCount
  }
}));

const mockChatSessionUpdate = jest.fn<AsyncFn>();
jest.mock('@/db/models/ChatSession', () => ({
  __esModule: true,
  default: { update: mockChatSessionUpdate }
}));

// The fee gate and the charge are spied on; their rules are tested in widgetBilling.test.ts.
const mockPreflight = jest.fn<AsyncFn>();
const mockCharge = jest.fn<AsyncFn>();
const order: string[] = [];
jest.mock('@/services/billing/widgetBilling', () => ({
  __esModule: true,
  ASSISTANT_UNAVAILABLE: { status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' },
  isBillingExemptWidget: (w: { isDemo?: boolean }) => Boolean(w.isDemo),
  widgetPreflight: (...a: unknown[]) => mockPreflight(...a),
  chargeWidgetAnswer: (...a: unknown[]) => { order.push('charge'); return mockCharge(...a); },
}));

import { sendWidgetMessage, queryWidget } from '@/api/controllers/publicWidgetController';
import { intentClassifier } from '@/services/guardrails/intentClassifier';

/**
 * Issue #34 D6 / P3-R7 in the public widget: the owner pays $0.02 per delivered answer. The
 * pre-flight runs before the guardrail and any model work; when it fails the visitor gets one
 * 402 line (no billing words) and nothing runs. A guardrail rejection is free, demo widgets are
 * exempt, the SSE fee comes after 'done', the JSON fee before the response, keyed on the
 * assistant message id.
 */

const OWNER = 'owner-1';
const widget = (overrides: Record<string, unknown> = {}) => ({
  id: 'w1', isDemo: false, userId: OWNER, guardrailMode: 'disabled', guardrailConfig: null, ...overrides,
});

function makeReq(overrides: Record<string, unknown> = {}, sse = false) {
  return {
    params: { widgetId: 'w1', sessionId: 's1' },
    body: { message: 'hello', question: 'hello', sessionId: 's1' },
    headers: sse ? { accept: 'text/event-stream', origin: 'https://site.example' } : { origin: 'https://site.example' },
    widget: widget(),
    widgetUserId: OWNER,
    apiKey: { id: 'k1' },
    ...overrides,
  } as never;
}

function makeRes() {
  const res: Record<string, jest.Mock> = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => { order.push('json'); return res; });
  res.setHeader = jest.fn();
  res.write = jest.fn((chunk: unknown) => { order.push(String(chunk).includes('"done"') ? 'done' : 'chunk'); return true; });
  res.end = jest.fn(() => { order.push('end'); });
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  mockValidateSession.mockResolvedValue(true);
  mockExecuteQuery.mockResolvedValue({ answer: 'an answer', sources: [], usage: { promptTokens: 1, completionTokens: 2 } });
  mockChatMessageCreate.mockImplementation((...a: unknown[]) => Promise.resolve({ id: (a[0] as { authorRole: string }).authorRole === 'assistant' ? 'msg-assistant-1' : 'msg-user-1' }) as never);
  mockChatSessionUpdate.mockResolvedValue([1] as never);
  mockRecordUsage.mockResolvedValue(undefined as never);
  mockPreflight.mockResolvedValue({ ok: true });
  mockCharge.mockResolvedValue({ outcome: 'charged' });
});

describe('sendWidgetMessage', () => {
  it('an owner who cannot pay: 402 with one polite line, before the guardrail or the model', async () => {
    mockPreflight.mockResolvedValue({ ok: false, reason: 'balance_empty' });
    const res = makeRes();
    const next = jest.fn();

    await sendWidgetMessage(makeReq({ widget: widget({ guardrailMode: 'balanced' }) }), res as never, next as never);

    expect(res.status).toHaveBeenCalledWith(402);
    const body = (res.json.mock.calls[0] as unknown[])[0] as { code: string; message: string };
    expect(body).toEqual({ status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' });
    expect(JSON.stringify(body)).not.toMatch(/balance|cap|credit|\$|billing/i);
    expect(intentClassifier.classify).not.toHaveBeenCalled();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it('a daily-cap pause is the same line', async () => {
    mockPreflight.mockResolvedValue({ ok: false, reason: 'daily_cap' });
    const res = makeRes();
    await sendWidgetMessage(makeReq(), res as never, jest.fn() as never);
    expect(res.status).toHaveBeenCalledWith(402);
    expect((res.json.mock.calls[0] as unknown[])[0]).toMatchObject({ code: 'assistant_unavailable' });
  });

  it('JSON: the owner pays once, before the answer is sent, keyed on the assistant message', async () => {
    const res = makeRes();
    await sendWidgetMessage(makeReq(), res as never, jest.fn() as never);

    expect(mockPreflight).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), OWNER);
    expect(mockCharge).toHaveBeenCalledTimes(1);
    expect(mockCharge).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), OWNER, 'widget-message:msg-assistant-1');
    expect(order).toEqual(['charge', 'json']);
  });

  it("SSE: the fee comes after 'done' is sent", async () => {
    mockExecuteQuery.mockImplementation((...a: unknown[]) => {
      (a[0] as { onChunk: (c: string) => void }).onChunk('an ');
      return Promise.resolve({ answer: 'an answer', sources: [], usage: {} });
    });
    const res = makeRes();
    await sendWidgetMessage(makeReq({}, true), res as never, jest.fn() as never);

    expect(order).toEqual(['chunk', 'done', 'end', 'charge']);
    expect(mockCharge).toHaveBeenCalledWith(expect.anything(), OWNER, 'widget-message:msg-assistant-1');
  });

  it('a guardrail rejection is free', async () => {
    (intentClassifier.classify as jest.Mock<AsyncFn>).mockResolvedValue({ isOnTopic: false, rejectionReason: 'off_topic', confidence: 0.9, topDocuments: [], processingTimeMs: 1 });
    (intentClassifier.getDefaultRejectionMessage as jest.Mock<() => string>).mockReturnValue('I can only help with this channel.');
    const res = makeRes();
    await sendWidgetMessage(makeReq({ widget: widget({ guardrailMode: 'balanced' }) }), res as never, jest.fn() as never);

    expect(mockPreflight).toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it('a demo widget is exempt: no pre-flight, no fee', async () => {
    mockChatMessageCount.mockResolvedValue(0);
    const res = makeRes();
    await sendWidgetMessage(makeReq({ widget: widget({ isDemo: true }), apiKey: undefined }), res as never, jest.fn() as never);

    expect(mockPreflight).not.toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
  });
});

describe('queryWidget', () => {
  it('pays once per answer (a fresh key), and refuses with the same line when the owner cannot pay', async () => {
    const res = makeRes();
    await queryWidget(makeReq(), res as never, jest.fn() as never);
    expect(mockCharge).toHaveBeenCalledWith(expect.anything(), OWNER, expect.stringMatching(/^widget-query:[0-9a-f-]{36}$/));
    expect(order).toEqual(['charge', 'json']);

    mockPreflight.mockResolvedValue({ ok: false, reason: 'balance_empty' });
    const refused = makeRes();
    await queryWidget(makeReq(), refused as never, jest.fn() as never);
    expect(refused.status).toHaveBeenCalledWith(402);
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
  });
});

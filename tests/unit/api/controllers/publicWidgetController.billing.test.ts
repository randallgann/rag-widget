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

// The reservation (R19), its keep and its release are spied on; their rules are tested in widgetBilling.test.ts.
const mockPreflight = jest.fn<AsyncFn>();
const mockCharge = jest.fn<AsyncFn>();
const mockRelease = jest.fn<AsyncFn>();
const order: string[] = [];
jest.mock('@/services/billing/widgetBilling', () => ({
  __esModule: true,
  ASSISTANT_UNAVAILABLE: { status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' },
  isBillingExemptWidget: (w: { isDemo?: boolean }) => Boolean(w.isDemo),
  widgetPreflight: (...a: unknown[]) => mockPreflight(...a),
  chargeWidgetAnswer: (...a: unknown[]) => { order.push('keep'); return mockCharge(...a); },
  releaseWidgetAnswer: (...a: unknown[]) => { order.push('release'); return mockRelease(...a); },
}));

import { sendWidgetMessage, queryWidget } from '@/api/controllers/publicWidgetController';
import { intentClassifier } from '@/services/guardrails/intentClassifier';

/**
 * Issue #34 D6 / P3-R7 / R19 in the public widget: the owner pays $0.02 per delivered answer. The
 * fee is RESERVED before the guardrail and any model work; when that is refused the visitor gets
 * one 402 line (no billing words) and nothing runs. A delivered answer (the JSON response, or the
 * SSE 'done') keeps the reservation; a guardrail rejection, an error or an SSE abort before 'done'
 * releases it, once. Demo widgets take no reservation.
 */

const OWNER = 'owner-1';
const widget = (overrides: Record<string, unknown> = {}) => ({
  id: 'w1', isDemo: false, userId: OWNER, guardrailMode: 'disabled', guardrailConfig: null, ...overrides,
});

const KEY = 'widget-answer:req-1';
// The response's 'close' (R19): a connection that ends before delivery releases the fee.
let closeHandlers: Array<() => void> = [];
const visitorLeaves = () => closeHandlers.forEach(h => h());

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
  res.on = jest.fn((event: unknown, handler: unknown) => { if (event === 'close') closeHandlers.push(handler as () => void); return res; });
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  closeHandlers = [];
  mockRelease.mockResolvedValue(true);
  mockValidateSession.mockResolvedValue(true);
  mockExecuteQuery.mockResolvedValue({ answer: 'an answer', sources: [], usage: { promptTokens: 1, completionTokens: 2 } });
  mockChatMessageCreate.mockImplementation((...a: unknown[]) => Promise.resolve({ id: (a[0] as { authorRole: string }).authorRole === 'assistant' ? 'msg-assistant-1' : 'msg-user-1' }) as never);
  mockChatSessionUpdate.mockResolvedValue([1] as never);
  mockRecordUsage.mockResolvedValue(undefined as never);
  mockPreflight.mockResolvedValue({ ok: true, key: KEY });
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
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('a daily-cap pause is the same line', async () => {
    mockPreflight.mockResolvedValue({ ok: false, reason: 'daily_cap' });
    const res = makeRes();
    await sendWidgetMessage(makeReq(), res as never, jest.fn() as never);
    expect(res.status).toHaveBeenCalledWith(402);
    expect((res.json.mock.calls[0] as unknown[])[0]).toMatchObject({ code: 'assistant_unavailable' });
  });

  it('JSON: the reservation made before the answer is kept once the answer is sent; nothing released', async () => {
    const res = makeRes();
    await sendWidgetMessage(makeReq(), res as never, jest.fn() as never);

    expect(mockPreflight).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), OWNER);
    expect(mockCharge).toHaveBeenCalledTimes(1);
    expect(mockCharge).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), OWNER, KEY);
    expect(mockRelease).not.toHaveBeenCalled();
    expect(order).toEqual(['keep', 'json']);
  });

  it("SSE: the reservation is kept at 'done' (the delivery point), and a later close releases nothing", async () => {
    mockExecuteQuery.mockImplementation((...a: unknown[]) => {
      (a[0] as { onChunk: (c: string) => void }).onChunk('an ');
      return Promise.resolve({ answer: 'an answer', sources: [], usage: {} });
    });
    const res = makeRes();
    await sendWidgetMessage(makeReq({}, true), res as never, jest.fn() as never);
    visitorLeaves();

    expect(order).toEqual(['chunk', 'keep', 'done', 'end']);
    expect(mockCharge).toHaveBeenCalledWith(expect.anything(), OWNER, KEY);
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it("SSE: a visitor who leaves before 'done' gets the fee released, once", async () => {
    mockExecuteQuery.mockImplementation((...a: unknown[]) => {
      (a[0] as { onChunk: (c: string) => void }).onChunk('an ');
      visitorLeaves();
      visitorLeaves();
      return Promise.reject(new Error('aborted'));
    });
    const res = makeRes();
    await sendWidgetMessage(makeReq({}, true), res as never, jest.fn() as never);

    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith(expect.anything(), OWNER, KEY, expect.stringContaining('disconnected'));
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it("a failure after 'done' (usage logging) never releases a delivered answer's fee", async () => {
    mockRecordUsage.mockRejectedValueOnce(new Error('usage log unavailable'));
    await sendWidgetMessage(makeReq({}, true), makeRes() as never, jest.fn() as never);
    visitorLeaves();
    expect(order).toContain('done');
    expect(mockCharge).toHaveBeenCalledTimes(1);
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('a connection already closed when the fee is reserved releases it at once', async () => {
    const res = makeRes();
    (res as unknown as { destroyed: boolean }).destroyed = true;
    mockExecuteQuery.mockRejectedValue(new Error('write after end'));
    await sendWidgetMessage(makeReq({}, true), res as never, jest.fn() as never);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith(expect.anything(), OWNER, KEY, expect.stringContaining('disconnected'));
  });

  it('JSON: a close after the answer was sent releases nothing', async () => {
    await sendWidgetMessage(makeReq(), makeRes() as never, jest.fn() as never);
    visitorLeaves();
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('an error before the answer is delivered releases the fee once', async () => {
    mockExecuteQuery.mockRejectedValue(new Error('model down'));
    const res = makeRes();
    await sendWidgetMessage(makeReq(), res as never, jest.fn() as never);

    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith(expect.anything(), OWNER, KEY, 'error');
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it('a guardrail rejection is free: its reservation is released', async () => {
    (intentClassifier.classify as jest.Mock<AsyncFn>).mockResolvedValue({ isOnTopic: false, rejectionReason: 'off_topic', confidence: 0.9, topDocuments: [], processingTimeMs: 1 });
    (intentClassifier.getDefaultRejectionMessage as jest.Mock<() => string>).mockReturnValue('I can only help with this channel.');
    const res = makeRes();
    await sendWidgetMessage(makeReq({ widget: widget({ guardrailMode: 'balanced' }) }), res as never, jest.fn() as never);

    expect(mockPreflight).toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith(expect.anything(), OWNER, KEY, 'guardrail rejection');
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it('a demo widget is exempt: no reservation, no fee', async () => {
    mockChatMessageCount.mockResolvedValue(0);
    const res = makeRes();
    await sendWidgetMessage(makeReq({ widget: widget({ isDemo: true }), apiKey: undefined }), res as never, jest.fn() as never);

    expect(mockPreflight).not.toHaveBeenCalled();
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockRelease).not.toHaveBeenCalled();
  });
});

describe('queryWidget', () => {
  it('keeps the reservation for a delivered answer, and refuses with the same line when the owner cannot pay', async () => {
    const res = makeRes();
    await queryWidget(makeReq(), res as never, jest.fn() as never);
    expect(mockCharge).toHaveBeenCalledWith(expect.anything(), OWNER, KEY);
    expect(order).toEqual(['keep', 'json']);

    mockPreflight.mockResolvedValue({ ok: false, reason: 'balance_empty' });
    const refused = makeRes();
    await queryWidget(makeReq(), refused as never, jest.fn() as never);
    expect(refused.status).toHaveBeenCalledWith(402);
    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
  });
});

describe('queryWidget releases what it did not deliver', () => {
  it('an error releases the reservation once', async () => {
    mockExecuteQuery.mockRejectedValue(new Error('model down'));
    await queryWidget(makeReq(), makeRes() as never, jest.fn() as never);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith(expect.anything(), OWNER, KEY, 'error');
    expect(mockCharge).not.toHaveBeenCalled();
  });
});

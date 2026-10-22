/**
 * The reviewer's #34 P3 re-review SSE repros (docs/review/issue-34-p3/02-reviewer-sse.test.ts.txt),
 * unchanged. The fixture's other cases are publicWidgetController.billing.test.ts's own and live
 * there (updated: the abort signal is the response's 'close').
 */

import { it, expect, beforeEach, jest } from '@jest/globals';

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

import { sendWidgetMessage } from '@/api/controllers/publicWidgetController';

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
let closeHandlers: Array<() => void> = [];

function makeReq(overrides: Record<string, unknown> = {}, sse = false) {
  return {
    on: (event: string, handler: () => void) => { if (event === 'close') closeHandlers.push(handler); },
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

import http from 'http';
it('review: delivered SSE done keeps its fee even if later usage logging fails',async()=>{
 mockRecordUsage.mockRejectedValueOnce(new Error('usage log unavailable'));
 const res=makeRes();await sendWidgetMessage(makeReq({},true),res as never,jest.fn() as never);
 expect(order).toContain('done');expect(mockRelease).not.toHaveBeenCalled();
});
it('review: actual HTTP SSE abort before done releases the reservation',async()=>{
 let finish:(()=>void)|undefined,handlerDone:(()=>void)|undefined;
 const finished=new Promise<void>(r=>handlerDone=r);
 mockPreflight.mockImplementation(async()=>{await new Promise(r=>setTimeout(r,30));return {ok:true,key:KEY}});
 mockExecuteQuery.mockImplementation(async(...args:unknown[])=>{(args[0] as {onChunk(c:string):void}).onChunk('partial');await new Promise<void>(r=>finish=r);return {answer:'finished',sources:[],usage:{}}});
 const events:string[]=[];
 const server=http.createServer((req,res)=>{req.on('close',()=>events.push('request-close'));req.resume();req.on('end',()=>{Object.assign(req,{params:{widgetId:'w1',sessionId:'s1'},body:{message:'hello'},widget:widget(),widgetUserId:OWNER,apiKey:{id:'k1'}});res.on('close',()=>events.push('response-close'));void sendWidgetMessage(req as never,res as never,jest.fn() as never).finally(()=>handlerDone!());});});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{
  const port=(server.address() as {port:number}).port;
  await new Promise<void>((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,method:'POST',headers:{accept:'text/event-stream',origin:'https://site.example','content-length':'2'}},res=>{res.once('data',()=>{res.destroy();resolve()});res.on('error',()=>undefined)});req.on('error',reject);req.end('{}')});
  await new Promise(r=>setTimeout(r,50));
  expect(events).toContain('request-close');expect(events).toContain('response-close');
  expect(mockRelease).toHaveBeenCalledTimes(1);
 }finally{finish?.();await finished;await new Promise<void>(r=>server.close(()=>r()));}
});

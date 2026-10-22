import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 D5: a Test Chat answer costs the flat chat fee ($0.02), charged SERVER-side by
 * sendTestChatMessage (it runs the query, so it knows the answer finished). This replaces #83's
 * reconcile-the-estimate tests: there is no estimate any more, and the fee does not depend on the
 * token count. The tests assert the AMOUNT and the idempotency key, not merely that a charge ran.
 *
 * Also covered: the server pre-flight (402 before any LLM spend when the balance cannot cover an
 * answer), a free guardrail rejection, and a billing failure never breaking the delivered answer.
 */

jest.mock('../../../../src/config/logger', () => ({
  logger: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../../../src/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() }),
}));

jest.mock('../../../../src/config/environment', () => ({
  config: {
    kernelApi: { baseUrl: 'http://test-api:3080', authType: 'bearer' },
    database: { host: 'localhost', port: 5432, username: 't', password: 't', database: 't' },
  },
}));

jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: {} }));

jest.mock('../../../../src/db/models/ChatSession', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../../src/db/models/ChatMessage', () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: {} }));

jest.mock('../../../../src/db/models/GuardrailEvent', () => ({
  __esModule: true,
  default: { create: jest.fn(() => Promise.resolve({})) },
}));

jest.mock('../../../../src/services/guardrails/intentClassifier', () => ({
  intentClassifier: { classify: jest.fn(), getDefaultRejectionMessage: jest.fn(() => 'Off topic.') },
}));

jest.mock('../../../../src/services/widget/widgetService', () => ({
  widgetService: { executeQuery: jest.fn(), _populateSessionCache: jest.fn() },
}));

jest.mock('../../../../src/services/context/knowledgeContextResolver', () => ({
  resolveForWidget: jest.fn(),
}));

jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: { chargeFee: jest.fn(), getBalance: jest.fn() },
}));

import { sendTestChatMessage } from '../../../../src/api/controllers/widgetChatController';
import ChatSession from '../../../../src/db/models/ChatSession';
import ChatMessage from '../../../../src/db/models/ChatMessage';
import Widget from '../../../../src/db/models/Widget';
import { widgetService } from '../../../../src/services/widget/widgetService';
import { intentClassifier } from '../../../../src/services/guardrails/intentClassifier';
import { tokenTrackingService } from '../../../../src/services/billing/tokenTrackingService';

type MockFn = jest.Mock<any>;

const mockSessionFindOne = ChatSession.findOne as unknown as MockFn;
const mockSessionUpdate = ChatSession.update as unknown as MockFn;
const mockMessageCreate = ChatMessage.create as unknown as MockFn;
const mockWidgetFindByPk = Widget.findByPk as unknown as MockFn;
const mockExecuteQuery = widgetService.executeQuery as unknown as MockFn;
const mockClassify = intentClassifier.classify as unknown as MockFn;
const mockChargeFee = tokenTrackingService.chargeFee as unknown as MockFn;
const mockGetBalance = tokenTrackingService.getBalance as unknown as MockFn;

const USER_ID = 'user-1';
const SESSION_ID = 'session-1';
const WIDGET_ID = 'widget-1';
const ASSISTANT_MESSAGE_ID = 'assistant-msg-1';

function makeReq(overrides: Record<string, any> = {}) {
  return {
    resolvedUser: { id: USER_ID },
    params: { sessionId: SESSION_ID },
    body: { message: 'hello there' },
    ...overrides,
  } as any;
}

function makeRes() {
  return { json: jest.fn(), status: jest.fn().mockReturnThis() } as any;
}

describe('sendTestChatMessage — Issue #34 D5 chat fee', () => {
  let next: any;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.PRICE_QUERY_USD;
    next = jest.fn();

    // A session that is properly linked to chat-copilot (else the controller 400s early).
    mockSessionFindOne.mockResolvedValue({
      id: SESSION_ID,
      userId: USER_ID,
      widgetId: WIDGET_ID,
      externalSessionId: 'ext-session-1',
      contextId: 'ctx-1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      sessionOrigin: 'dashboard',
    });
    mockSessionUpdate.mockResolvedValue([1]);

    // Guardrails disabled by default so the success path runs.
    mockWidgetFindByPk.mockResolvedValue({
      id: WIDGET_ID,
      userId: USER_ID,
      guardrailMode: 'disabled',
      dataValues: {},
    });

    // The assistant row is the SECOND create (user message is first).
    mockMessageCreate
      .mockResolvedValueOnce({ id: 'user-msg-1' })
      .mockResolvedValueOnce({ id: ASSISTANT_MESSAGE_ID });

    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
    mockChargeFee.mockResolvedValue({ outcome: 'charged', usdMicros: 20_000, balanceUsdMicros: 4_980_000, tokenTransactionId: 'tt' });
  });

  it('charges the flat $0.02 once, keyed on the persisted assistant message, recording the tokens unpriced', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'the answer',
      sources: [],
      usage: { promptTokens: 1200, completionTokens: 300 },
    });

    await sendTestChatMessage(makeReq(), makeRes(), next);

    expect(mockChargeFee).toHaveBeenCalledTimes(1);
    expect(mockChargeFee).toHaveBeenCalledWith(USER_ID, expect.objectContaining({
      feeType: 'chat_fee',
      usdMicros: 20_000,
      idempotencyKey: `test-chat:${ASSISTANT_MESSAGE_ID}`,
      chatSessionId: SESSION_ID,
      actualTokensUsed: 1500,
    }));
  });

  it('the fee does not depend on the token count (a long answer costs the same)', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'a very long answer',
      sources: [],
      usage: { promptTokens: 50, completionTokens: 4000 },
    });

    await sendTestChatMessage(makeReq({ body: { message: 'hi' } }), makeRes(), next);

    expect(mockChargeFee).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ usdMicros: 20_000, actualTokensUsed: 4050 }));
  });

  it('usage 0/0 (unknown) is still a delivered answer: charged the flat fee, tokens not recorded', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'answer with unknown cost',
      sources: [],
      usage: { promptTokens: 0, completionTokens: 0 },
    });

    const res = makeRes();
    await sendTestChatMessage(makeReq(), res, next);

    expect(mockChargeFee).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ usdMicros: 20_000, actualTokensUsed: null }));
    expect(res.json).toHaveBeenCalled();
  });

  it('follows PRICE_QUERY_USD', async () => {
    process.env.PRICE_QUERY_USD = '0.05';
    mockExecuteQuery.mockResolvedValue({ answer: 'answer', sources: [] });

    await sendTestChatMessage(makeReq(), makeRes(), next);

    expect(mockChargeFee).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ usdMicros: 50_000 }));
  });

  it('a billing failure does not break the chat response the user already received', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'the answer',
      sources: [],
      usage: { promptTokens: 100, completionTokens: 100 },
    });
    mockChargeFee.mockRejectedValue(new Error('billing down'));

    const res = makeRes();
    await expect(sendTestChatMessage(makeReq(), res, next)).resolves.toBeUndefined();

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'success',
        data: expect.objectContaining({ answer: 'the answer' }),
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('a guardrail rejection is free and never reaches the LLM', async () => {
    mockWidgetFindByPk.mockResolvedValue({
      id: WIDGET_ID,
      userId: USER_ID,
      guardrailMode: 'strict',
      guardrailConfig: { customRejectionMessage: 'Nope.' },
      dataValues: {},
    });
    mockClassify.mockResolvedValue({
      isOnTopic: false,
      rejectionReason: 'off_topic',
      confidence: 0.9,
      topDocuments: [],
      processingTimeMs: 5,
    });

    await sendTestChatMessage(makeReq(), makeRes(), next);

    expect(mockChargeFee).not.toHaveBeenCalled();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });

  it('pre-flight: a balance under the fee is refused with the D1 402 before any spend', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 19_999, subscriptionStatus: 'none' });

    const res = makeRes();
    await sendTestChatMessage(makeReq(), res, next);

    expect(res.status).toHaveBeenCalledWith(402);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'INSUFFICIENT_BALANCE',
      title: 'Insufficient balance',
      message: 'This costs $0.02; your balance is $0.01.',
      data: { price_usd: '0.02', balance_usd: '0.019999' },
    }));
    expect(mockClassify).not.toHaveBeenCalled();
    expect(mockExecuteQuery).not.toHaveBeenCalled();
    expect(mockChargeFee).not.toHaveBeenCalled();
  });

  it('pre-flight: an account carrying payment_required is refused even with funds', async () => {
    mockGetBalance.mockResolvedValue({ balanceUsdMicros: 5_000_000, subscriptionStatus: 'payment_required' });

    const res = makeRes();
    await sendTestChatMessage(makeReq(), res, next);

    expect(res.status).toHaveBeenCalledWith(402);
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });
});

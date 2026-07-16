import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * #83 — Test Chat must bill ACTUAL token usage, not the estimate the client pre-charged.
 *
 * Before this, `sendTestChatMessage` pre-charged an estimate
 * (/api/billing/process-chat-message -> consumeTokens) and never trued it up. The only caller of
 * `reconcileTokenUsage` was chatMessageController (POST /api/chat/usage), which only CHANNEL chat
 * reaches — so every Test Chat turn was billed at a guess forever.
 *
 * ⚠ These tests assert the ARGUMENTS reconciliation is called with — specifically the token
 * AMOUNT — not merely that "a billing call happened". Asserting the call alone is exactly how a
 * wrong-amount reconciliation would slip through green tests.
 *
 * The zero-usage test is the important one: `usage {0,0}` means "actual usage UNKNOWN" (
 * widgetService.fetchLatestMessageUsage returns {0,0} on every failure path), NOT "free". Passing
 * 0 to reconcile would credit the entire estimate back and hand out free usage on every failed
 * usage fetch, which is a worse bug than the overcharge being fixed.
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
  tokenTrackingService: { reconcileTokenUsage: jest.fn() },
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
const mockReconcile = tokenTrackingService.reconcileTokenUsage as unknown as MockFn;

const USER_ID = 'user-1';
const SESSION_ID = 'session-1';
const WIDGET_ID = 'widget-1';
const ASSISTANT_MESSAGE_ID = 'assistant-msg-1';

/** The pre-charged estimate is irrelevant to the assertions — reconcile reads it from the DB. */
const RECONCILE_RESULT = {
  originalEstimate: 300,
  actualUsage: 1500,
  difference: 1200,
  percentDifference: 4,
  adjustmentApplied: true,
  adjustmentAmount: 1200,
  adjustmentDirection: 'debit' as const,
  newBalance: { tokenBalance: 100, trialTokensRemaining: 0 },
};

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

describe('sendTestChatMessage — #83 token reconciliation', () => {
  let next: any;

  beforeEach(() => {
    jest.clearAllMocks();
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

    mockReconcile.mockResolvedValue(RECONCILE_RESULT);
  });

  it('bills the ACTUAL usage: reconciles with promptTokens + completionTokens, keyed to the assistant message and session', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'the answer',
      sources: [],
      usage: { promptTokens: 1200, completionTokens: 300 },
    });

    await sendTestChatMessage(makeReq(), makeRes(), next);

    expect(mockReconcile).toHaveBeenCalledTimes(1);
    const [userId, messageId, sessionId, actualUsage] = mockReconcile.mock.calls[0] as any[];

    expect(userId).toBe(USER_ID);
    // reconcileTokenUsage does ChatMessage.findByPk(messageId) — must be the assistant row's PK.
    expect(messageId).toBe(ASSISTANT_MESSAGE_ID);
    // Must match the chatSessionId the client pre-charged under, or the original consumption
    // transaction is not found and no balance adjustment is applied.
    expect(sessionId).toBe(SESSION_ID);

    // THE AMOUNT — the point of the fix.
    expect(actualUsage).toEqual(
      expect.objectContaining({
        promptTokens: 1200,
        completionTokens: 300,
        totalTokens: 1500,
      })
    );
  });

  it('reconciles the actual even when it diverges wildly from the estimate (the overcharge case)', async () => {
    // A short prompt estimates low, but a long answer costs far more.
    mockExecuteQuery.mockResolvedValue({
      answer: 'a very long answer',
      sources: [],
      usage: { promptTokens: 50, completionTokens: 4000 },
    });

    await sendTestChatMessage(makeReq({ body: { message: 'hi' } }), makeRes(), next);

    const [, , , actualUsage] = mockReconcile.mock.calls[0] as any[];
    expect(actualUsage.totalTokens).toBe(4050);
  });

  it('🔴 does NOT reconcile when usage is 0/0 — that means UNKNOWN, and reconciling would refund the whole estimate', async () => {
    // widgetService.fetchLatestMessageUsage returns {0,0} on every failure path.
    mockExecuteQuery.mockResolvedValue({
      answer: 'answer with unknown cost',
      sources: [],
      usage: { promptTokens: 0, completionTokens: 0 },
    });

    const res = makeRes();
    await sendTestChatMessage(makeReq(), res, next);

    expect(mockReconcile).not.toHaveBeenCalled();
    // The user still gets their answer.
    expect(res.json).toHaveBeenCalled();
  });

  it('does NOT reconcile when the response carries no usage at all', async () => {
    mockExecuteQuery.mockResolvedValue({ answer: 'answer', sources: [] });

    await sendTestChatMessage(makeReq(), makeRes(), next);

    expect(mockReconcile).not.toHaveBeenCalled();
  });

  it('a reconciliation failure does not break the chat response the user already received', async () => {
    mockExecuteQuery.mockResolvedValue({
      answer: 'the answer',
      sources: [],
      usage: { promptTokens: 100, completionTokens: 100 },
    });
    mockReconcile.mockRejectedValue(new Error('billing down'));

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

  it('guardrail-rejected turns reconcile down to the embedding cost — they never reached the LLM', async () => {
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

    expect(mockReconcile).toHaveBeenCalledTimes(1);
    const [, , , actualUsage] = mockReconcile.mock.calls[0] as any[];
    // EMBEDDING_TOKEN_COST (50) for the classifier, nothing for a completion that never happened.
    expect(actualUsage).toEqual(
      expect.objectContaining({ promptTokens: 50, completionTokens: 0, totalTokens: 50 })
    );
    // The LLM must not have been called at all on this path.
    expect(mockExecuteQuery).not.toHaveBeenCalled();
  });
});

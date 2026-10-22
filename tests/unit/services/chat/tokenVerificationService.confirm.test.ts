import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';

/**
 * Issue #34 R5: confirmAssistantMessage is the server-side "answer finished" proof a dashboard
 * chat_fee is charged on. It ALWAYS fetches the message back from chat-copilot (whatever
 * TOKEN_VERIFICATION_ENABLED says) and confirms only a bot (assistant) message.
 */

jest.mock('../../../../src/config/environment', () => ({
  config: { kernelApi: { baseUrl: 'http://copilot.test', authType: 'bearer' } },
}));
jest.mock('../../../../src/services/auth/tokenService', () => ({
  tokenService: { getToken: () => Promise.resolve('svc-token') },
}));
jest.mock('../../../../src/config/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { tokenVerificationService } from '../../../../src/services/chat/tokenVerificationService';

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

type Fetched = { url: string; headers: Record<string, string> };
let calls: Fetched[];

function serve(status: number, messages: unknown) {
  globalThis.fetch = jest.fn((url: unknown, init: unknown) => {
    calls.push({ url: String(url), headers: (init as { headers: Record<string, string> }).headers });
    return Promise.resolve({ ok: status < 400, status, statusText: String(status), json: () => Promise.resolve(messages) });
  }) as unknown as typeof fetch;
}

const message = (overrides: Record<string, unknown>) => ({
  id: 'm-1', chatId: 'chat-1', userId: 'u', userName: 'n', timestamp: 't', content: 'c', authorRole: 1, ...overrides,
});

beforeEach(() => {
  calls = [];
  delete process.env.TOKEN_VERIFICATION_ENABLED;
});

describe('tokenVerificationService.confirmAssistantMessage (R5)', () => {
  it('confirms a bot message in that chat and returns its server-side token usage', async () => {
    serve(200, [message({ id: 'other', authorRole: 0 }), message({ tokenUsage: { responseCompletion: 900, metaPromptTemplate: 100 } })]);

    const result = await tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1');

    expect(calls[0].url).toBe('http://copilot.test/chats/chat-1/messages');
    expect(calls[0].headers).toMatchObject({ Authorization: 'Bearer svc-token', 'X-User-Id': 'user-1' });
    expect(result.confirmed).toBe(true);
    expect(result.serverTokenUsage?.totalTokens).toBe(1000);
  });

  it("accepts the role serialized by name ('Bot')", async () => {
    serve(200, [message({ authorRole: 'Bot' })]);
    expect((await tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1')).confirmed).toBe(true);
  });

  it.each([0, 'User'])('refuses a user message (authorRole %p)', async (role) => {
    serve(200, [message({ authorRole: role })]);
    const result = await tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1');
    expect(result).toMatchObject({ confirmed: false });
    expect(result.reason).toContain('not the bot');
  });

  it('refuses a message that is not in that chat', async () => {
    serve(200, [message({ id: 'someone-else' })]);
    expect((await tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1')).confirmed).toBe(false);
  });

  it('a failed fetch is not confirmed and never throws', async () => {
    serve(503, {});
    await expect(tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1')).resolves.toMatchObject({ confirmed: false });
    globalThis.fetch = jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    await expect(tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1')).resolves.toMatchObject({ confirmed: false });
  });

  it('still fetches when token verification is switched off (it decides whether money moves)', async () => {
    process.env.TOKEN_VERIFICATION_ENABLED = 'false';
    serve(200, [message({})]);
    await tokenVerificationService.confirmAssistantMessage('chat-1', 'm-1', 'user-1');
    expect(calls).toHaveLength(1);
  });
});

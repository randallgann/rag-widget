import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';

/** T3-P2: the facilitator client's per-call auth. Offline; the JWT signer is mocked. */

const mockGenerateJwt = jest.fn<(opts: Record<string, unknown>) => Promise<string>>();
jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: (opts: Record<string, unknown>) => mockGenerateJwt(opts) }));

import { X402FacilitatorClient, FacilitatorAuthError, createFacilitatorClient } from '../../../../src/services/x402/facilitatorClient';
import { x402Config } from '../../../../src/config/x402';
import { stubFacilitatorFetch, x402Env } from '../../../helpers/x402Fixtures';

const CDP_URL = 'https://api.cdp.coinbase.com/platform/v2/x402';
const CDP = { apiKeyId: 'organizations/test/apiKeys/test-0001', apiKeySecret: 'TESTONLY-not-a-key' };
const REQ = { scheme: 'exact', network: 'eip155:8453', amount: '1', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: '0x000000000000000000000000000000000000aa11', maxTimeoutSeconds: 120, extra: {} };
const PAYLOAD = { x402Version: 2, accepted: REQ, payload: {} };
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

let counter = 0;
beforeEach(() => {
  jest.clearAllMocks();
  counter = 0;
  mockGenerateJwt.mockImplementation(async () => `jwt-${++counter}`);
});

describe('X402FacilitatorClient with a CDP key', () => {
  it('signs ONE fresh JWT per call, bound to that method, host and path, expiring in 120 s', async () => {
    const calls = stubFacilitatorFetch({
      verify: () => ({ status: 200, body: { isValid: true } }),
      settle: () => ({ status: 200, body: { success: true, transaction: `0x${'ab'.repeat(32)}`, network: 'eip155:8453' } }),
    });
    const client = new X402FacilitatorClient(CDP_URL, CDP);

    await client.getSupported();
    await client.verify(PAYLOAD as never, REQ as never);
    await client.settle(PAYLOAD as never, REQ as never);

    expect(mockGenerateJwt.mock.calls.map(c => c[0])).toEqual([
      { ...CDP, requestMethod: 'GET', requestHost: 'api.cdp.coinbase.com', requestPath: '/platform/v2/x402/supported', expiresIn: 120 },
      { ...CDP, requestMethod: 'POST', requestHost: 'api.cdp.coinbase.com', requestPath: '/platform/v2/x402/verify', expiresIn: 120 },
      { ...CDP, requestMethod: 'POST', requestHost: 'api.cdp.coinbase.com', requestPath: '/platform/v2/x402/settle', expiresIn: 120 },
    ]);
    // each call carried its own token: the verify JWT is never reused for settle
    expect(calls.map(c => [c.url.split('/').pop(), c.headers.Authorization])).toEqual([
      ['supported', 'Bearer jwt-1'], ['verify', 'Bearer jwt-2'], ['settle', 'Bearer jwt-3'],
    ]);
  });

  it('a signing failure throws FacilitatorAuthError and sends NOTHING', async () => {
    const calls = stubFacilitatorFetch({ verify: () => ({ status: 200, body: { isValid: true } }) });
    mockGenerateJwt.mockImplementation(async () => { throw new Error(`bad key ${CDP.apiKeySecret}`); });
    const client = new X402FacilitatorClient(CDP_URL, CDP);

    const thrown = await client.verify(PAYLOAD as never, REQ as never).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(FacilitatorAuthError);
    expect(String((thrown as Error).message)).not.toContain(CDP.apiKeySecret); // the SDK's text is dropped
    await expect(client.settle(PAYLOAD as never, REQ as never)).rejects.toBeInstanceOf(FacilitatorAuthError);
    expect(calls).toHaveLength(0);
  });
});

describe('X402FacilitatorClient without a key (x402.org)', () => {
  it('sends no auth header and never calls the signer', async () => {
    const calls = stubFacilitatorFetch({ verify: () => ({ status: 200, body: { isValid: false, invalidReason: 'x' } }) });
    const client = createFacilitatorClient(x402Config(x402Env()));
    await client.getSupported();
    await client.verify(PAYLOAD as never, REQ as never);
    expect(mockGenerateJwt).not.toHaveBeenCalled();
    expect(calls.map(c => c.headers.Authorization)).toEqual([undefined, undefined]);
    expect(calls.map(c => c.url)).toEqual(['https://x402.org/facilitator/supported', 'https://x402.org/facilitator/verify']);
  });
});

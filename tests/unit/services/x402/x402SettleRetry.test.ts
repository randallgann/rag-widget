import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';

/**
 * T3-P2 review (pending retry): through the REAL resource server and our client, the SDK's
 * single settlement_pending retry happens exactly once, never twice, and only when the
 * pending answer names a transaction. Fetch is the only stub.
 */

let jwtCount = 0;
jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: async () => `eyJ.jwt-${++jwtCount}.sig` }));

import { x402Config } from '../../../../src/config/x402';
import { buildRequirements, resetX402ProtocolForTests, settle } from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, SEPOLIA, BASE } from '../../../helpers/x402Fixtures';

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });
const TX = `0x${'ab'.repeat(32)}`;
const PENDING = { success: false, errorReason: 'settlement_pending', transaction: TX, network: SEPOLIA };
const OK = { success: true, transaction: TX, network: SEPOLIA };

beforeEach(() => {
  resetX402ProtocolForTests();
  jwtCount = 0;
});

type Answer = { status: number; body: unknown };
async function settleWith(answers: Answer[], env: Record<string, string> = {}) {
  let i = 0;
  const calls = stubFacilitatorFetch({ settle: () => answers[Math.min(i++, answers.length - 1)] });
  const config = x402Config(x402Env(env));
  const requirements = await buildRequirements({ priceUsdMicros: 1 }, config);
  const payload = { x402Version: 2, accepted: requirements, payload: {} } as never;
  const answer = await settle(payload, requirements, config);
  return { answer, settleCalls: calls.filter(c => c.url.endsWith('/settle')) };
}

describe('the one settlement_pending retry', () => {
  it.each([
    ['500 pending -> 200 success', [{ status: 500, body: PENDING }, { status: 200, body: OK }], 'settled', 2],
    ['500 pending twice (capped)', [{ status: 500, body: PENDING }, { status: 500, body: PENDING }, { status: 200, body: OK }], 'unknown', 2],
    ['200 pending -> 200 success (parsed success:false path)', [{ status: 200, body: PENDING }, { status: 200, body: OK }], 'settled', 2],
    ['200 pending twice (capped)', [{ status: 200, body: PENDING }, { status: 200, body: PENDING }, { status: 200, body: OK }], 'unknown', 2],
    ['500 pending -> 200 pending', [{ status: 500, body: PENDING }, { status: 200, body: PENDING }, { status: 200, body: OK }], 'unknown', 2],
  ] as [string, Answer[], string, number][])('%s: %s after %i settle calls', async (_label, answers, kind, count) => {
    const { answer, settleCalls } = await settleWith(answers);
    expect(answer.classification.kind).toBe(kind);
    expect(settleCalls).toHaveLength(count);
    if (kind === 'unknown') expect(answer.classification).toMatchObject({ transaction: TX });
  });

  it.each([
    ['pending without a transaction (500)', { status: 500, body: { ...PENDING, transaction: '' } }, 'unknown'],
    ['pending without a transaction (200)', { status: 200, body: { ...PENDING, transaction: '' } }, 'unknown'],
    ['an ordinary 400 refusal', { status: 400, body: { success: false, errorReason: 'invalid_exact_evm_payload_signature', transaction: '', network: SEPOLIA } }, 'refused'],
    ['an ordinary 500 failure', { status: 500, body: { success: false, errorReason: 'unexpected_error', transaction: '', network: SEPOLIA } }, 'unknown'],
    ['a 2xx refusal', { status: 200, body: { success: false, errorReason: 'insufficient_funds', transaction: '', network: SEPOLIA } }, 'refused'],
    ['a 503 HTML page', { status: 503, body: '<html>down</html>' }, 'unknown'],
  ] as [string, Answer, string][])('%s: one settle call, %s', async (_label, first, kind) => {
    const { answer, settleCalls } = await settleWith([first, { status: 200, body: OK }]);
    expect(answer.classification.kind).toBe(kind);
    expect(settleCalls).toHaveLength(1);
  });

  it('with a CDP key each of the two settle calls carries its own fresh JWT', async () => {
    const { settleCalls } = await settleWith([{ status: 500, body: { ...PENDING, network: BASE } }, { status: 200, body: { ...OK, network: BASE } }],
      { X402_NETWORK: BASE, CDP_API_KEY_ID: 'organizations/t/apiKeys/t', CDP_API_KEY_SECRET: 'TESTONLY' });
    const auth = settleCalls.map(c => c.headers.Authorization);
    expect(auth).toHaveLength(2);
    expect(new Set(auth).size).toBe(2);
  });
});

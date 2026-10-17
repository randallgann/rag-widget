import { describe, it, expect, beforeEach, afterAll, jest } from '@jest/globals';

// With a (fake) CDP key the client signs a JWT per call; the signer is stubbed here.
jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: async () => 'eyJ.REVIEW_JWT_MARKER.sig' }));
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { x402Config } from '../../../../src/config/x402';
import {
  buildRequirements, paymentRequired, decodeSignature, findMatching, resetX402ProtocolForTests, resourceServer,
} from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, signedPayment, PAY_TO, SEPOLIA, BASE } from '../../../helpers/x402Fixtures';

/**
 * T3-P2 protocol layer, offline: the facilitator's /supported is a fetch stub (the only call
 * the resource server makes), and the signed fixture comes from @x402/evm's client over a
 * throwaway in-memory account.
 */

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const FAKE_CDP = { CDP_API_KEY_ID: 'organizations/test/apiKeys/test', CDP_API_KEY_SECRET: 'TESTONLY-not-a-key' };

beforeEach(() => {
  resetX402ProtocolForTests();
});

describe('buildRequirements', () => {
  it('amount is String(price_usd_micros): USDC atomic units are USD micros (6 dp identity)', async () => {
    stubFacilitatorFetch();
    const config = x402Config(x402Env());
    for (const micros of [1, 999, 1_000_000, 12_345_678]) {
      const r = await buildRequirements({ priceUsdMicros: micros, quoteId: 'qt_x' }, config);
      expect(r.amount).toBe(String(micros));
      // $1.00 = 1_000_000 micros = 1_000_000 atomic USDC (6 decimals)
    }
    expect((await buildRequirements({ priceUsdMicros: 1_000_000 }, config)).amount).toBe('1000000');
  });

  it.each([
    [SEPOLIA, '0x036CbD53842c5426634e7929541eC2318f3dCF7e', 'USDC', {}],
    [BASE, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USD Coin', FAKE_CDP],
  ])('%s: exact, the network USDC and its EIP-712 domain, payTo, 120 s', async (network, asset, name, extraEnv) => {
    stubFacilitatorFetch();
    const r = await buildRequirements({ priceUsdMicros: 500_000 }, x402Config(x402Env({ X402_NETWORK: network, ...extraEnv })));
    expect(r).toMatchObject({ scheme: 'exact', network, asset, payTo: PAY_TO, maxTimeoutSeconds: 120 });
    expect(r.extra).toMatchObject({ name, version: '2' });
  });

  it('extra carries quote_id and quote_expires_at for transcribe, neither for a query fee', async () => {
    stubFacilitatorFetch();
    const config = x402Config(x402Env());
    const transcribe = await buildRequirements({ priceUsdMicros: 1, quoteId: 'qt_abc', quoteExpiresAt: '2026-10-17T20:00:00.000Z' }, config);
    expect(transcribe.extra).toEqual({ name: 'USDC', version: '2', quote_id: 'qt_abc', quote_expires_at: '2026-10-17T20:00:00.000Z' });
    const query = await buildRequirements({ priceUsdMicros: 1 }, config);
    expect(query.extra).toEqual({ name: 'USDC', version: '2' });
  });

  it.each([[0], [-1], [1.5]])('refuses price %p', async (micros) => {
    stubFacilitatorFetch();
    await expect(buildRequirements({ priceUsdMicros: micros }, x402Config(x402Env()))).rejects.toThrow(/positive whole number/);
  });

  it('initializes once: one /supported fetch for many requirements, and nothing else', async () => {
    const calls = stubFacilitatorFetch();
    const config = x402Config(x402Env());
    await buildRequirements({ priceUsdMicros: 1 }, config);
    await buildRequirements({ priceUsdMicros: 2 }, config);
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual(['GET https://x402.org/facilitator/supported']);
  });

  it('a failed /supported is not cached: X402UnavailableError, then the next call retries', async () => {
    stubFacilitatorFetch({ supported: () => ({ status: 503, body: { error: 'down' } }) });
    const config = x402Config(x402Env());
    await expect(resourceServer(config)).rejects.toMatchObject({ name: 'X402UnavailableError' });
    const calls = stubFacilitatorFetch();
    await expect(buildRequirements({ priceUsdMicros: 1 }, config)).resolves.toMatchObject({ amount: '1' });
    expect(calls).toHaveLength(1);
  });
});

describe('paymentRequired', () => {
  it('the PAYMENT-REQUIRED header decodes (SDK decoder) to exactly the JSON body', async () => {
    stubFacilitatorFetch();
    const config = x402Config(x402Env());
    const requirements = await buildRequirements({ priceUsdMicros: 316_000, quoteId: 'qt_1', quoteExpiresAt: '2026-10-17T20:00:00.000Z' }, config);
    const answer = await paymentRequired({ requirements, resourceUrl: 'https://llmexpert.test/v1/transcribe', description: 'Transcribe 1 YouTube video' }, config);

    expect(answer.status).toBe(402);
    expect(decodePaymentRequiredHeader(answer.header)).toEqual(answer.body);
    expect(answer.body).toMatchObject({
      x402Version: 2,
      resource: { url: 'https://llmexpert.test/v1/transcribe', description: 'Transcribe 1 YouTube video', mimeType: 'application/json' },
      accepts: [requirements],
    });
  });
});

describe('decodeSignature', () => {
  it.each([[undefined], [''], ['not base64 json'], [Buffer.from('{"x402Version":1}').toString('base64')], [Buffer.from('[]').toString('base64')], ['A'.repeat(20_000)]])(
    'null for %p',
    (value) => {
      expect(decodeSignature(value as string | undefined)).toBeNull();
    }
  );

  it('returns the payload for a real v2 payment signed with @x402/evm over a throwaway account (no network)', async () => {
    const calls = stubFacilitatorFetch();
    const config = x402Config(x402Env());
    const requirements = await buildRequirements({ priceUsdMicros: 316_000, quoteId: 'qt_1' }, config);
    const answer = await paymentRequired({ requirements, resourceUrl: 'https://llmexpert.test/v1/transcribe', description: 'd' }, config);

    const { header, payer } = await signedPayment(answer.body);
    const decoded = decodeSignature(header);

    expect(decoded).not.toBeNull();
    expect(decoded!.x402Version).toBe(2);
    expect(decoded!.accepted).toMatchObject({ amount: '316000', payTo: PAY_TO, extra: { quote_id: 'qt_1' } });
    const authorization = (decoded!.payload as { authorization: Record<string, string> }).authorization;
    expect(authorization.from.toLowerCase()).toBe(payer.toLowerCase());
    expect(authorization.to.toLowerCase()).toBe(PAY_TO.toLowerCase());
    expect(authorization.value).toBe('316000');
    expect(authorization.nonce).toMatch(/^0x[0-9a-f]{64}$/);
    // validBefore - now bounds signing-to-settlement (R7)
    expect(Number(authorization.validBefore) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(120);
    // signing touched no network: the only call was the server's /supported
    expect(calls.map(c => c.url)).toEqual(['https://x402.org/facilitator/supported']);

    // P3's binding check finds the requirement the payment accepted
    await expect(findMatching([requirements], decoded!, config)).resolves.toEqual(requirements);
  });
});

describe('/supported failures never reach a log with facilitator text (P2 review finding 1)', () => {
  const MARKER = 'SYNTHETIC_PRIVATE_DIAGNOSTIC';
  const shapes: [string, () => { status: number; body: unknown }][] = [
    ['503 JSON echoing a marker and our JWT', () => ({ status: 503, body: { error: MARKER, echoed: 'Bearer eyJ.REVIEW_JWT_MARKER.sig' } })],
    ['401 non-JSON body', () => ({ status: 401, body: `<html>${MARKER} Authorization: Bearer eyJ.REVIEW_JWT_MARKER.sig</html>` })],
    ['200 that is not JSON', () => ({ status: 200, body: `${MARKER} not json` })],
    ['200 JSON failing the schema', () => ({ status: 200, body: { kinds: MARKER } })],
  ];

  it.each(shapes)('%s: every console channel stays clean, X402UnavailableError, retryable', async (_label, handler) => {
    const spies = (['warn', 'log', 'error', 'info', 'debug'] as const).map(m => jest.spyOn(console, m).mockImplementation(() => undefined));
    try {
      stubFacilitatorFetch({ supported: handler });
      const config = x402Config(x402Env({ X402_NETWORK: BASE, ...FAKE_CDP }));
      await expect(resourceServer(config)).rejects.toMatchObject({ name: 'X402UnavailableError' });
      const emitted = JSON.stringify(spies.map(s => s.mock.calls));
      for (const needle of [MARKER, 'REVIEW_JWT_MARKER', FAKE_CDP.CDP_API_KEY_SECRET]) {
        expect(emitted).not.toContain(needle);
      }
      // the SDK did warn (with our fixed text), so the check above inspected a real line
      expect(emitted).toContain('Facilitator');
      // and the next request retries initialization successfully
      stubFacilitatorFetch();
      await expect(buildRequirements({ priceUsdMicros: 1 }, config)).resolves.toMatchObject({ amount: '1' });
    } finally {
      spies.forEach(s => s.mockRestore());
    }
  });

  it('the sanitized error keeps the status, so classification still works', async () => {
    const { X402FacilitatorClient } = await import('../../../../src/services/x402/facilitatorClient');
    stubFacilitatorFetch({ supported: () => ({ status: 503, body: { error: MARKER } }) });
    const thrown = await new X402FacilitatorClient('https://x402.org/facilitator', null).getSupported().catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'FacilitatorSupportedError', status: 503, message: 'Facilitator getSupported failed (503)' });
    expect(String((thrown as Error).stack)).not.toContain(MARKER);
  });
});

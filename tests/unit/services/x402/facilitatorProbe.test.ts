import { describe, it, expect, jest, afterAll } from '@jest/globals';

jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: async () => 'eyJ.test.jwt' }));

import { runFacilitatorProbe, expectedDomainSeparator, probePayment } from '../../../../src/services/x402/facilitatorProbe';
import { x402Config } from '../../../../src/config/x402';
import { x402Env, stubFacilitatorFetch, PAY_TO } from '../../../helpers/x402Fixtures';

/**
 * T3-P2: the probe's go/no-go logic, offline (the chain read and the facilitator are stubs).
 * The probe itself is run by the lead/owner, never here.
 */

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const config = () => x402Config(x402Env());
const matchingChain = async () => expectedDomainSeparator(config());

describe('runFacilitatorProbe', () => {
  it('--domain-only: passes on a matching DOMAIN_SEPARATOR with no facilitator call', async () => {
    const calls = stubFacilitatorFetch();
    const r = await runFacilitatorProbe(config(), { domainOnly: true }, { readDomainSeparator: matchingChain });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('fails on a domain mismatch (a wrong EIP-712 name would revert every payment)', async () => {
    const r = await runFacilitatorProbe(config(), { domainOnly: true }, { readDomainSeparator: async () => `0x${'00'.repeat(32)}` });
    expect(r).toMatchObject({ ok: false, failedAt: 'domain' });
  });

  it('fails when the chain cannot be read', async () => {
    const r = await runFacilitatorProbe(config(), { domainOnly: true }, { readDomainSeparator: async () => { throw new Error('rpc down'); } });
    expect(r).toMatchObject({ ok: false, failedAt: 'domain' });
  });

  it('passes on x402.org: exact listed for v2, unpaid verify answers 200 isValid:false', async () => {
    const calls = stubFacilitatorFetch({ verify: () => ({ status: 200, body: { isValid: false, invalidReason: 'invalid_exact_evm_payload_signature' } }) });
    const r = await runFacilitatorProbe(config(), {}, { readDomainSeparator: matchingChain });
    expect(r.ok).toBe(true);
    expect(calls.map(c => c.url.split('/').pop())).toEqual(['supported', 'verify']);
    // the probe payment never pays itself and carries extra.quote_id
    const sent = calls[1].body as { paymentPayload: { payload: { authorization: { from: string; to: string } } }; paymentRequirements: { extra: Record<string, unknown> } };
    expect(sent.paymentPayload.payload.authorization.from.toLowerCase()).not.toBe(PAY_TO.toLowerCase());
    expect(sent.paymentRequirements.extra.quote_id).toBe('qt_probe');
  });

  it('passes on CDP: unpaid verify answers HTTP 400 with an explicit isValid:false body', async () => {
    stubFacilitatorFetch({ verify: () => ({ status: 400, body: { isValid: false, invalidReason: 'invalid_exact_evm_payload_signature' } }) });
    const base = x402Config(x402Env({ X402_NETWORK: 'eip155:8453', CDP_API_KEY_ID: 'organizations/t/apiKeys/t', CDP_API_KEY_SECRET: 'TESTONLY' }));
    const r = await runFacilitatorProbe(base, {}, { readDomainSeparator: async () => expectedDomainSeparator(base) });
    expect(r.ok).toBe(true);
    expect(r.lines.join('\n')).not.toContain('TESTONLY');
  });

  it.each([
    ['exact not listed', { supported: () => ({ status: 200, body: { kinds: [{ x402Version: 1, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } }) }, 'supported'],
    ['supported 401', { supported: () => ({ status: 401, body: { error: 'Unauthorized' } }) }, 'supported'],
    ['verify accepted a zero signature', { verify: () => ({ status: 200, body: { isValid: true } }) }, 'verify'],
    ['verify 401', { verify: () => ({ status: 401, body: { isValid: false, invalidReason: 'unauthorized' } }) }, 'verify'],
    ['No facilitator registered', { verify: () => ({ status: 200, body: { isValid: false, invalidReason: 'No facilitator registered for network' } }) }, 'verify'],
    ['self-send refused', { verify: () => ({ status: 400, body: { isValid: false, invalidReason: 'self_send_not_allowed' } }) }, 'verify'],
  ] as [string, Parameters<typeof stubFacilitatorFetch>[0], string][])('fails: %s', async (_label, handlers, step) => {
    stubFacilitatorFetch(handlers);
    const r = await runFacilitatorProbe(config(), {}, { readDomainSeparator: matchingChain });
    expect(r).toMatchObject({ ok: false, failedAt: step });
  });

  it('fails before any facilitator call when x402 is not configured', async () => {
    const calls = stubFacilitatorFetch();
    const r = await runFacilitatorProbe(x402Config(x402Env({ X402_PUBLIC_ORIGIN: undefined })), {}, { readDomainSeparator: matchingChain });
    expect(r).toMatchObject({ ok: false, failedAt: 'config' });
    expect(calls).toHaveLength(0);
  });

  it('probePayment picks a payer that is never pay_to', () => {
    const c = x402Config(x402Env({ X402_PAY_TO: '0x000000000000000000000000000000000000b0b0' }));
    const auth = (probePayment(c, 0).payload.payload as { authorization: { from: string } }).authorization;
    expect(auth.from).toBe('0x000000000000000000000000000000000000b0b1');
  });
});

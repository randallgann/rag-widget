import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';

/**
 * T3-P2 review residual: our verify/settle transport never reads response headers (the SDK's
 * logged EXTENSION-RESPONSES values verbatim), never puts facilitator text in an error
 * message, and otherwise behaves as the SDK's: body, auth, deadline, typed errors.
 */

jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: async () => 'eyJ.TRANSPORT_JWT_MARKER.sig' }));

import { X402FacilitatorClient } from '../../../../src/services/x402/facilitatorClient';
import { classifySettle, classifyVerify } from '../../../../src/services/x402/x402Outcomes';
import { stubFacilitatorFetch } from '../../../helpers/x402Fixtures';

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const MARKER = 'SYNTHETIC_PRIVATE_DIAGNOSTIC';
const TX = `0x${'ab'.repeat(32)}`;
const URL = 'https://facilitator.test/x402';
const CDP = { apiKeyId: 'organizations/t/apiKeys/t', apiKeySecret: 'TESTONLY' };
const REQ = { scheme: 'exact', network: 'eip155:84532', asset: `0x${'1'.repeat(40)}`, amount: '1', payTo: `0x${'2'.repeat(40)}`, maxTimeoutSeconds: 120, extra: { quote_id: 'qt_1' } } as PaymentRequirements;
const PAYLOAD = { x402Version: 2, accepted: REQ, payload: { signature: '0xsig', authorization: { nonce: `0x${'4e'.repeat(32)}`, value: BigInt(1) } } } as unknown as PaymentPayload;
const extensionHeader = (reason: string) => ({ 'EXTENSION-RESPONSES': Buffer.from(JSON.stringify({ unsolicited: { reason, status: reason, code: reason } })).toString('base64') });

const consoleSpies = () => (['log', 'warn', 'error', 'info', 'debug'] as const).map(m => jest.spyOn(console, m).mockImplementation(() => undefined));

beforeEach(() => { jest.restoreAllMocks(); });

describe('success with an unsolicited EXTENSION-RESPONSES header', () => {
  it.each(['verify', 'settle'] as const)('%s: correct result; no console channel sees the header values', async (op) => {
    stubFacilitatorFetch({
      [op]: () => ({
        status: 200,
        body: op === 'verify' ? { isValid: true, payer: `0x${'3'.repeat(40)}`, invalidReason: null } : { success: true, transaction: TX, network: 'eip155:84532', errorReason: null },
        headers: extensionHeader(`${MARKER} Bearer eyJ.TRANSPORT_JWT_MARKER.sig`),
      }),
    });
    const spies = consoleSpies();
    const client = new X402FacilitatorClient(URL, CDP);
    const result = op === 'verify' ? await client.verify(PAYLOAD, REQ) : await client.settle(PAYLOAD, REQ);
    const emitted = JSON.stringify(spies.map(s => s.mock.calls));
    expect(emitted).not.toContain(MARKER);
    expect(emitted).not.toContain('TRANSPORT_JWT_MARKER');
    if (op === 'verify') {
      expect(result).toEqual({ isValid: true, payer: `0x${'3'.repeat(40)}`, invalidReason: undefined, invalidMessage: undefined, extensions: undefined, extra: undefined });
    } else {
      expect(result).toMatchObject({ success: true, transaction: TX, network: 'eip155:84532', errorReason: undefined });
      expect(result).not.toHaveProperty('extensionResponses');
    }
  });
});

describe('request shape matches the SDK', () => {
  it('POST <url>/<op>, JSON body { x402Version, paymentPayload, paymentRequirements } (BigInt-safe), one JWT per call', async () => {
    const calls = stubFacilitatorFetch({
      verify: () => ({ status: 200, body: { isValid: true } }),
      settle: () => ({ status: 200, body: { success: true, transaction: TX, network: 'eip155:84532' } }),
    });
    const client = new X402FacilitatorClient(URL, CDP);
    await client.verify(PAYLOAD, REQ);
    await client.settle(PAYLOAD, REQ);
    expect(calls.map(c => [c.method, c.url, c.headers['Content-Type'], c.headers.Authorization])).toEqual([
      ['POST', `${URL}/verify`, 'application/json', 'Bearer eyJ.TRANSPORT_JWT_MARKER.sig'],
      ['POST', `${URL}/settle`, 'application/json', 'Bearer eyJ.TRANSPORT_JWT_MARKER.sig'],
    ]);
    expect(calls[0].body).toEqual({
      x402Version: 2,
      paymentPayload: { ...PAYLOAD, payload: { signature: '0xsig', authorization: { nonce: `0x${'4e'.repeat(32)}`, value: '1' } } },
      paymentRequirements: REQ,
    });
  });

  it('no key: no Authorization header', async () => {
    const calls = stubFacilitatorFetch({ verify: () => ({ status: 200, body: { isValid: true } }) });
    await new X402FacilitatorClient(URL, null).verify(PAYLOAD, REQ);
    expect(calls[0].headers.Authorization).toBeUndefined();
  });
});

describe('errors are the SDK types, without facilitator text in messages', () => {
  it('non-2xx with an isValid body -> VerifyError(status, fields): CDP 400 still classifies invalid', async () => {
    stubFacilitatorFetch({ verify: () => ({ status: 400, body: { isValid: false, invalidReason: 'self_send_not_allowed', payer: `0x${'3'.repeat(40)}` } }) });
    const thrown = await new X402FacilitatorClient(URL, null).verify(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'VerifyError', statusCode: 400, invalidReason: 'self_send_not_allowed' });
    expect(classifyVerify({ thrown })).toMatchObject({ answer: 'invalid', reasonKind: 'self-send' });
  });

  it('non-2xx settle body -> SettleError carrying the transaction: classifies unknown', async () => {
    stubFacilitatorFetch({ settle: () => ({ status: 500, body: { success: false, errorReason: 'unexpected_error', transaction: TX, network: 'eip155:84532' } }) });
    const thrown = await new X402FacilitatorClient(URL, null).settle(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'SettleError', statusCode: 500, transaction: TX });
    expect(classifySettle({ thrown })).toMatchObject({ kind: 'unknown', transaction: TX });
  });

  it('a retryable settlement_pending (500, with a transaction) comes back as a success:false RESULT for the SDK retry', async () => {
    stubFacilitatorFetch({ settle: () => ({ status: 500, body: { success: false, errorReason: 'settlement_pending', transaction: TX, network: 'eip155:84532' } }) });
    const result = await new X402FacilitatorClient(URL, null).settle(PAYLOAD, REQ);
    expect(result).toMatchObject({ success: false, errorReason: 'settlement_pending', transaction: TX });
    expect(classifySettle({ result })).toMatchObject({ kind: 'unknown', transaction: TX });
  });

  it('settlement_pending WITHOUT a transaction is not retryable: thrown as SettleError', async () => {
    stubFacilitatorFetch({ settle: () => ({ status: 500, body: { success: false, errorReason: 'settlement_pending', transaction: '', network: 'eip155:84532' } }) });
    const thrown = await new X402FacilitatorClient(URL, null).settle(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'SettleError', statusCode: 500 });
    expect(classifySettle({ thrown }).kind).toBe('unknown');
  });

  it.each(['verify', 'settle'] as const)('%s: non-2xx non-JSON -> "Facilitator <op> failed (502)" with no body text', async (op) => {
    stubFacilitatorFetch({ [op]: () => ({ status: 502, body: `<html>${MARKER}</html>` }) });
    const client = new X402FacilitatorClient(URL, null);
    const thrown = await (op === 'verify' ? client.verify(PAYLOAD, REQ) : client.settle(PAYLOAD, REQ)).catch((e: unknown) => e);
    expect((thrown as Error).message).toBe(`Facilitator ${op} failed (502)`);
    expect(String((thrown as Error).stack)).not.toContain(MARKER);
    const classified = op === 'verify' ? classifyVerify({ thrown }) : classifySettle({ thrown });
    expect(classified).toMatchObject({ httpStatus: 502 });
  });

  it('non-2xx JSON without the marker field -> plain failure, status kept', async () => {
    stubFacilitatorFetch({ settle: () => ({ status: 403, body: { error: MARKER } }) });
    const thrown = await new X402FacilitatorClient(URL, null).settle(PAYLOAD, REQ).catch((e: unknown) => e);
    expect((thrown as Error).message).toBe('Facilitator settle failed (403)');
    expect(classifySettle({ thrown })).toMatchObject({ kind: 'refused', httpStatus: 403 });
  });

  it.each([
    ['not JSON', `${MARKER}`],
    ['verify schema: isValid not boolean', { isValid: 'yes' }],
    ['verify schema: payer not a string', { isValid: true, payer: 5 }],
  ])('2xx verify %s -> FacilitatorResponseError (malformed), message fixed', async (_l, body) => {
    stubFacilitatorFetch({ verify: () => ({ status: 200, body }) });
    const thrown = await new X402FacilitatorClient(URL, null).verify(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'FacilitatorResponseError' });
    expect((thrown as Error).message).not.toContain(MARKER);
    expect(classifyVerify({ thrown }).answer).toBe('malformed');
  });

  it.each([
    ['no transaction', { success: true, network: 'eip155:84532' }],
    ['no network', { success: true, transaction: TX }],
    ['success not boolean', { success: 'true', transaction: TX, network: 'eip155:84532' }],
  ])('2xx settle %s -> FacilitatorResponseError -> unknown (never settled)', async (_l, body) => {
    stubFacilitatorFetch({ settle: () => ({ status: 200, body }) });
    const thrown = await new X402FacilitatorClient(URL, null).settle(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'FacilitatorResponseError' });
    expect(classifySettle({ thrown }).kind).toBe('unknown');
  });

  it('a stalled facilitator -> FacilitatorTimeoutError at the deadline (unknown for settle)', async () => {
    globalThis.fetch = ((_url: unknown, init?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as typeof fetch;
    const thrown = await new X402FacilitatorClient(URL, null, 25).settle(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'FacilitatorTimeoutError' });
    expect(classifySettle({ thrown }).kind).toBe('unknown');
  });

  it('no connection -> TypeError passes through (unreachable / unknown)', async () => {
    globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    const thrown = await new X402FacilitatorClient(URL, null).verify(PAYLOAD, REQ).catch((e: unknown) => e);
    expect(classifyVerify({ thrown }).answer).toBe('unreachable');
  });
});

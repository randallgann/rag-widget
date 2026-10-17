import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { VerifyError, SettleError, FacilitatorTimeoutError, FacilitatorResponseError } from '@x402/core/types';

const mockWarn = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));

import {
  classifyVerify, classifySettle, classifyVerifyFailure, classifySettleRefusal,
  safeCode, sensitiveValues, nonceOf, logPaymentFailure,
} from '../../../../src/services/x402/x402Outcomes';
import { FacilitatorAuthError } from '../../../../src/services/x402/facilitatorClient';
import { X402UnavailableError } from '../../../../src/services/x402/x402Protocol';

// Fake PEM armour, assembled at runtime so no secret scanner mistakes this file for a key.
const PEM_ARMOUR = (edge: 'BEGIN' | 'END') => `-----${edge} EC ${'PRIVATE'} KEY-----`;

/**
 * T3-P2: the pineywoodsweb classification and redaction rules, as named cases against the
 * SDK's real error shapes. Every "secret" here is fake test text.
 */

const TX = `0x${'ab'.repeat(32)}`;
const PAYER = '0x1111111111111111111111111111111111111111';
const SIGNATURE = `0x${'5a'.repeat(65)}`;
const NONCE = `0x${'4e'.repeat(32)}`;
const PAYLOAD = {
  x402Version: 2,
  payload: { signature: SIGNATURE, authorization: { from: PAYER, to: '0x000000000000000000000000000000000000aa11', value: '316000', validAfter: '0', validBefore: '1790000000', nonce: NONCE } },
};
const FAKE_JWT = 'eyJhbGciOiJFUzI1NiIsImtpZCI6InRlc3QifQ.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlLXRlc3Q';

const verifyError = (status: number, body: Record<string, unknown>) => new VerifyError(status, body as never);
const settleError = (status: number, body: Record<string, unknown>) => new SettleError(status, body as never);

describe('classifyVerify (the pineywoodsweb facts as named cases)', () => {
  it('CDP: HTTP 400 with an explicit isValid:false body is "invalid", not "rejected"', () => {
    const v = classifyVerify({ thrown: verifyError(400, { isValid: false, invalidReason: 'invalid_exact_evm_payload_signature', payer: PAYER }) });
    expect(v).toMatchObject({ isValid: false, answer: 'invalid', httpStatus: 400, payer: PAYER, reasonKind: 'signature' });
  });

  it("CDP refuses a self-send: self_send_not_allowed -> reasonKind 'self-send'", () => {
    const v = classifyVerify({ thrown: verifyError(400, { isValid: false, invalidReason: 'self_send_not_allowed' }) });
    expect(v).toMatchObject({ answer: 'invalid', reasonKind: 'self-send', reason: 'facilitator 400: self_send_not_allowed' });
  });

  it('x402.org: HTTP 200 with isValid:false is "invalid"', () => {
    const v = classifyVerify({ result: { isValid: false, invalidReason: 'invalid_exact_evm_insufficient_balance' } });
    expect(v).toMatchObject({ answer: 'invalid', httpStatus: 200, reasonKind: 'funds', reason: 'invalid_exact_evm_insufficient_balance' });
  });

  it("200 'No facilitator registered' is an operational concern, not a payment problem", () => {
    const v = classifyVerify({ result: { isValid: false, invalidReason: 'No facilitator registered for network eip155:8453' } });
    expect(v).toMatchObject({ answer: 'invalid', concern: 'no-facilitator' });
    expect(classifyVerifyFailure(v)).toEqual({ cause: 'facilitator', category: 'no-facilitator' });
  });

  it('valid', () => {
    expect(classifyVerify({ result: { isValid: true, payer: PAYER } })).toMatchObject({ isValid: true, answer: 'valid', payer: PAYER });
  });

  it.each([[401], [403], [404], [429], [500], [503]])('HTTP %p with an isValid body stays "rejected"', (status) => {
    expect(classifyVerify({ thrown: verifyError(status, { isValid: false, invalidReason: 'x' }) }).answer).toBe('rejected');
  });

  it('a non-JSON error answer is "rejected" with its status and a fixed reason', () => {
    const v = classifyVerify({ thrown: new Error('Facilitator verify failed (502): <html>bad gateway</html>') });
    expect(v).toMatchObject({ answer: 'rejected', httpStatus: 502, reason: 'facilitator 502: unreadable response' });
  });

  it('timeout / no connection -> "unreachable"; signing failure -> "auth-failed"; /supported down -> "unreachable"', () => {
    expect(classifyVerify({ thrown: new FacilitatorTimeoutError('verify', 30000) }).answer).toBe('unreachable');
    expect(classifyVerify({ thrown: new TypeError('fetch failed') }).answer).toBe('unreachable');
    expect(classifyVerify({ thrown: new FacilitatorAuthError() }).answer).toBe('auth-failed');
    expect(classifyVerify({ thrown: new X402UnavailableError() }).answer).toBe('unreachable');
  });

  it('an unreadable 2xx is "malformed", as is a 2xx without an explicit reason', () => {
    expect(classifyVerify({ thrown: new FacilitatorResponseError('Facilitator verify returned invalid JSON: x') }).answer).toBe('malformed');
    expect(classifyVerify({ result: { isValid: false } }).answer).toBe('malformed');
    expect(classifyVerify({ result: [] }).answer).toBe('malformed');
  });

  it('a simulation revert is "unclear", not blamed on the buyer', () => {
    const v = classifyVerify({ thrown: verifyError(400, { isValid: false, invalidReason: 'execution reverted: FiatTokenV2: invalid signature' }) });
    expect(classifyVerifyFailure(v)).toEqual({ cause: 'unclear', category: 'simulation-reverted' });
  });
});

describe('classifySettle', () => {
  it('2xx success with a transaction -> settled', () => {
    expect(classifySettle({ result: { success: true, transaction: TX, network: 'eip155:84532', payer: PAYER } }))
      .toEqual({ kind: 'settled', transaction: TX, network: 'eip155:84532', payer: PAYER, httpStatus: 200 });
  });

  it('2xx success:false with no transaction -> refused (nothing moved: safe to answer 402)', () => {
    const s = classifySettle({ result: { success: false, errorReason: 'insufficient_funds', transaction: '' } });
    expect(s).toMatchObject({ kind: 'refused', httpStatus: 200 });
    expect(classifySettleRefusal(s as Extract<typeof s, { kind: 'refused' }>)).toEqual({ cause: 'buyer', category: 'refused' });
  });

  it('4xx (not 408) with no transaction -> refused', () => {
    expect(classifySettle({ thrown: settleError(400, { success: false, errorReason: 'invalid_exact_evm_payload_authorization_valid_before', transaction: '' }) }).kind).toBe('refused');
    expect(classifySettle({ thrown: new Error('Facilitator settle failed (422): nope') }).kind).toBe('refused');
  });

  it('500 naming a transaction -> unknown, keeping the hash for reconciliation', () => {
    expect(classifySettle({ thrown: settleError(500, { success: false, errorReason: 'unexpected_error', transaction: TX, network: 'eip155:8453' }) }))
      .toMatchObject({ kind: 'unknown', transaction: TX, network: 'eip155:8453', httpStatus: 500 });
  });

  it('settlement_pending -> unknown, even on a 4xx', () => {
    expect(classifySettle({ thrown: settleError(500, { success: false, errorReason: 'settlement_pending', transaction: TX }) }).kind).toBe('unknown');
    expect(classifySettle({ thrown: settleError(409, { success: false, errorReason: 'settlement_pending', transaction: '' }) }).kind).toBe('unknown');
  });

  it('thrown timeout / no connection / 408 / 5xx / unreadable 2xx -> unknown', () => {
    expect(classifySettle({ thrown: new FacilitatorTimeoutError('settle', 30000) }).kind).toBe('unknown');
    expect(classifySettle({ thrown: new TypeError('fetch failed') }).kind).toBe('unknown');
    expect(classifySettle({ thrown: new Error('Facilitator settle failed (408): slow') }).kind).toBe('unknown');
    expect(classifySettle({ thrown: new Error('Facilitator settle failed (503): down') }).kind).toBe('unknown');
    expect(classifySettle({ thrown: new FacilitatorResponseError('Facilitator settle returned invalid data: x') }).kind).toBe('unknown');
  });

  it('a 4xx or a 2xx failure that NAMES a transaction -> unknown (money may have moved)', () => {
    expect(classifySettle({ thrown: settleError(400, { success: false, transaction: TX }) }).kind).toBe('unknown');
    expect(classifySettle({ result: { success: false, transaction: TX } }).kind).toBe('unknown');
  });

  it('odd shapes are unknown: success:"true", {}, [], success:true without a well-formed hash', () => {
    for (const result of [{ success: 'true', transaction: TX }, {}, [], { success: true, transaction: 'pending' }]) {
      expect(classifySettle({ result }).kind).toBe('unknown');
    }
  });

  it('signing failed or /supported down before the call: nothing was sent -> refused', () => {
    expect(classifySettle({ thrown: new FacilitatorAuthError() })).toMatchObject({ kind: 'refused', httpStatus: null });
    expect(classifySettle({ thrown: new X402UnavailableError() })).toMatchObject({ kind: 'refused', httpStatus: null });
  });
});

describe('redaction', () => {
  const env = { CDP_API_KEY_ID: 'organizations/test/apiKeys/key-0001', CDP_API_KEY_SECRET: `${PEM_ARMOUR('BEGIN')}\nTESTONLYsecretTESTONLY==\n${PEM_ARMOUR('END')}\n` };
  const sensitive = sensitiveValues(PAYLOAD, [FAKE_JWT, 'PAYMENT-HEADER-b64-TEST'], env);

  it('safeCode admits only short machine codes free of every sensitive value', () => {
    expect(safeCode('invalid_exact_evm_insufficient_balance', sensitive)).toBe('invalid_exact_evm_insufficient_balance');
    for (const leak of [SIGNATURE, FAKE_JWT, FAKE_JWT.split('.')[0], 'key-0001', 'TESTONLYsecretTESTONLY==', PAYER, 'invalid signature here', 'bearer_x', 'jwt_expired', `${'a'.repeat(81)}`]) {
      expect(safeCode(leak, sensitive)).toBeNull();
    }
  });

  it('the nonce is not sensitive (it is what reconciliation needs)', () => {
    expect(sensitive).not.toContain(NONCE.toLowerCase());
    expect(nonceOf(PAYLOAD)).toBe(NONCE);
    expect(nonceOf({ payload: { authorization: { nonce: 'not-hex' } } })).toBeNull();
  });

  it('a facilitator reason that echoes the signature or JWT is withheld', () => {
    const v = classifyVerify({ thrown: verifyError(400, { isValid: false, invalidReason: SIGNATURE }) }, sensitive);
    expect(v.reason).toBe('facilitator 400: error detail withheld');
    const s = classifySettle({ thrown: settleError(500, { success: false, errorReason: FAKE_JWT, transaction: TX }) }, sensitive);
    expect(s.kind === 'unknown' && s.reason).toBe('facilitator 500: error detail withheld');
  });

  describe('logPaymentFailure', () => {
    beforeEach(() => { mockWarn.mockClear(); });

    it('writes one JSON line with the nonce and none of the payload, signature, header, JWT or key', () => {
      const v = classifyVerify({ thrown: verifyError(400, { isValid: false, invalidReason: SIGNATURE, payer: PAYER }) }, sensitive);
      logPaymentFailure({
        event: 'x402-verify-failed', ...classifyVerifyFailure(v), network: 'eip155:84532',
        resource: 'https://llmexpert.test/v1/transcribe', payer: v.payer, payTo: '0x000000000000000000000000000000000000aa11',
        amountAtomic: '316000', paymentPayload: PAYLOAD, httpStatus: v.httpStatus, reason: v.reason,
      });
      expect(mockWarn).toHaveBeenCalledTimes(1);
      const line = String(mockWarn.mock.calls[0][0]);
      const parsed = JSON.parse(line);
      expect(parsed).toMatchObject({ event: 'x402-verify-failed', cause: 'buyer', authorization_nonce: NONCE, http_status: 400, amount_atomic: '316000' });
      for (const needle of [SIGNATURE, FAKE_JWT, ...FAKE_JWT.split('.'), 'PAYMENT-HEADER-b64-TEST', 'key-0001', 'TESTONLY', '"payload"', '"signature"', 'validBefore']) {
        expect(line).not.toContain(needle);
      }
    });

    it('drops a reason that is not a short redacted string, and a malformed payer or transaction', () => {
      logPaymentFailure({
        event: 'x402-settle-unknown', cause: 'facilitator', category: 'settle-unknown', network: 'eip155:8453', resource: null,
        payer: 'not-an-address', payTo: null, amountAtomic: null, reason: 'x'.repeat(500), transaction: 'garbage',
      });
      const parsed = JSON.parse(String(mockWarn.mock.calls[0][0]));
      expect(parsed).toMatchObject({ reason: null, payer: null, transaction: null, authorization_nonce: null });
    });
  });
});

describe('a settlement hash is exactly 32 bytes (P2 review finding 2)', () => {
  it.each([1, 40, 63, 65, 66, 128])('success with a %i-digit hash is unknown, and the malformed text is dropped', (n) => {
    const bad = `0x${'a'.repeat(n)}`;
    const s = classifySettle({ result: { success: true, transaction: bad, network: 'eip155:8453' } });
    expect(s).toMatchObject({ kind: 'unknown', transaction: null });
    const e = classifySettle({ thrown: settleError(500, { success: false, errorReason: 'unexpected_error', transaction: bad }) });
    expect(e).toMatchObject({ kind: 'unknown', transaction: null });
  });

  it('a non-hex 64-character hash is unknown too', () => {
    expect(classifySettle({ result: { success: true, transaction: `0x${'g'.repeat(64)}` } }).kind).toBe('unknown');
  });

  it('a 64-digit hash is settled (either case)', () => {
    expect(classifySettle({ result: { success: true, transaction: `0x${'A'.repeat(64)}` } }).kind).toBe('settled');
    expect(classifySettle({ result: { success: true, transaction: TX } }).kind).toBe('settled');
  });

  it('logPaymentFailure drops a malformed hash and keeps a valid one', () => {
    mockWarn.mockClear();
    for (const transaction of [`0x${'a'.repeat(65)}`, TX]) {
      logPaymentFailure({ event: 'x402-settle-unknown', cause: 'facilitator', category: 'settle-unknown', network: null, resource: null, payTo: null, amountAtomic: null, transaction });
    }
    expect(mockWarn.mock.calls.map(c => JSON.parse(String(c[0])).transaction)).toEqual([null, TX]);
  });
});

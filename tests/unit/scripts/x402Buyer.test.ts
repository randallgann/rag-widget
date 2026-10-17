import { describe, it, expect } from '@jest/globals';
import { generatePrivateKey } from 'viem/accounts';
import { parseArgs, paidRequest, tokenRequest, secretsOf, formatLine, describeAuthorization } from '../../../scripts/x402/buyer';

/** T3-P4: the buyer script's pure parts, offline. The key is generated in memory per run. */

const KEY = generatePrivateKey();

describe('buyer script', () => {
  it('reads the key from --key or X402_BUYER_KEY only, and refuses without one', () => {
    expect(parseArgs(['--url', 'u'], { X402_BUYER_KEY: KEY }).key).toBe(KEY);
    expect(parseArgs(['--key', KEY, '--url', 'u'], {}).key).toBe(KEY);
    expect(() => parseArgs(['--url', 'u'], {})).toThrow(/buyer key is required/);
    expect(() => parseArgs(['--key', '0x1234', '--url', 'u'], {})).toThrow(/buyer key/);
    expect(() => parseArgs(['--key', KEY], {})).toThrow(/--url .* or --collection and --query/);
  });

  it('the paid request carries no credential, only JSON (x402 adds PAYMENT-SIGNATURE)', () => {
    const t = paidRequest({ origin: 'https://llmexpert.test', url: 'https://youtu.be/aaaaaaaaaaa' });
    expect(t.url).toBe('https://llmexpert.test/v1/transcribe');
    expect(t.init).toMatchObject({ method: 'POST', body: JSON.stringify({ url: 'https://youtu.be/aaaaaaaaaaa' }) });
    expect(Object.keys(t.init.headers as Record<string, string>)).toEqual(['Content-Type', 'Accept']);
    const q = paidRequest({ origin: 'https://llmexpert.test', collection: 'c 1', query: 'why?' });
    expect(q.url).toBe('https://llmexpert.test/v1/collections/c%201/query');
  });

  it('token reads use Authorization: Bearer ct_ and never the query string (R13)', () => {
    const r = tokenRequest('https://llmexpert.test', '/v1/jobs/j1', 'ct_abc');
    expect(r.url).toBe('https://llmexpert.test/v1/jobs/j1');
    expect(r.url).not.toContain('collection_token');
    expect((r.init.headers as Record<string, string>).Authorization).toBe('Bearer ct_abc');
  });

  it('the log formatter never emits the key or the signature, even when handed them', () => {
    const sig = `0x${'ab'.repeat(65)}`;
    const payload = { x402Version: 2, payload: { signature: sig, authorization: { from: '0x1', to: '0x2', value: '1', validBefore: '9', nonce: `0x${'4e'.repeat(32)}` } } } as never;
    const secrets = secretsOf({ key: KEY }, payload);
    const line = formatLine('oops', { key: KEY, raw: KEY.slice(2), signature: sig, sigHex: sig.slice(2) }, secrets);
    expect(line).not.toContain(KEY.slice(2));
    expect(line).not.toContain(sig.slice(2));
    expect(line).toContain('[redacted]');
  });

  it('the authorization summary shows a nonce prefix and the window, never the signature', () => {
    const summary = describeAuthorization({ payload: { signature: '0xsig', authorization: { from: '0x1', to: '0x2', value: '316000', validBefore: '1790000000', nonce: `0x${'4e'.repeat(32)}` } } } as never);
    expect(summary).toEqual({ from: '0x1', to: '0x2', value: '316000', valid_before: '1790000000', nonce_prefix: '0x4e4e4e4e…' });
    expect(JSON.stringify(summary)).not.toContain('sig');
  });
});

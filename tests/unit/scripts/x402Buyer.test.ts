import { describe, it, expect, jest } from '@jest/globals';
import { generatePrivateKey } from 'viem/accounts';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { runInNewContext } from 'vm';
import { parseArgs, paidRequest, tokenRequest, secretsOf, formatLine, describeAuthorization, failureLine, startupSecrets, withSecrets } from '../../../scripts/x402/buyer';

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

  it('the spend cap defaults to $1, takes X402_BUYER_MAX_USD, and --max-usd wins; a non-amount is refused', () => {
    const env = { X402_BUYER_KEY: KEY };
    expect(parseArgs(['--url', 'u'], env).maxUsd).toBe('$1');
    expect(parseArgs(['--url', 'u'], { ...env, X402_BUYER_MAX_USD: '2.50' }).maxUsd).toBe('$2.50');
    expect(parseArgs(['--url', 'u', '--max-usd', '$1.10'], { ...env, X402_BUYER_MAX_USD: '2.50' }).maxUsd).toBe('$1.10');
    expect(parseArgs(['--url', 'u', '--max-usd', '3'], env).maxUsd).toBe('$3');
    for (const bad of ['', 'one', '$1.105', '-1', '1e3', '$', '1,10']) {
      expect(() => parseArgs(['--url', 'u', '--max-usd', bad], env)).toThrow('a buyer cap must be a USD amount like $1.10');
    }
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

  it('secretsOf registers the base64 PAYMENT-SIGNATURE form; withSecrets keeps earlier ones (T4-P2 rework 2)', () => {
    const first = { x402Version: 2, payload: { signature: `0x${'ab'.repeat(65)}` } } as never;
    const second = { x402Version: 2, payload: { signature: `0x${'cd'.repeat(65)}` } } as never;
    const header = encodePaymentSignatureHeader(first);
    expect(secretsOf({ key: KEY }, first)).toContain(header);
    const both = withSecrets(withSecrets(secretsOf({ key: KEY }), secretsOf({ key: KEY }, first)), secretsOf({ key: KEY }, second));
    const line = formatLine('echo', `${header} ${'ab'.repeat(65)} ${'cd'.repeat(65)}`, both);
    expect(line).toBe('echo: [redacted] [redacted] [redacted]');
    expect(new Set(both).size).toBe(both.length);
  });

  it('failureLine redacts an error from another realm, not just instanceof Error', () => {
    const foreign = runInNewContext(`new Error('echo ${KEY}')`) as unknown;
    expect(foreign instanceof Error).toBe(false);
    expect(failureLine(foreign, secretsOf({ key: KEY }))).toBe('FAILED echo [redacted]');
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

describe('buyer main: the returned collection token (lead ruling, T3-P4 review) and the spend cap', () => {
  it('is printed exactly once, on its own labelled line, and redacted in every other line including the body dump', async () => {
    const token = 'ct_synthetic-test-only-never-valid-0001';
    const ctorArgs: unknown[][] = [];
    const controls: unknown[] = [];
    jest.resetModules();
    jest.doMock('@x402/core/http', () => ({
      ...jest.requireActual<Record<string, unknown>>('@x402/core/http'),
      decodePaymentRequiredHeader: () => ({ accepts: [{ network: 'eip155:84532', amount: '1', asset: '0xa', payTo: '0xb', maxTimeoutSeconds: 120 }] }),
      decodePaymentResponseHeader: () => ({ success: true }),
    }));
    jest.doMock('@x402/fetch', () => ({
      x402Client: class {
        constructor(...a: unknown[]) { ctorArgs.push(a); }
        setSpendControls(c: unknown) { controls.push(c); return this; }
        onAfterPaymentCreation() { /* no signing offline */ }
      },
      wrapFetchWithPayment: () => async () => ({ ok: true, status: 202, headers: new Headers(), json: async () => ({ collection_token: token, job_id: 'j1', collection_id: 'c1', status: 'completed', echo: token }) }),
    }));
    jest.doMock('@x402/evm/exact/client', () => ({ registerExactEvmScheme: () => undefined }));
    jest.doMock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0xbuyer' }) }));
    const lines: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    const realFetch = global.fetch;
    global.fetch = (async () => ({ status: 402, headers: new Headers({ 'PAYMENT-REQUIRED': 'synthetic' }), text: async () => '' })) as never;
    const argv = process.argv;
    process.argv = ['node', 'buyer', '--key', `0x${'7'.repeat(64)}`, '--url', 'https://youtu.be/aaaaaaaaaaa'];
    try {
      const { main } = await import('../../../scripts/x402/buyer');
      expect(await main()).toBe(0);
    } finally {
      process.argv = argv; global.fetch = realFetch; log.mockRestore();
    }
    const withToken = lines.filter(l => l.includes(token) || l.includes(token.slice(3)));
    expect(withToken).toEqual([`   collection_token (store this, shown once): ${token}`]);
    const tokenLine = lines.indexOf(withToken[0]);
    const bodyLine = lines.findIndex(l => l.startsWith('   body'));
    expect(tokenLine).toBeLessThan(bodyLine);
    expect(lines[bodyLine]).toContain('"collection_token":"[redacted]"');
    expect(lines.join('\n')).not.toContain('7'.repeat(64));
    // The cap: the SDK's default $1 set explicitly (never `false`, never via the selector argument),
    // printed once, before the unpaid request.
    expect(ctorArgs).toEqual([[]]);
    expect(controls).toEqual([{ maxAmountPerPayment: '$1' }]);
    const capLines = lines.filter(l => l.startsWith('spend cap per payment'));
    expect(capLines).toEqual(['spend cap per payment: $1']);
    expect(lines.indexOf(capLines[0])).toBeLessThan(lines.findIndex(l => l.startsWith('1. unpaid')));
  });
});

describe('buyer failure lines (T4-P2 rework 1)', () => {
  it('a start-up failure that echoes the key is printed without it, from --key or X402_BUYER_KEY', () => {
    const err = new Error(`bad key ${KEY} / ${KEY.slice(2)}\nsecond line`);
    for (const secrets of [startupSecrets(['node', 'x', '--key', KEY], {}), startupSecrets(['node', 'x'], { X402_BUYER_KEY: KEY })]) {
      const line = failureLine(err, secrets);
      expect(line).toBe('FAILED bad key [redacted] / [redacted]');
    }
    expect(startupSecrets(['node', 'x'], {})).toEqual([]);
    expect(failureLine('not an error', [])).toBe('FAILED error');
  });

  it('a failure after signing that echoes the signature is caught inside main and redacted', async () => {
    const sig = `0x${'ab'.repeat(65)}`;
    jest.resetModules();
    jest.doMock('@x402/core/http', () => ({
      ...jest.requireActual<Record<string, unknown>>('@x402/core/http'),
      decodePaymentRequiredHeader: () => ({ accepts: [{ network: 'eip155:84532', amount: '1', asset: '0xa', payTo: '0xb', maxTimeoutSeconds: 120 }] }),
      decodePaymentResponseHeader: () => ({ success: true }),
    }));
    let after: ((c: unknown) => Promise<void>) | undefined;
    jest.doMock('@x402/fetch', () => ({
      x402Client: class {
        setSpendControls() { return this; }
        onAfterPaymentCreation(cb: (c: unknown) => Promise<void>) { after = cb; }
      },
      wrapFetchWithPayment: () => async () => {
        // Two creations (a corrective payment), then an error echoing the FIRST signature and its header.
        const first = { x402Version: 2, payload: { signature: sig, authorization: { nonce: `0x${'4e'.repeat(32)}` } } };
        await after?.({ paymentPayload: first });
        await after?.({ paymentPayload: { x402Version: 2, payload: { signature: `0x${'ef'.repeat(65)}`, authorization: { nonce: `0x${'5e'.repeat(32)}` } } } });
        throw new Error(`transport echo: ${sig} / ${sig.slice(2)} / ${encodePaymentSignatureHeader(first as never)}\nstack`);
      },
    }));
    jest.doMock('@x402/evm/exact/client', () => ({ registerExactEvmScheme: () => undefined }));
    jest.doMock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0xbuyer' }) }));
    const lines: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    const realFetch = global.fetch;
    global.fetch = (async () => ({ status: 402, headers: new Headers({ 'PAYMENT-REQUIRED': 'synthetic' }), text: async () => '' })) as never;
    const argv = process.argv;
    process.argv = ['node', 'buyer', '--key', `0x${'7'.repeat(64)}`, '--url', 'https://youtu.be/aaaaaaaaaaa'];
    try {
      const { main } = await import('../../../scripts/x402/buyer');
      expect(await main()).toBe(1);
    } finally {
      process.argv = argv; global.fetch = realFetch; log.mockRestore();
    }
    expect(lines[lines.length - 1]).toBe('FAILED transport echo: [redacted] / [redacted] / [redacted]');
    expect(lines.join('\n')).not.toContain(sig.slice(2));
  });
});

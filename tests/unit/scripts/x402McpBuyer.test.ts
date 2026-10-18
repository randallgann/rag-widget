import { describe, it, expect, jest } from '@jest/globals';
import { generatePrivateKey } from 'viem/accounts';
import { wrapMCPClientWithPayment, MCP_PAYMENT_META_KEY } from '@x402/mcp';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { parseArgs, resultBody, youtubeId } from '../../../scripts/x402/mcp-buyer';

/** T4-P2 (R6): the MCP buyer script's pure parts and its redaction, offline. The key is generated per run. */

const KEY = generatePrivateKey();
const MCP = ['--mcp', 'http://localhost:8080/mcp'];

describe('mcp-buyer parseArgs', () => {
  it('needs a key, an MCP url, a payable tool and JSON object args; the cap defaults to $1', () => {
    const a = parseArgs([...MCP, '--tool', 'transcribe', '--args', '{"url":"https://youtu.be/dQw4w9WgXcQ"}', '--poll'], { X402_BUYER_KEY: KEY });
    expect(a).toEqual({ mcp: 'http://localhost:8080/mcp', key: KEY, maxUsd: '$1', tool: 'transcribe', args: { url: 'https://youtu.be/dQw4w9WgXcQ' }, poll: true });
    expect(parseArgs([...MCP, '--tool', 'query_collection', '--args', '{"collection_id":"c","query":"q"}', '--max-usd', '2'], { X402_BUYER_KEY: KEY, X402_BUYER_MAX_USD: '5' }).maxUsd).toBe('$2');
    expect(() => parseArgs([...MCP, '--tool', 'transcribe', '--args', '{}'], {})).toThrow(/buyer key is required/);
    expect(() => parseArgs(['--tool', 'transcribe', '--args', '{}'], { X402_BUYER_KEY: KEY })).toThrow(/--mcp/);
    expect(() => parseArgs([...MCP, '--tool', 'get_status', '--args', '{}'], { X402_BUYER_KEY: KEY })).toThrow(/--tool must be one of transcribe, query_collection/);
    for (const bad of ['', '[]', '"x"', '{nope']) {
      expect(() => parseArgs([...MCP, '--tool', 'transcribe', '--args', bad], { X402_BUYER_KEY: KEY })).toThrow('--args must be a JSON object');
    }
    expect(() => parseArgs([...MCP, '--tool', 'transcribe', '--args', '{}', '--max-usd', 'lots'], { X402_BUYER_KEY: KEY })).toThrow('a buyer cap must be a USD amount like $1.10');
  });

  it('reads the JSON body of a tool result and the video id of a URL', () => {
    expect(resultBody({ content: [{ type: 'text', text: '{"job_id":"j"}' }] })).toEqual({ job_id: 'j' });
    expect(resultBody({ content: [{ type: 'text', text: '/v1 request failed' }] })).toBeNull();
    expect(resultBody({ content: [] })).toBeNull();
    expect(youtubeId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://www.youtube.com/@veritasium')).toBeNull();
  });
});

describe('the x402 MCP client the script uses', () => {
  it('retries the same tool and arguments with the payment in _meta["x402/payment"]', async () => {
    const required = {
      x402Version: 2,
      resource: { url: 'http://localhost:8080/v1/transcribe' },
      accepts: [{ scheme: 'exact', network: 'eip155:84532', amount: '100000', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', payTo: '0x1111111111111111111111111111111111111111', maxTimeoutSeconds: 120, extra: {} }],
    };
    const payload = { x402Version: 2, accepted: required.accepts[0], payload: { signature: '0xsynthetic' } };
    const calls: Array<Record<string, unknown>> = [];
    const mcp = {
      callTool: async (params: Record<string, unknown>) => {
        calls.push(params);
        return calls.length === 1
          ? { isError: true, structuredContent: required, content: [{ type: 'text', text: JSON.stringify(required) }] }
          : { content: [{ type: 'text', text: '{"job_id":"j"}' }] };
      },
    };
    const paymentClient = { createPaymentPayload: async () => payload, handlePaymentResponse: async () => ({ recovered: false }) };
    const client = wrapMCPClientWithPayment(mcp as never, paymentClient as never, { autoPayment: true });
    const result = await client.callTool('transcribe', { url: 'https://youtu.be/dQw4w9WgXcQ' });

    expect(result.paymentMade).toBe(true);
    expect(MCP_PAYMENT_META_KEY).toBe('x402/payment');
    expect(calls[0]).toEqual({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' } });
    expect(calls[1]).toEqual({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' }, _meta: { 'x402/payment': payload } });
  });
});

describe('mcp-buyer main: cap, key, signature and token handling', () => {
  it('passes the cap, never prints the key or signature, and prints the token once', async () => {
    const token = 'ct_synthetic-test-only-never-valid-0002';
    const sig = `0x${'ab'.repeat(65)}`;
    const configs: unknown[] = [];
    jest.resetModules();
    jest.doMock('@x402/mcp', () => ({
      createx402MCPClient: (config: { onPaymentRequested: (c: unknown) => boolean }) => {
        configs.push(config);
        let afterCreation: ((c: unknown) => Promise<void>) | undefined;
        return {
          paymentClient: { onAfterPaymentCreation: (cb: (c: unknown) => Promise<void>) => { afterCreation = cb; } },
          connect: async () => undefined,
          close: async () => undefined,
          callTool: async () => {
            config.onPaymentRequested({ paymentRequired: { accepts: [{ network: 'eip155:84532', amount: '100000', asset: '0xa', payTo: '0xb', maxTimeoutSeconds: 120, extra: { quote_id: 'q1' } }] } });
            await afterCreation?.({ paymentPayload: { payload: { signature: sig, authorization: { from: '0x1', to: '0xb', value: '100000', validBefore: '9', nonce: `0x${'4e'.repeat(32)}` } } } });
            return {
              content: [{ type: 'text', text: JSON.stringify({ job_id: 'j1', collection_id: 'c1', status: 'queued', collection_token: token, signature_echo: sig }) }],
              isError: false, paymentMade: true, paymentResponse: { success: true, transaction: '0xtx', network: 'eip155:84532' },
            };
          },
        };
      },
    }));
    jest.doMock('@x402/evm/exact/client', () => ({ ExactEvmScheme: class { constructor(_a: unknown) { /* offline */ } } }));
    jest.doMock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0xbuyer' }) }));
    jest.doMock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class { constructor(_u: unknown) { /* offline */ } } }));
    const lines: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    const argv = process.argv;
    const key = `0x${'7'.repeat(64)}`;
    process.argv = ['node', 'mcp-buyer', '--key', key, ...MCP, '--tool', 'transcribe', '--args', '{"url":"https://youtu.be/dQw4w9WgXcQ"}'];
    try {
      const { main } = await import('../../../scripts/x402/mcp-buyer');
      expect(await main()).toBe(0);
    } finally {
      process.argv = argv; log.mockRestore();
    }
    expect(configs).toHaveLength(1);
    expect(configs[0]).toMatchObject({ spendControls: { maxAmountPerPayment: '$1' }, autoPayment: true, schemes: [{ network: 'eip155:*' }] });
    expect(lines.filter(l => l.startsWith('spend cap per payment'))).toEqual(['spend cap per payment: $1']);
    const all = lines.join('\n');
    expect(all).not.toContain('7'.repeat(64));
    expect(all).not.toContain(sig.slice(2));
    expect(lines.filter(l => l.includes(token) || l.includes(token.slice(3)))).toEqual([`   collection_token (store this, shown once): ${token}`]);
    expect(lines.find(l => l.startsWith('   body'))).toContain('"collection_token":"[redacted]"');
    expect(lines.some(l => l.startsWith('2. signed authorization') && l.includes('nonce_prefix'))).toBe(true);
    expect(lines.some(l => l.startsWith('   x402/payment-response'))).toBe(true);
  });
});

describe('mcp-buyer main: failures after signing (T4-P2 rework 1)', () => {
  it('a callTool throw that echoes the signature is caught inside main and redacted', async () => {
    const sig = `0x${'ab'.repeat(65)}`;
    jest.resetModules();
    jest.doMock('@x402/mcp', () => ({
      createx402MCPClient: () => {
        let after: ((c: unknown) => Promise<void>) | undefined;
        return {
          paymentClient: { onAfterPaymentCreation: (cb: (c: unknown) => Promise<void>) => { after = cb; } },
          connect: async () => undefined,
          close: async () => undefined,
          callTool: async () => {
            // A corrective second payment, then an error echoing the FIRST signature and its header.
            const first = { x402Version: 2, payload: { signature: sig, authorization: { nonce: `0x${'cd'.repeat(32)}` } } };
            await after?.({ paymentPayload: first });
            await after?.({ paymentPayload: { x402Version: 2, payload: { signature: `0x${'ef'.repeat(65)}`, authorization: { nonce: `0x${'5e'.repeat(32)}` } } } });
            throw new Error(`remote MCP failure echo: ${sig} header ${encodePaymentSignatureHeader(first as never)}\nmore`);
          },
        };
      },
    }));
    jest.doMock('@x402/evm/exact/client', () => ({ ExactEvmScheme: class { constructor(_a: unknown) { /* offline */ } } }));
    jest.doMock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0xbuyer' }) }));
    jest.doMock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class { constructor(_u: unknown) { /* offline */ } } }));
    const lines: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    const argv = process.argv;
    process.argv = ['node', 'mcp-buyer', '--key', `0x${'7'.repeat(64)}`, ...MCP, '--tool', 'query_collection', '--args', '{"collection_id":"c","query":"q"}'];
    try {
      const { main } = await import('../../../scripts/x402/mcp-buyer');
      expect(await main()).toBe(1);
    } finally {
      process.argv = argv; log.mockRestore();
    }
    expect(lines[lines.length - 1]).toBe('FAILED remote MCP failure echo: [redacted] header [redacted]');
    expect(lines.join('\n')).not.toContain(sig.slice(2));
    expect(lines.join('\n')).not.toContain('7'.repeat(64));
  });
});

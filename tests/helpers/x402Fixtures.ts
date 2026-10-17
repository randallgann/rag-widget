/**
 * x402 test fixtures (T3). Offline: the facilitator is a fetch stub, and payments are signed
 * by a THROWAWAY viem account whose key is generated in memory per test run and never
 * printed or stored. No real key, wallet or credential is involved.
 */
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { x402Client } from '@x402/core/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired } from '@x402/core/types';
import { registerExactEvmScheme } from '@x402/evm/exact/client';

export const SEPOLIA = 'eip155:84532';
export const BASE = 'eip155:8453';
export const PAY_TO = '0x000000000000000000000000000000000000aa11'; // receive-only test address
export const GATEWAY_SECRET = 'test-gateway-secret';

/** The env of a correctly configured Sepolia deployment (no CDP key: x402.org). */
export function x402Env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    X402_ENABLED: 'true',
    X402_NETWORK: SEPOLIA,
    X402_PAY_TO: PAY_TO,
    X402_PUBLIC_ORIGIN: 'https://llmexpert.test',
    V1_GATEWAY_SHARED_SECRET: GATEWAY_SECRET,
    ...overrides,
  };
}

/** A /supported answer listing exact on both networks for x402 v2. */
export function supportedBody(): Record<string, unknown> {
  return {
    kinds: [
      { x402Version: 2, scheme: 'exact', network: SEPOLIA },
      { x402Version: 2, scheme: 'exact', network: BASE },
    ],
    extensions: [],
    signers: {},
  };
}

export interface FetchCall { url: string; method: string; headers: Record<string, string>; body?: unknown }

/**
 * Replaces global fetch: /supported answers supportedBody(), anything else fails the test
 * loudly (no verify or settle is ever expected in P2's middleware). Returns the call log.
 */
export function stubFacilitatorFetch(handlers: Record<string, (call: FetchCall) => { status: number; body: unknown; headers?: Record<string, string> }> = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  const stub = async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const url = String(input);
    const call: FetchCall = { url, method: init?.method ?? 'GET', headers: { ...(init?.headers ?? {}) }, body: init?.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const path = url.split('/').pop() ?? '';
    const handler = handlers[path] ?? (path === 'supported' ? () => ({ status: 200, body: supportedBody() }) : undefined);
    if (!handler) throw new Error(`unexpected outbound call in a test: ${call.method} ${url}`);
    const { status, body, headers } = handler(call);
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { 'content-type': 'application/json', ...(headers ?? {}) } });
  };
  (globalThis as { fetch: unknown }).fetch = stub;
  return calls;
}

/** A real v2 payment for the first accepted requirement, signed by a throwaway account. */
export async function signedPayment(paymentRequired: PaymentRequired): Promise<{ payload: PaymentPayload; header: string; payer: string }> {
  const account = privateKeyToAccount(generatePrivateKey());
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  const payload = await client.createPaymentPayload(paymentRequired);
  return { payload, header: encodePaymentSignatureHeader(payload), payer: account.address };
}

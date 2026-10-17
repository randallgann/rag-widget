import { createPublicClient, domainSeparator, http, parseAbi } from 'viem';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { X402Config, x402Problem } from '../../config/x402';
import { createFacilitatorClient } from './facilitatorClient';
import { classifyVerify, sensitiveValues } from './x402Outcomes';

/**
 * The x402 readiness probe (T3-P2; run by the lead/owner before a live check, never by the
 * rig or a test): scripts/x402/facilitator-probe.ts is the CLI. Moves no money. Prints
 * categories only: never a header, the JWT, the key id, the secret or a raw body.
 *
 *   0. The USDC EIP-712 domain the 402 names matches the token's own DOMAIN_SEPARATOR on
 *      chain (one read-only eth_call). --domain-only stops here and needs no keys.
 *   1. The facilitator's /supported lists `exact` on X402_NETWORK for x402 v2.
 *   2. An unpaid verify (all-zero signature, a throwaway payer that is NEVER pay_to: CDP
 *      refuses a self-send before it looks at the signature, so that answer would test
 *      nothing) gets an explicit invalid answer: HTTP 400 on CDP and 200 on x402.org both
 *      pass. The requirement carries extra.quote_id, so this also shows the facilitator
 *      accepts that key.
 */

const DOMAIN_SEPARATOR_ABI = parseAbi(['function DOMAIN_SEPARATOR() view returns (bytes32)']);
const PROBE_PAYERS = ['0x000000000000000000000000000000000000b0b0', '0x000000000000000000000000000000000000b0b1'] as const;

export type ProbeStep = 'config' | 'domain' | 'supported' | 'verify';

export interface ProbeResult {
  ok: boolean;
  /** One line per step; categories and public values only. */
  lines: string[];
  failedAt?: ProbeStep;
}

export interface ProbeDeps {
  readDomainSeparator?: (rpcUrl: string, asset: `0x${string}`) => Promise<string>;
}

async function chainDomainSeparator(rpcUrl: string, asset: `0x${string}`): Promise<string> {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 15_000 }) });
  return client.readContract({ address: asset, abi: DOMAIN_SEPARATOR_ABI, functionName: 'DOMAIN_SEPARATOR' });
}

/** The domain separator the 402's extra.name/version produce for this network's USDC. */
export function expectedDomainSeparator(config: X402Config): string {
  const info = config.networkInfo!;
  return domainSeparator({
    domain: { name: info.eip712.name, version: info.eip712.version, chainId: info.chainId, verifyingContract: info.asset as `0x${string}` },
  });
}

/** The unpaid verify request: well-formed v2, zero signature, payer != payTo. */
export function probePayment(config: X402Config, nowSeconds: number): { payload: PaymentPayload; requirements: PaymentRequirements } {
  const info = config.networkInfo!;
  const payTo = config.payTo!;
  const from = PROBE_PAYERS.find(a => a.toLowerCase() !== payTo.toLowerCase())!;
  const requirements: PaymentRequirements = {
    scheme: 'exact',
    network: config.network as `${string}:${string}`,
    amount: '10000',
    asset: info.asset,
    payTo,
    maxTimeoutSeconds: config.maxTimeoutSeconds,
    extra: { name: info.eip712.name, version: info.eip712.version, quote_id: 'qt_probe' },
  };
  const payload = {
    x402Version: 2,
    resource: { url: `${config.publicOrigin}/v1/transcribe`, description: 'probe', mimeType: 'application/json' },
    accepted: requirements,
    payload: {
      signature: `0x${'00'.repeat(65)}`,
      authorization: {
        from, to: payTo, value: requirements.amount,
        validAfter: '0', validBefore: String(nowSeconds + config.maxTimeoutSeconds), nonce: `0x${'00'.repeat(32)}`,
      },
    },
  } as unknown as PaymentPayload;
  return { payload, requirements };
}

export async function runFacilitatorProbe(config: X402Config, opts: { domainOnly?: boolean; rpcUrl?: string } = {}, deps: ProbeDeps = {}): Promise<ProbeResult> {
  const lines: string[] = [];
  const fail = (step: ProbeStep, line: string): ProbeResult => ({ ok: false, lines: [...lines, `FAIL ${line}`], failedAt: step });
  const info = config.networkInfo;
  if (!info) return fail('config', 'X402_NETWORK must be eip155:84532 or eip155:8453');
  lines.push(`network ${info.network}, facilitator ${config.facilitatorUrl ?? '(none)'}, auth ${config.cdp ? 'cdp-jwt' : 'none'}`);

  // 0. On-chain domain check.
  const rpcUrl = opts.rpcUrl || info.defaultRpcUrl;
  let onChain: string;
  try {
    onChain = await (deps.readDomainSeparator ?? chainDomainSeparator)(rpcUrl, info.asset as `0x${string}`);
  } catch {
    return fail('domain', `could not read DOMAIN_SEPARATOR on ${info.network} (rpc failed); the domain is unconfirmed`);
  }
  const expected = expectedDomainSeparator(config);
  if (onChain.toLowerCase() !== expected.toLowerCase()) {
    return fail('domain', `domain mismatch: "${info.eip712.name}" v${info.eip712.version} hashes to ${expected}, chain says ${onChain}`);
  }
  lines.push(`usdc domain "${info.eip712.name}" v${info.eip712.version}: matches chain ${onChain}`);
  if (opts.domainOnly) return { ok: true, lines: [...lines, 'PASS domain matches chain (--domain-only)'] };

  const problem = x402Problem(config);
  if (problem) return fail('config', `x402 is not configured: ${problem.text}`);
  const client = createFacilitatorClient(config);

  // 1. /supported
  let listed = false;
  try {
    const supported = await client.getSupported();
    listed = supported.kinds.some(k => k.x402Version === 2 && k.scheme === 'exact' && k.network === info.network);
  } catch (thrown) {
    const v = classifyVerify({ thrown }, sensitiveValues(null));
    return fail('supported', `supported did not answer (${v.answer}: ${v.reason})`);
  }
  if (!listed) return fail('supported', `exact on ${info.network} for x402 v2 is NOT listed`);
  lines.push(`supported: exact on ${info.network} for x402 v2 is listed`);

  // 2. Unpaid verify.
  const { payload, requirements } = probePayment(config, Math.floor(Date.now() / 1000));
  let outcome: { result: unknown } | { thrown: unknown };
  try {
    outcome = { result: await client.verify(payload, requirements) };
  } catch (thrown) {
    outcome = { thrown };
  }
  const v = classifyVerify(outcome, sensitiveValues(payload));
  lines.push(`verify: http ${v.httpStatus ?? 'none'}, answer ${v.answer}, concern ${v.concern ?? 'none'}, reason kind ${v.reasonKind ?? 'none'}, reverted ${v.reverted ?? false}, reason ${v.reason ?? '(none)'}`);
  if (v.isValid) return fail('verify', 'verify accepted a zero signature');
  if (v.answer !== 'invalid') return fail('verify', `verify did not give an explicit invalid answer (${v.answer})`);
  if (v.concern) return fail('verify', `verify named an operational problem (${v.concern}), not a payment problem`);
  if (v.reasonKind === 'self-send') return fail('verify', "verify refused a self-send: the probe's payer equals pay_to");
  return { ok: true, lines: [...lines, 'PASS domain matches chain, exact is listed, unpaid verify gave an explicit invalid answer'] };
}

/**
 * x402 rail configuration (T3). Read from the environment on every call so a test (or a
 * config reload) never sees a stale value; nothing here is cached.
 *
 *   X402_ENABLED              'true' turns the rail on; anything else leaves it inert
 *   X402_NETWORK              eip155:84532 (Base Sepolia, default) | eip155:8453 (Base)
 *   X402_PAY_TO               the receive-only address payments go to (public)
 *   X402_FACILITATOR_URL      default by network (x402.org on Sepolia, CDP on Base)
 *   X402_PUBLIC_ORIGIN        e.g. https://llmexpert.io — resource.url is this + the path the
 *                             agent hit; never derived from request headers
 *   X402_MAX_TIMEOUT_SECONDS  signing-to-settlement window (default 120, ruling R7)
 *   CDP_API_KEY_ID / CDP_API_KEY_SECRET
 *                             the CDP facilitator key (k8s Secret x402-cdp). Read here and
 *                             handed to the JWT signer only: never logged, never echoed, never
 *                             part of a problem text.
 */

export interface X402NetworkInfo {
  network: string;
  chainId: number;
  /** USDC contract. */
  asset: string;
  /** The token's own EIP-712 domain; checked on chain by scripts/x402/facilitator-probe.ts. */
  eip712: { name: string; version: string };
  defaultFacilitatorUrl: string;
  defaultRpcUrl: string;
  /** False on testnets: nothing received there is money. */
  money: boolean;
}

/** USDC on the two supported networks (same table as pineywoodsweb's on-chain-verified one). */
export const X402_NETWORKS: Record<string, X402NetworkInfo> = {
  'eip155:84532': {
    network: 'eip155:84532',
    chainId: 84532,
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    eip712: { name: 'USDC', version: '2' },
    defaultFacilitatorUrl: 'https://x402.org/facilitator',
    defaultRpcUrl: 'https://sepolia.base.org',
    money: false,
  },
  'eip155:8453': {
    network: 'eip155:8453',
    chainId: 8453,
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    eip712: { name: 'USD Coin', version: '2' },
    defaultFacilitatorUrl: 'https://api.cdp.coinbase.com/platform/v2/x402',
    defaultRpcUrl: 'https://mainnet.base.org',
    money: true,
  },
};

export const DEFAULT_X402_NETWORK = 'eip155:84532';
const CDP_HOST = 'api.cdp.coinbase.com';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface CdpCredentials {
  apiKeyId: string;
  apiKeySecret: string;
}

export interface X402Config {
  enabled: boolean;
  network: string;
  networkInfo: X402NetworkInfo | null;
  payTo: string | null;
  facilitatorUrl: string | null;
  publicOrigin: string | null;
  maxTimeoutSeconds: number;
  cdp: CdpCredentials | null;
  /** Exactly one of the two CDP variables is set. */
  cdpHalfConfigured: boolean;
}

export type X402ProblemCode =
  | 'bad-network'
  | 'no-pay-to'
  | 'no-facilitator-url'
  | 'auth-misconfigured'
  | 'no-public-origin';

function trimmed(value: string | undefined): string {
  return (value ?? '').trim();
}

/** An https origin (http only for localhost), without a path; null otherwise. */
function originOf(raw: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function facilitatorUrlOf(raw: string, info: X402NetworkInfo | null): string | null {
  const value = raw || info?.defaultFacilitatorUrl || '';
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    return value.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function x402Config(env: NodeJS.ProcessEnv = process.env): X402Config {
  const network = trimmed(env.X402_NETWORK) || DEFAULT_X402_NETWORK;
  const networkInfo = X402_NETWORKS[network] ?? null;
  const payTo = trimmed(env.X402_PAY_TO);
  const timeout = Number(trimmed(env.X402_MAX_TIMEOUT_SECONDS));
  const keyId = trimmed(env.CDP_API_KEY_ID);
  const keySecret = (env.CDP_API_KEY_SECRET ?? '').trim();
  return {
    enabled: trimmed(env.X402_ENABLED) === 'true',
    network,
    networkInfo,
    payTo: ADDRESS.test(payTo) ? payTo : null,
    facilitatorUrl: facilitatorUrlOf(trimmed(env.X402_FACILITATOR_URL), networkInfo),
    publicOrigin: originOf(trimmed(env.X402_PUBLIC_ORIGIN)),
    maxTimeoutSeconds: Number.isInteger(timeout) && timeout >= 10 && timeout <= 600 ? timeout : 120,
    cdp: keyId && keySecret ? { apiKeyId: keyId, apiKeySecret: keySecret } : null,
    cdpHalfConfigured: !!keyId !== !!keySecret,
  };
}

/**
 * Why this deployment cannot take an x402 payment, or null when it can. The text is fixed
 * (it reaches the 503 body and the log): it names a variable, never a value.
 */
export function x402Problem(config: X402Config = x402Config()): { code: X402ProblemCode; text: string } | null {
  if (!config.networkInfo) {
    return { code: 'bad-network', text: 'X402_NETWORK must be eip155:84532 or eip155:8453' };
  }
  if (!config.payTo) {
    return { code: 'no-pay-to', text: 'X402_PAY_TO is missing or not a 0x address' };
  }
  if (!config.facilitatorUrl) {
    return { code: 'no-facilitator-url', text: 'X402_FACILITATOR_URL is missing or not an https URL' };
  }
  if (config.cdpHalfConfigured) {
    return { code: 'auth-misconfigured', text: 'CDP_API_KEY_ID and CDP_API_KEY_SECRET must both be set, or neither' };
  }
  if (!config.cdp && new URL(config.facilitatorUrl).host === CDP_HOST) {
    return { code: 'auth-misconfigured', text: 'the CDP facilitator needs CDP_API_KEY_ID and CDP_API_KEY_SECRET' };
  }
  if (!config.publicOrigin) {
    return { code: 'no-public-origin', text: 'X402_PUBLIC_ORIGIN is missing or not an https origin' };
  }
  return null;
}

import { HTTPFacilitatorClient } from '@x402/core/server';
import { X402Config, CdpCredentials } from '../../config/x402';

/**
 * The facilitator client the x402 rail uses (T3). The SDK's HTTPFacilitatorClient does the
 * HTTP; this subclass only decides the auth headers, per call:
 *
 *   - CDP key configured: a FRESH JWT for every call, bound to that call's method, host and
 *     path (POST /verify, POST /settle, GET /supported), expiring in 120 s. Never cached, so a
 *     verify JWT is never reused for the settle that follows.
 *   - no key (x402.org on Sepolia): no auth headers.
 *
 * The SDK asks for headers once per call (createAuthHeaders(path)); overriding that method
 * signs exactly one JWT for exactly the path being called. A signing failure throws
 * FacilitatorAuthError before the SDK reaches fetch, so nothing is sent: verify maps it to
 * "auth-failed" and settle to "refused" (x402Outcomes). The SDK's error text can quote its
 * input, so it is dropped; the key id, secret and JWT never reach a message or a log.
 */

export class FacilitatorAuthError extends Error {
  constructor() {
    super('facilitator auth failed');
    this.name = 'FacilitatorAuthError';
  }
}

/**
 * A /supported failure with nothing of the facilitator's answer in it. The SDK builds its
 * getSupported error from the raw response body, and its initialize() console.warns that
 * error, so the client replaces it before the SDK sees it (review finding, T3-P2).
 */
export class FacilitatorSupportedError extends Error {
  readonly status: number | null;

  constructor(status: number | null) {
    super(status ? `Facilitator getSupported failed (${status})` : 'Facilitator getSupported failed');
    this.name = 'FacilitatorSupportedError';
    this.status = status;
  }
}

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** The same failure kind, with a fixed message: never the facilitator's text. */
function sanitizedSupportedError(thrown: unknown): Error {
  const name = (thrown as { name?: unknown } | null)?.name;
  const message = (thrown as { message?: unknown } | null)?.message;
  if (thrown instanceof FacilitatorAuthError) return thrown;
  if (name === 'FacilitatorTimeoutError') return named('FacilitatorTimeoutError', 'Facilitator supported request timed out');
  if (name === 'FacilitatorResponseError') return named('FacilitatorResponseError', 'Facilitator supported returned an unreadable answer');
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'TypeError') return named(name, 'Facilitator supported unreachable');
  const status = typeof message === 'string' ? /^Facilitator getSupported failed \((\d{3})\)/.exec(message) : null;
  return new FacilitatorSupportedError(status ? Number(status[1]) : null);
}

const PATH_METHODS: Record<string, 'GET' | 'POST'> = { verify: 'POST', settle: 'POST', supported: 'GET' };
const FACILITATOR_TIMEOUT_MS = 30_000;
const JWT_TTL_SECONDS = 120;

export class X402FacilitatorClient extends HTTPFacilitatorClient {
  private readonly cdp: CdpCredentials | null;
  private readonly base: URL;

  constructor(url: string, cdp: CdpCredentials | null) {
    // createAuthHeaders is passed only so the SDK asks for headers at all; the override
    // below answers instead of it.
    super({ url, timeoutMs: FACILITATOR_TIMEOUT_MS, createAuthHeaders: cdp ? async () => ({}) : undefined });
    this.cdp = cdp;
    this.base = new URL(this.url);
  }

  /** The SDK's getSupported (its 429 retries included), with a sanitized error. */
  override async getSupported(): ReturnType<HTTPFacilitatorClient['getSupported']> {
    try {
      return await super.getSupported();
    } catch (thrown) {
      throw sanitizedSupportedError(thrown);
    }
  }

  override async createAuthHeaders(path: string): Promise<{ headers: Record<string, string> }> {
    const method = PATH_METHODS[path];
    if (!this.cdp || !method) {
      return { headers: {} };
    }
    let jwt: string;
    try {
      // Lazy: @coinbase/cdp-sdk/auth pulls in an ESM-only dependency (jose 6), loaded only
      // when a CDP key is configured (Node 22 require()s it; nothing else needs it).
      const { generateJwt } = await import('@coinbase/cdp-sdk/auth');
      jwt = await generateJwt({
        apiKeyId: this.cdp.apiKeyId,
        apiKeySecret: this.cdp.apiKeySecret,
        requestMethod: method,
        requestHost: this.base.host,
        requestPath: `${this.base.pathname.replace(/\/+$/, '')}/${path}`,
        expiresIn: JWT_TTL_SECONDS,
      });
    } catch {
      throw new FacilitatorAuthError();
    }
    return { headers: { Authorization: `Bearer ${jwt}` } };
  }
}

/** A client for the configured facilitator. The caller has already checked x402Problem. */
export function createFacilitatorClient(config: X402Config): X402FacilitatorClient {
  if (!config.facilitatorUrl) {
    throw new Error('x402 facilitator URL is not configured');
  }
  return new X402FacilitatorClient(config.facilitatorUrl, config.cdp);
}

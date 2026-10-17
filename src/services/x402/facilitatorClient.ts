import { HTTPFacilitatorClient } from '@x402/core/server';
import {
  FacilitatorResponseError,
  FacilitatorTimeoutError,
  SettleError,
  VerifyError,
} from '@x402/core/types';
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';
import { X402Config, CdpCredentials } from '../../config/x402';

/**
 * The facilitator client the x402 rail uses (T3), a subclass of the SDK's
 * HTTPFacilitatorClient. It owns three things the SDK would otherwise do differently:
 *
 *   - verify / settle transport: the SDK's own logs response-header diagnostics verbatim, so
 *     these two calls are made here, header-blind (see verify below);
 *   - getSupported errors: rethrown with fixed text, since the SDK's initialize() logs them;
 *   - the auth headers, per call:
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

type Fields = Record<string, unknown>;

function isFields(v: unknown): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function optionalString(v: unknown): boolean {
  return v === undefined || v === null || typeof v === 'string';
}

function optionalRecord(v: unknown): boolean {
  return v === undefined || v === null || isFields(v);
}

/** The SDK's verifyResponseSchema, by hand (null -> undefined, as its transforms do). */
function parseVerify(data: unknown): VerifyResponse | null {
  if (!isFields(data) || typeof data.isValid !== 'boolean') return null;
  if (![data.invalidReason, data.invalidMessage, data.payer].every(optionalString)) return null;
  if (![data.extensions, data.extra].every(optionalRecord)) return null;
  return {
    isValid: data.isValid,
    invalidReason: (data.invalidReason ?? undefined) as string | undefined,
    invalidMessage: (data.invalidMessage ?? undefined) as string | undefined,
    payer: (data.payer ?? undefined) as string | undefined,
    extensions: (data.extensions ?? undefined) as Fields | undefined,
    extra: (data.extra ?? undefined) as Fields | undefined,
  } as VerifyResponse;
}

/** The SDK's settleResponseSchema, by hand. */
function parseSettle(data: unknown): SettleResponse | null {
  if (!isFields(data) || typeof data.success !== 'boolean') return null;
  if (typeof data.transaction !== 'string' || typeof data.network !== 'string') return null;
  if (![data.errorReason, data.errorMessage, data.payer, data.amount].every(optionalString)) return null;
  if (![data.extensions, data.extra].every(optionalRecord)) return null;
  return {
    success: data.success,
    errorReason: (data.errorReason ?? undefined) as string | undefined,
    errorMessage: (data.errorMessage ?? undefined) as string | undefined,
    payer: (data.payer ?? undefined) as string | undefined,
    transaction: data.transaction,
    network: data.network,
    amount: (data.amount ?? undefined) as string | undefined,
    extensions: (data.extensions ?? undefined) as Fields | undefined,
    extra: (data.extra ?? undefined) as Fields | undefined,
  } as SettleResponse;
}

function isAbortOrTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 10 && isFields(current); depth++) {
    const name = current.name;
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    current = current.cause;
  }
  return false;
}

/** BigInt-safe JSON copy, as the SDK sends it. */
function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
const FACILITATOR_TIMEOUT_MS = 30_000;
const JWT_TTL_SECONDS = 120;

export class X402FacilitatorClient extends HTTPFacilitatorClient {
  private readonly cdp: CdpCredentials | null;
  private readonly base: URL;

  constructor(url: string, cdp: CdpCredentials | null, timeoutMs: number = FACILITATOR_TIMEOUT_MS) {
    // createAuthHeaders is passed only so the SDK asks for headers at all (getSupported); the
    // override below answers instead of it.
    super({ url, timeoutMs, createAuthHeaders: cdp ? async () => ({}) : undefined });
    this.cdp = cdp;
    this.base = new URL(this.url);
  }

  /**
   * POST /verify and /settle, replacing the SDK's own (review finding, T3-P2): the SDK
   * console.logs fields of an EXTENSION-RESPONSES response header on every successful call,
   * values unsanitized, whether or not any extension was requested. This transport never
   * reads response headers at all. Everything else matches the SDK: the request body, auth
   * per call, the deadline covering the body read (FacilitatorTimeoutError), a non-2xx JSON
   * body carrying isValid / success -> VerifyError / SettleError(status, body) (except a
   * retryable settlement_pending, returned as a result: see post), a 2xx that is
   * not JSON or fails the response schema -> FacilitatorResponseError. A non-2xx without that
   * body throws "Facilitator <op> failed (<status>)" WITHOUT the SDK's excerpt of the raw
   * text, so no facilitator text rides along in an error message either.
   */
  override async verify(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<VerifyResponse> {
    return this.post('verify', paymentPayload, paymentRequirements, parseVerify);
  }

  override async settle(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<SettleResponse> {
    return this.post('settle', paymentPayload, paymentRequirements, parseSettle);
  }

  private async post<T>(
    operation: 'verify' | 'settle',
    paymentPayload: PaymentPayload,
    paymentRequirements: PaymentRequirements,
    parse: (data: unknown) => T | null
  ): Promise<T> {
    // Signing (FacilitatorAuthError) happens before the deadline and before any fetch.
    const { headers: authHeaders } = await this.createAuthHeaders(operation);
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await fetch(`${this.url}/${operation}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        redirect: 'follow',
        body: JSON.stringify({
          x402Version: paymentPayload.x402Version,
          paymentPayload: jsonSafe(paymentPayload),
          paymentRequirements: jsonSafe(paymentRequirements),
        }),
        signal,
      });
      const text = await response.text();
      let data: unknown;
      let isJson = true;
      try {
        data = JSON.parse(text);
      } catch {
        isJson = false;
      }
      if (!response.ok) {
        if (isJson && isFields(data)) {
          if (operation === 'verify' && 'isValid' in data) throw new VerifyError(response.status, data as never);
          if (operation === 'settle' && 'success' in data) {
            // settlement_pending naming a broadcast transaction (CDP answers it as HTTP 500) is
            // handed back as a RESULT, not thrown. The resource server's own retry checks a
            // thrown SettleError by instanceof against its bundle-private class, which ours
            // can never satisfy; its result-path check (!success, settlement_pending,
            // transaction) does apply, so the SDK keeps its one retry and no second retry
            // layer exists here. A second pending is returned to classifySettle -> unknown.
            const pending = parseSettle(data);
            if (pending && pending.success === false && pending.errorReason === 'settlement_pending' && pending.transaction) {
              return pending as unknown as T;
            }
            throw new SettleError(response.status, data as never);
          }
        }
        throw new Error(`Facilitator ${operation} failed (${response.status})`);
      }
      if (!isJson) throw new FacilitatorResponseError(`Facilitator ${operation} returned invalid JSON`);
      const parsed = parse(data);
      if (!parsed) throw new FacilitatorResponseError(`Facilitator ${operation} returned invalid data`);
      return parsed;
    } catch (error) {
      if (signal.aborted && isAbortOrTimeout(error)) {
        throw new FacilitatorTimeoutError(operation, this.timeoutMs);
      }
      throw error;
    }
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

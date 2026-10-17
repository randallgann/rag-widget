import { logger } from '../../config/logger';

/**
 * What a facilitator answer means, and what of it may be repeated (T3). Ported from the
 * pineywoodsweb rail (cortex/stack/x402-agent-rail.md, apps/web/lib/x402.ts), which is live
 * against CDP; its facts are the named cases in the tests. Pure functions, no I/O except
 * logPaymentFailure's one log line.
 *
 * The SDK (@x402/core HTTPFacilitatorClient) reports a facilitator answer as:
 *   - a 2xx parsed body                          -> the result object
 *   - a non-2xx JSON body with isValid / success  -> thrown VerifyError / SettleError
 *                                                   (statusCode + the body's fields)
 *   - a non-2xx non-JSON body                     -> thrown Error "Facilitator <op> failed (<status>): ..."
 *   - a 2xx body that is not JSON or fails its schema -> thrown FacilitatorResponseError
 *   - no answer within the timeout                -> thrown FacilitatorTimeoutError
 *   - no connection                               -> thrown TypeError / AbortError
 * so classification works from { result } | { thrown }. Error messages can quote the
 * facilitator's raw text: they are read only to derive a status or a category, never passed on.
 */

export type VerifyAnswer = 'valid' | 'invalid' | 'malformed' | 'rejected' | 'unreachable' | 'auth-failed';
export type VerifyConcern = 'no-facilitator' | 'unsupported' | 'auth' | 'internal';
export type ReasonKind = 'self-send' | 'signature' | 'funds' | 'recipient' | 'amount' | 'authorization' | 'other';

export type FacilitatorOutcome<T> = { result: T } | { thrown: unknown };

export interface VerifyClassification {
  isValid: boolean;
  answer: VerifyAnswer;
  /** Public, redacted: a short facilitator code or fixed text. */
  reason: string | null;
  httpStatus: number | null;
  /** The payer the facilitator recovered (address only). */
  payer?: string;
  reasonKind?: ReasonKind | null;
  concern?: VerifyConcern | null;
  reverted?: boolean;
}

export type SettleClassification =
  | { kind: 'settled'; transaction: string; network: string | null; payer: string | null; httpStatus: number | null }
  | { kind: 'refused'; reason: string; httpStatus: number | null; concern: VerifyConcern | null; reverted: boolean }
  | { kind: 'unknown'; reason: string; httpStatus: number | null; transaction: string | null; network: string | null };

const CONCERNS: [VerifyConcern, RegExp][] = [
  ['no-facilitator', /no facilitator|facilitator not (registered|found|configured)/i],
  ['unsupported', /unsupported|not supported|invalid[_ ]?(network|scheme)|unknown[_ ]?(network|scheme)|network[_ ]?mismatch/i],
  ['auth', /unauthori[sz]ed|forbidden|authenticat|credential|api[_ -]?key|\bjwt\b|\btoken\b|permission|access denied/i],
  ['internal', /unexpected[_ ]?error|internal|server error|unavailable|timed? ?out|try again|rate limit/i],
];

const REASON_KINDS: [ReasonKind, RegExp][] = [
  ['self-send', /self[_ -]?send/i],
  ['signature', /signature/i],
  ['funds', /insufficient|balance|funds/i],
  ['recipient', /recipient|pay[_ -]?to/i],
  ['amount', /amount|value/i],
  ['authorization', /authori[sz]ation|valid[_ -]?(before|after)|expired|nonce/i],
];

/** 400, 402 and 422 are how facilitators reject a bad payload; other statuses are on them. */
const BUYER_STATUSES = new Set([400, 402, 422]);
const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,80}$/;
/** An EVM transaction hash: exactly 32 bytes. Anything else cannot prove (or reconcile) a settlement. */
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const NETWORK_ID = /^[a-z0-9]{1,16}:[A-Za-z0-9-]{1,40}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SETTLEMENT_PENDING = 'settlement_pending';

type Fields = Record<string, unknown>;

function isPlainObject(v: unknown): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function errorName(thrown: unknown): string {
  const name = (thrown as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : '';
}

/** The status in "Facilitator verify failed (400): ...", or null. */
function statusFromMessage(thrown: unknown): number | null {
  const message = (thrown as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return null;
  const match = /^Facilitator (?:verify|settle|getSupported) failed \((\d{3})\)/.exec(message);
  return match ? Number(match[1]) : null;
}

function isUnreachable(thrown: unknown): boolean {
  const name = errorName(thrown);
  return name === 'FacilitatorTimeoutError' || name === 'AbortError' || name === 'TimeoutError' || name === 'TypeError';
}

/**
 * Thrown before any request reached the facilitator: the JWT could not be signed, or the
 * resource server could not initialize (its /supported failed), so this call sent nothing.
 */
function sentNothing(thrown: unknown): boolean {
  const name = errorName(thrown);
  return name === 'FacilitatorAuthError' || name === 'X402UnavailableError';
}

/** The facilitator's raw diagnostic fields, joined. Read only to derive a category or a flag. */
function rawDiagnostics(body: Fields | null): string {
  if (!body) return '';
  return ['invalidReason', 'invalidMessage', 'error', 'errorReason', 'errorMessage', 'message']
    .map(k => body[k])
    .filter((v): v is string => typeof v === 'string')
    .join(' | ');
}

function concernOf(body: Fields | null): VerifyConcern | null {
  const text = rawDiagnostics(body);
  for (const [concern, re] of CONCERNS) if (re.test(text)) return concern;
  return null;
}

function revertedOf(body: Fields | null): boolean {
  return /execution reverted|contract call failed|\brevert(ed)?\b/i.test(rawDiagnostics(body));
}

function reasonKindOf(raw: unknown): ReasonKind | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  for (const [kind, re] of REASON_KINDS) if (re.test(raw)) return kind;
  return 'other';
}

/**
 * Every value this request must never repeat, lower-cased: the CDP key id and secret (and
 * the secret without its PEM armour), the payment signature and every authorization field
 * except the nonce, plus anything the caller adds (a JWT it sent, the payment header).
 */
export function sensitiveValues(paymentPayload: unknown, extra: string[] = [], env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const k of ['CDP_API_KEY_ID', 'CDP_API_KEY_SECRET']) {
    const v = env[k];
    if (v) out.push(v);
  }
  const pem = env.CDP_API_KEY_SECRET?.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (pem) out.push(pem);
  for (const v of extra) out.push(v, ...v.split('.'));
  const inner = (paymentPayload as { payload?: { signature?: unknown; authorization?: Fields } } | null)?.payload;
  if (typeof inner?.signature === 'string') out.push(inner.signature);
  for (const [k, v] of Object.entries(inner?.authorization ?? {})) {
    if (k !== 'nonce' && typeof v === 'string') out.push(v);
  }
  return out.filter(v => v.length >= 4).map(v => v.toLowerCase());
}

/**
 * Only a short machine code passes (facilitators send codes like
 * `invalid_exact_evm_insufficient_balance`), and only if it carries none of the sensitive
 * values, no deny word and nothing that looks like encoded JSON (a JWT part starts eyJ).
 * Fails safe on purpose: a code that is a substring of a secret is withheld too.
 */
export function safeCode(value: unknown, sensitive: string[]): string | null {
  if (typeof value !== 'string' || !SAFE_CODE.test(value)) return null;
  const lower = value.toLowerCase();
  if (/bearer|signature|authorization|secret|token|password|jwt|kid/.test(lower)) return null;
  if (lower.startsWith('eyj')) return null;
  return sensitive.some(v => lower.includes(v) || v.includes(lower)) ? null : value;
}

function reasonOf(status: number | null, body: Fields | null, sensitive: string[]): string {
  const code = body && (safeCode(body.error, sensitive) || safeCode(body.invalidReason, sensitive) || safeCode(body.errorReason, sensitive));
  return `facilitator ${status ?? 'answer'}: ${code || (body ? 'error detail withheld' : 'unreadable response')}`;
}

function unreachableReason(thrown: unknown): string {
  const name = errorName(thrown);
  return `facilitator unreachable: ${/^[A-Za-z]{1,40}$/.test(name) ? name : 'Error'}`;
}

/** The body fields an SDK VerifyError / SettleError carries, or null for any other throw. */
function errorBody(thrown: unknown): Fields | null {
  const name = errorName(thrown);
  if ((name !== 'VerifyError' && name !== 'SettleError') || !isPlainObject(thrown)) return null;
  const t = thrown as Fields;
  return {
    isValid: name === 'VerifyError' ? false : undefined,
    success: name === 'SettleError' ? false : undefined,
    invalidReason: t.invalidReason,
    invalidMessage: t.invalidMessage,
    errorReason: t.errorReason,
    errorMessage: t.errorMessage,
    payer: t.payer,
    transaction: t.transaction,
    network: t.network,
  };
}

function statusOf(thrown: unknown): number | null {
  const code = (thrown as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : statusFromMessage(thrown);
}

export function classifyVerify(outcome: FacilitatorOutcome<unknown>, sensitive: string[] = sensitiveValues(null)): VerifyClassification {
  if ('thrown' in outcome) {
    const thrown = outcome.thrown;
    if (errorName(thrown) === 'FacilitatorAuthError') {
      return { isValid: false, answer: 'auth-failed', reason: 'facilitator auth failed', httpStatus: null };
    }
    if (errorName(thrown) === 'X402UnavailableError') {
      return { isValid: false, answer: 'unreachable', reason: 'facilitator unreachable: supported', httpStatus: null };
    }
    if (isUnreachable(thrown)) {
      // Nothing can move before settle, so an unreachable facilitator is a plain "did not verify".
      return { isValid: false, answer: 'unreachable', reason: unreachableReason(thrown), httpStatus: null };
    }
    if (errorName(thrown) === 'FacilitatorResponseError') {
      return { isValid: false, answer: 'malformed', reason: 'facilitator answer: unreadable response', httpStatus: null };
    }
    const status = statusOf(thrown);
    const body = errorBody(thrown);
    const payer = typeof body?.payer === 'string' && ADDRESS.test(body.payer) ? body.payer : undefined;
    const explicit = body?.isValid === false && typeof body.invalidReason === 'string' && body.invalidReason.trim() !== '';
    // CDP answers an invalid payment with HTTP 400 and an explicit isValid:false body, so that
    // shape on a buyer status (400, 402, 422) is "invalid". 401/403/404/429/5xx stay "rejected".
    const answer: VerifyAnswer = explicit && status !== null && BUYER_STATUSES.has(status) ? 'invalid' : 'rejected';
    return {
      isValid: false,
      answer,
      reason: reasonOf(status, body, sensitive),
      httpStatus: status,
      payer,
      concern: concernOf(body),
      reasonKind: answer === 'invalid' ? reasonKindOf(body?.invalidReason) : null,
      reverted: revertedOf(body),
    };
  }
  const body = isPlainObject(outcome.result) ? outcome.result : null;
  const payer = typeof body?.payer === 'string' && ADDRESS.test(body.payer) ? body.payer : undefined;
  if (body?.isValid === true) {
    return { isValid: true, answer: 'valid', reason: null, httpStatus: 200, payer };
  }
  const explicit = body?.isValid === false && typeof body.invalidReason === 'string' && body.invalidReason.trim() !== '';
  return {
    isValid: false,
    answer: explicit ? 'invalid' : 'malformed',
    reason: safeCode(body?.invalidReason, sensitive) ?? reasonOf(200, body, sensitive),
    httpStatus: 200,
    payer,
    concern: concernOf(body),
    reasonKind: explicit ? reasonKindOf(body?.invalidReason) : null,
    reverted: revertedOf(body),
  };
}

/**
 * Only an explicit answer is definitive. 2xx `success: true` is settled; 2xx `success: false`
 * with no transaction is refused, as is a 4xx (not 408) with no transaction. Everything else
 * (5xx, 408, settlement_pending, a timeout, no connection, an unreadable 2xx, any answer naming
 * a transaction) is unknown: money may have moved, so the buyer must never be told 402.
 */
export function classifySettle(outcome: FacilitatorOutcome<unknown>, sensitive: string[] = sensitiveValues(null)): SettleClassification {
  if ('thrown' in outcome) {
    const thrown = outcome.thrown;
    if (sentNothing(thrown)) {
      // Nothing was sent, so no money can have moved.
      const reason = errorName(thrown) === 'FacilitatorAuthError' ? 'facilitator auth failed' : 'facilitator unreachable: supported';
      return { kind: 'refused', reason, httpStatus: null, concern: null, reverted: false };
    }
    if (isUnreachable(thrown) || errorName(thrown) === 'FacilitatorResponseError') {
      return { kind: 'unknown', reason: isUnreachable(thrown) ? unreachableReason(thrown) : 'facilitator answer: unreadable response', httpStatus: null, transaction: null, network: null };
    }
    const status = statusOf(thrown);
    const body = errorBody(thrown);
    return settleFromBody(status, body, sensitive, false);
  }
  const body = isPlainObject(outcome.result) ? outcome.result : null;
  return settleFromBody(200, body, sensitive, true);
}

function settleFromBody(status: number | null, body: Fields | null, sensitive: string[], ok: boolean): SettleClassification {
  const named = typeof body?.transaction === 'string' && body.transaction !== '';
  const transaction = named && TX_HASH.test(body!.transaction as string) ? (body!.transaction as string) : null;
  const network = typeof body?.network === 'string' && NETWORK_ID.test(body.network) ? body.network : null;
  const reason = reasonOf(status, body, sensitive);
  const unknown: SettleClassification = { kind: 'unknown', reason, httpStatus: status, transaction, network };
  if (status === null || status >= 500 || status === 408) return unknown;
  if (body?.errorReason === SETTLEMENT_PENDING) return unknown;
  if (ok && body?.success === true) {
    if (!transaction) return unknown; // "settled" without a well-formed hash cannot be reconciled
    const payer = typeof body.payer === 'string' && ADDRESS.test(body.payer) ? body.payer : null;
    return { kind: 'settled', transaction, network, payer, httpStatus: status };
  }
  if (named) return unknown;
  if (body?.success === false) return { kind: 'refused', reason, httpStatus: status, concern: concernOf(body), reverted: revertedOf(body) };
  if (ok) return unknown;
  return { kind: 'refused', reason, httpStatus: status, concern: concernOf(body), reverted: revertedOf(body) };
}

/** The EIP-3009 authorization nonce from a payment payload, or null. */
export function nonceOf(paymentPayload: unknown): string | null {
  const p = paymentPayload as { payload?: { authorization?: { nonce?: unknown } } } | null;
  const nonce = p?.payload?.authorization?.nonce;
  return typeof nonce === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(nonce) ? nonce : null;
}

// ---- Failure logging ----------------------------------------------------------------------

export type FailureEvent =
  | 'x402-not-configured' | 'x402-verify-failed' | 'x402-settle-failed' | 'x402-settle-unknown'
  /** Settled, but the ledger + credit transaction failed: the money moved and is unrecorded. */
  | 'x402-ledger-failed'
  /** Settled and credited, but the job or the query failed: the money stays as wallet credit. */
  | 'x402-job-failed';
/** facilitator: theirs; buyer: the payment; config: our deployment; ours: our own failure after settle; unclear: a revert the text cannot attribute. */
export type FailureCause = 'facilitator' | 'buyer' | 'config' | 'unclear' | 'ours';
export interface FailureClass { cause: FailureCause; category: string }

export function classifyVerifyFailure(v: VerifyClassification): FailureClass {
  if (v.answer === 'unreachable') return { cause: 'facilitator', category: 'unreachable' };
  if (v.answer === 'auth-failed') return { cause: 'facilitator', category: 'auth-failed' };
  if (v.concern) return { cause: 'facilitator', category: v.concern };
  if (v.answer === 'malformed') return { cause: 'facilitator', category: 'malformed' };
  if (v.reverted) return { cause: 'unclear', category: 'simulation-reverted' };
  if (v.answer === 'rejected') {
    return v.httpStatus !== null && BUYER_STATUSES.has(v.httpStatus)
      ? { cause: 'buyer', category: 'rejected-4xx' }
      : { cause: 'facilitator', category: 'rejected-http' };
  }
  return { cause: 'buyer', category: v.reasonKind ? `invalid-${v.reasonKind}` : 'invalid' };
}

export function classifySettleRefusal(o: Extract<SettleClassification, { kind: 'refused' }>): FailureClass {
  if (o.httpStatus === null) return { cause: 'facilitator', category: o.reason.includes('auth') ? 'auth-failed' : 'unreachable' };
  if (o.concern) return { cause: 'facilitator', category: o.concern };
  if (o.reverted) return { cause: 'unclear', category: 'simulation-reverted' };
  if (o.httpStatus >= 200 && o.httpStatus < 300) return { cause: 'buyer', category: 'refused' };
  return BUYER_STATUSES.has(o.httpStatus) ? { cause: 'buyer', category: 'rejected-4xx' } : { cause: 'facilitator', category: 'rejected-http' };
}

export interface PaymentFailureLine {
  event: FailureEvent;
  cause: FailureCause;
  category: string;
  network: string | null;
  resource: string | null;
  payer?: string | null;
  payTo: string | null;
  amountAtomic: string | null;
  /** The payload the nonce is read from; only the nonce reaches the line. */
  paymentPayload?: unknown;
  httpStatus?: number | null;
  /** Already-redacted public reason (a classification's reason) or null. */
  reason?: string | null;
  transaction?: string | null;
}

/**
 * Writes exactly one JSON failure line. It takes no free text: `reason` must be a
 * classification's redacted reason, and the payload contributes only its nonce. Never the
 * payload, signature, other authorization fields, the payment header, keys or a JWT.
 */
export function logPaymentFailure(line: PaymentFailureLine): void {
  const payer = typeof line.payer === 'string' && ADDRESS.test(line.payer) ? line.payer : null;
  const reason = typeof line.reason === 'string' && line.reason.length <= 200 ? line.reason : null;
  logger.warn(JSON.stringify({
    event: line.event,
    cause: line.cause,
    category: line.category,
    network: line.network,
    resource: line.resource,
    payer,
    pay_to: line.payTo,
    amount_atomic: line.amountAtomic,
    authorization_nonce: line.paymentPayload === undefined ? null : nonceOf(line.paymentPayload),
    http_status: line.httpStatus ?? null,
    reason,
    transaction: typeof line.transaction === 'string' && TX_HASH.test(line.transaction) ? line.transaction : null,
    at: new Date().toISOString(),
  }));
}

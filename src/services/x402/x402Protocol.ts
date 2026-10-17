import { x402ResourceServer } from '@x402/core/server';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { X402Config } from '../../config/x402';
import { createFacilitatorClient } from './facilitatorClient';
import {
  classifySettle,
  classifyVerify,
  FacilitatorOutcome,
  SettleClassification,
  sensitiveValues,
  VerifyClassification,
} from './x402Outcomes';

/**
 * The x402 v2 protocol layer (T3, rulings R5/R6/R7): @x402/core's resource server with
 * @x402/evm's ExactEvmScheme for the configured network, orchestrated by our middleware (not
 * @x402/express, whose verify -> handler -> settle order cannot honour "settle fails ->
 * nothing created").
 *
 * USDC has 6 decimals, so an amount in atomic units IS an amount in USD micros: the quote's
 * price_usd_micros is the `amount` string as is, and x402 charges exactly what a keyed caller
 * is quoted.
 *
 * The resource server is a lazy singleton per (network, facilitator, key id). Its
 * initialize() fetches the facilitator's /supported once; a failed initialize is not cached,
 * so the next request tries again.
 */

export type { PaymentPayload, PaymentRequired, PaymentRequirements };

export class X402UnavailableError extends Error {
  constructor() {
    super('x402 facilitator unavailable');
    this.name = 'X402UnavailableError';
  }
}

let current: { key: string; server: Promise<x402ResourceServer> } | null = null;

function serverKey(config: X402Config): string {
  return [config.network, config.facilitatorUrl, config.cdp?.apiKeyId ?? ''].join('|');
}

/** The initialized resource server for this config; throws X402UnavailableError when /supported fails. */
export async function resourceServer(config: X402Config): Promise<x402ResourceServer> {
  const key = serverKey(config);
  if (!current || current.key !== key) {
    const server = new x402ResourceServer(createFacilitatorClient(config));
    server.register(config.network as `${string}:${string}`, new ExactEvmScheme());
    const entry = {
      key,
      server: server.initialize().then(() => server).catch(() => {
        if (current === entry) current = null;
        throw new X402UnavailableError();
      }),
    };
    current = entry;
  }
  return current.server;
}

/** For tests: forget the singleton. */
export function resetX402ProtocolForTests(): void {
  current = null;
}

export interface RequirementsInput {
  priceUsdMicros: number;
  /** Transcribe: the cached quote the payment binds to (ruling R10). Absent for a query fee. */
  quoteId?: string | null;
  quoteExpiresAt?: string | null;
}

export async function buildRequirements(input: RequirementsInput, config: X402Config): Promise<PaymentRequirements> {
  const info = config.networkInfo;
  if (!info || !config.payTo) {
    throw new Error('x402 is not configured');
  }
  if (!Number.isSafeInteger(input.priceUsdMicros) || input.priceUsdMicros <= 0) {
    throw new Error(`x402 price must be a positive whole number of USD micros, got ${input.priceUsdMicros}`);
  }
  const server = await resourceServer(config);
  const extra: Record<string, unknown> = { name: info.eip712.name, version: info.eip712.version };
  if (input.quoteId) {
    extra.quote_id = input.quoteId;
    if (input.quoteExpiresAt) extra.quote_expires_at = input.quoteExpiresAt;
  }
  const [requirements] = await server.buildPaymentRequirements({
    scheme: 'exact',
    network: config.network as `${string}:${string}`,
    payTo: config.payTo,
    price: { amount: String(input.priceUsdMicros), asset: info.asset },
    maxTimeoutSeconds: config.maxTimeoutSeconds,
    extra,
  });
  return requirements;
}

export interface PaymentRequiredAnswer {
  status: 402;
  /** base64 PaymentRequired, for the PAYMENT-REQUIRED header. */
  header: string;
  /** The same PaymentRequired object, sent as the JSON body (ruling R6). */
  body: PaymentRequired;
}

/** Bazaar catalog metadata on every 402 resource (§2e): serviceName <= 32 ASCII, <= 5 tags. */
export const DISCOVERY_SERVICE_NAME = 'llmexpert';
export const DISCOVERY_TAGS = ['transcription', 'youtube', 'rag'];

export async function paymentRequired(
  opts: { requirements: PaymentRequirements; resourceUrl: string; description: string; error?: string; discovery?: Record<string, unknown> },
  config: X402Config
): Promise<PaymentRequiredAnswer> {
  const server = await resourceServer(config);
  const body = await server.createPaymentRequiredResponse(
    [opts.requirements],
    {
      url: opts.resourceUrl, description: opts.description, mimeType: 'application/json',
      serviceName: DISCOVERY_SERVICE_NAME, tags: DISCOVERY_TAGS,
    },
    opts.error ?? 'Payment required',
    opts.discovery
  );
  return { status: 402, header: encodePaymentRequiredHeader(body), body };
}

/** A v2 PaymentPayload from a PAYMENT-SIGNATURE header, or null for anything else. */
export function decodeSignature(headerValue: string | undefined): PaymentPayload | null {
  if (typeof headerValue !== 'string' || headerValue.trim() === '' || headerValue.length > 16_384) return null;
  let decoded: unknown;
  try {
    decoded = decodePaymentSignatureHeader(headerValue.trim());
  } catch {
    return null;
  }
  const p = decoded as Partial<PaymentPayload> | null;
  if (!p || typeof p !== 'object' || p.x402Version !== 2) return null;
  if (!p.accepted || typeof p.accepted !== 'object' || !p.payload || typeof p.payload !== 'object') return null;
  return p as PaymentPayload;
}

/** The requirement the payload accepted, matched field for field against ours (P3). */
export async function findMatching(
  accepts: PaymentRequirements[],
  payload: PaymentPayload,
  config: X402Config
): Promise<PaymentRequirements | undefined> {
  const server = await resourceServer(config);
  return server.findMatchingRequirements(accepts, payload);
}

export interface VerifyAnswerWithRaw {
  outcome: FacilitatorOutcome<VerifyResponse>;
  classification: VerifyClassification;
}

export interface SettleAnswerWithRaw {
  outcome: FacilitatorOutcome<SettleResponse>;
  classification: SettleClassification;
}

/** Facilitator /verify. Never throws for a facilitator answer: the classification says what it was. */
export async function verify(
  payload: PaymentPayload,
  requirements: PaymentRequirements,
  config: X402Config,
  paymentHeader?: string
): Promise<VerifyAnswerWithRaw> {
  const sensitive = sensitiveValues(payload, paymentHeader ? [paymentHeader] : []);
  let outcome: FacilitatorOutcome<VerifyResponse>;
  try {
    const server = await resourceServer(config);
    outcome = { result: await server.verifyPayment(payload, requirements) };
  } catch (thrown) {
    outcome = { thrown };
  }
  return { outcome, classification: classifyVerify(outcome, sensitive) };
}

/**
 * Facilitator /settle (the SDK retries once on settlement_pending). Never throws for a
 * facilitator answer. P2 has no caller: signed requests are answered 501 until P3.
 */
export async function settle(
  payload: PaymentPayload,
  requirements: PaymentRequirements,
  config: X402Config,
  paymentHeader?: string
): Promise<SettleAnswerWithRaw> {
  const sensitive = sensitiveValues(payload, paymentHeader ? [paymentHeader] : []);
  let outcome: FacilitatorOutcome<SettleResponse>;
  try {
    const server = await resourceServer(config);
    outcome = { result: await server.settlePayment(payload, requirements) };
  } catch (thrown) {
    outcome = { thrown };
  }
  return { outcome, classification: classifySettle(outcome, sensitive) };
}

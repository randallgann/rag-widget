/**
 * Transcription API pricing (T1). PURE: no db, no redis, no network — only env parsing —
 * so the ingest service (P2) can compose it inside a transaction and quote without side
 * effects.
 *
 * ALL MONEY IS INTEGER USD MICROS (1 USD = 1_000_000). Env values are decimal USD strings
 * and are parsed digit-by-digit, never through a float, so no float ever leaves this module.
 *
 * Defaults are the owner's rate card of 2026-10-21 (Issue #16, docs/milestones/ISSUE_16_REPRICING.md):
 * standard $0.01/min, whisper $0.03/min, every query $0.02 flat. The public-collection query fee
 * (TC1) keeps its own knob, now equal to the private one. They replace the 2026-10-16 card
 * ($0.10 / $0.25 / $0.05). The env vars override them per deployment.
 */

export type IngestQuality = 'standard' | 'whisper';

export interface PricingConfig {
  standardUsdPerMinMicros: number;
  whisperUsdPerMinMicros: number;
  queryUsdMicros: number;
  /** A query on a public collection (TC1), whoever asks; private collections keep queryUsdMicros. */
  publicQueryUsdMicros: number;
}

export interface IngestPriceItem {
  youtubeId: string;
  durationSeconds: number | null | undefined;
  /** Already a source of the target collection: listed in the quote, charged nothing. */
  alreadyInCollection: boolean;
}

export interface IngestQuoteLine {
  youtubeId: string;
  /** Billable minutes for this video, reported even when the line is free. */
  minutes: number;
  usdMicros: number;
  free: boolean;
}

export interface IngestQuote {
  /** Sum of minutes over CHARGED lines only. */
  billedMinutes: number;
  priceUsdMicros: number;
  /** One line per distinct youtubeId, in first-seen order. */
  lines: IngestQuoteLine[];
}

export const MICROS_PER_USD = 1_000_000;

/**
 * The old wallet rate, 0.316 USD per 1,000 tokens = 316 micros per token (Issue #34). Used only to
 * convert legacy token figures: migration 020, a legacy subscription plan's tokensIncluded, and
 * the deprecated /v1/usage token fields. Nothing is charged in tokens.
 */
export const LEGACY_MICROS_PER_TOKEN = 316;

export const DEFAULT_PRICING: Readonly<PricingConfig> = Object.freeze({
  standardUsdPerMinMicros: 10_000, // $0.01 per minute
  whisperUsdPerMinMicros: 30_000, // $0.03 per minute
  queryUsdMicros: 20_000, // $0.02 per query (channel or collection)
  publicQueryUsdMicros: 20_000, // $0.02 per query on a public collection
});

const USD_PATTERN = /^(\d+)(?:\.(\d{1,6}))?$/;

/**
 * Parse a non-negative decimal USD string ("0.10", "2", "0.000001") into integer micros.
 * Throws on anything else: a malformed price must fail loudly, never bill a default.
 */
export function usdToMicros(value: string, name = 'value'): number {
  const match = USD_PATTERN.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid ${name}: "${value}" (expected a non-negative USD amount with at most 6 decimals)`);
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] || '').padEnd(6, '0'));
  const micros = whole * MICROS_PER_USD + fraction;
  if (!Number.isSafeInteger(micros)) {
    throw new Error(`Invalid ${name}: "${value}" is too large`);
  }
  return micros;
}

function readUsd(env: NodeJS.ProcessEnv, name: string, fallbackMicros: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallbackMicros;
  return usdToMicros(raw, name);
}

/** Read the price list from env (call time, so an overlay change needs no rebuild). */
export function loadPricingConfig(env: NodeJS.ProcessEnv = process.env): PricingConfig {
  return {
    standardUsdPerMinMicros: readUsd(env, 'PRICE_INGEST_STANDARD_USD_PER_MIN', DEFAULT_PRICING.standardUsdPerMinMicros),
    whisperUsdPerMinMicros: readUsd(env, 'PRICE_INGEST_WHISPER_USD_PER_MIN', DEFAULT_PRICING.whisperUsdPerMinMicros),
    queryUsdMicros: readUsd(env, 'PRICE_QUERY_USD', DEFAULT_PRICING.queryUsdMicros),
    publicQueryUsdMicros: readUsd(env, 'PRICE_PUBLIC_QUERY_USD', DEFAULT_PRICING.publicQueryUsdMicros),
  };
}

/** max(1, ceil(seconds / 60)). Unknown, zero or negative durations bill the 1-minute minimum. */
export function billableMinutes(durationSeconds: number | null | undefined): number {
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(durationSeconds / 60));
}

export function ratePerMinuteMicros(quality: IngestQuality, config: PricingConfig): number {
  return quality === 'whisper' ? config.whisperUsdPerMinMicros : config.standardUsdPerMinMicros;
}

/**
 * Quote an ingest request. A youtubeId repeated within the request is priced once (first
 * occurrence wins). Videos already in the collection are listed but free. Whether a
 * transcript is cached is NOT a pricing input: cached and fresh cost the same.
 */
export function priceIngest(
  items: IngestPriceItem[],
  quality: IngestQuality,
  config: PricingConfig
): IngestQuote {
  const rate = ratePerMinuteMicros(quality, config);
  const seen = new Set<string>();
  const lines: IngestQuoteLine[] = [];
  let billedMinutes = 0;
  let priceUsdMicros = 0;

  for (const item of items) {
    if (seen.has(item.youtubeId)) continue;
    seen.add(item.youtubeId);

    const minutes = billableMinutes(item.durationSeconds);
    const free = item.alreadyInCollection;
    const usdMicros = free ? 0 : minutes * rate;
    lines.push({ youtubeId: item.youtubeId, minutes, usdMicros, free });
    if (!free) {
      billedMinutes += minutes;
      priceUsdMicros += usdMicros;
    }
  }

  return { billedMinutes, priceUsdMicros, lines };
}

/** 1_250_000 -> "1.25", 100_000 -> "0.10", 1 -> "0.000001". Exact: no float division. */
export function microsToUsdString(micros: number): string {
  const whole = Math.floor(micros / MICROS_PER_USD);
  const fraction = String(micros % MICROS_PER_USD).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${whole}.${fraction}`;
}

/**
 * Dollars to the cent for display (Issue #34 D1): 1_234_567 -> "1.23" ('down') or "1.24" ('up').
 * A balance rounds DOWN, so the dashboard never shows more than the user has; a price rounds UP,
 * so it never reads lower than the charge. Exact integer arithmetic.
 */
export function microsToUsdCents(micros: number, rounding: 'up' | 'down'): string {
  const cents = rounding === 'up' ? Math.ceil(micros / 10_000) : Math.floor(micros / 10_000);
  const whole = Math.floor(cents / 100);
  return `${whole}.${String(cents % 100).padStart(2, '0')}`;
}

/** Flat per-query fee in USD micros. */
export function queryFee(config: PricingConfig): number {
  return config.queryUsdMicros;
}

/** Flat fee of a query on a public collection in USD micros (TC1). */
export function publicQueryFee(config: PricingConfig): number {
  return config.publicQueryUsdMicros;
}

/** The flat query fee follows the collection's visibility, not the route (TC1 D1). */
export function queryFeeFor(channel: { visibility?: string | null }, config: PricingConfig): number {
  return channel.visibility === 'public' ? publicQueryFee(config) : queryFee(config);
}

import { ProgrammaticApiKeyScope } from '../db/models/ProgrammaticApiKey';

/**
 * The authenticated identity attached to /v1 requests after API-key auth (B4).
 * Carries both scoping dimensions: action scopes and the channel allowlist.
 */
export interface ProgrammaticPrincipal {
  /** programmatic_api_keys.id (DB row UUID) — used for metering attribution */
  keyId: string;
  /** Public key identifier from llm_live_<key_id>_<secret> */
  publicKeyId: string;
  /** The key's owner — the tenant (User-as-tenant, B4) */
  ownerUserId: string;
  scopes: ProgrammaticApiKeyScope[];
  /** True when the key opted into "all owner channels" */
  allChannels: boolean;
  /** Channel allowlist (ignored when allChannels is true) */
  allowedChannelIds: string[];
  rateLimitPerMinute: number;
  /** Per-key period spend cap in USD micros (B5, Issue #34); null = no per-key cap */
  budgetUsdMicrosPeriod: number | null;
  /**
   * How the caller authenticated (T3). Absent = 'api_key', so every existing principal is
   * unchanged. 'x402' = a principal the app synthesized rather than loaded from a key row:
   * the x402 rail's payer (keyId 'x402', ruling R1) or a collection token (keyId 'ct').
   * Neither has a programmatic_api_keys row, so key-only writes (allowlist rows, usage
   * stamps) are skipped for it.
   * 'web' (#51) = a dashboard session searching a public house collection from the /talks page
   * (keyId 'web'): the account is real, but there is no key row either.
   */
  authMode?: 'api_key' | 'x402' | 'web';
}

/**
 * True for a principal the app synthesized rather than loaded from a programmatic_api_keys row
 * (authMode 'x402' or 'web'). Such a principal has no key row: no usage stamp, no allowlist row,
 * no per-key spend counter, and its sentinel key id never reaches an api_key_id column.
 */
export function isSynthesizedPrincipal(principal: ProgrammaticPrincipal): boolean {
  return principal.authMode === 'x402' || principal.authMode === 'web';
}

/**
 * The programmatic_api_keys.id to attribute a write to, or null. A synthesized principal
 * (authMode 'x402': the payer or a collection token; 'web': a /talks session) has no key row,
 * and the sentinel key id must never reach an api_key_id column (finding F13: ingest_jobs and
 * token_transactions both reference programmatic_api_keys).
 */
export function attributedKeyId(principal: ProgrammaticPrincipal): string | null {
  return isSynthesizedPrincipal(principal) ? null : principal.keyId;
}

export type ProgrammaticAction = ProgrammaticApiKeyScope;

/** Billing window used for per-key budgets and GET /v1/usage */
export interface PeriodWindow {
  start: Date;
  end: Date;
}

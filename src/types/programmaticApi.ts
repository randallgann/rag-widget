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
  /** Per-key period spend cap in native tokens (B5); null = no per-key cap */
  tokenBudgetPeriod: number | null;
  /**
   * How the caller authenticated (T3). Absent = 'api_key', so every existing principal is
   * unchanged. 'x402' = a principal the app synthesized rather than loaded from a key row:
   * the x402 rail's payer (keyId 'x402', ruling R1) or a collection token (keyId 'ct').
   * Neither has a programmatic_api_keys row, so key-only writes (allowlist rows, usage
   * stamps) are skipped for it.
   */
  authMode?: 'api_key' | 'x402';
}

export type ProgrammaticAction = ProgrammaticApiKeyScope;

/** Billing window used for per-key budgets and GET /v1/usage */
export interface PeriodWindow {
  start: Date;
  end: Date;
}

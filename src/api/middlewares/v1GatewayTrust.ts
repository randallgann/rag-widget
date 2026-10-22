import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { problems } from './problemDetails';
import { v1ApiKeyAuth } from './v1Auth';
import { v1RateLimiter } from './v1RateLimiter';
import { v1SpendPreGate } from './v1SpendPreGate';
import { VALID_SCOPES } from '../../services/programmaticApiKey/programmaticApiKeyService';
import { ProgrammaticApiKeyScope } from '../../db/models/ProgrammaticApiKey';
import { ProgrammaticPrincipal } from '../../types/programmaticApi';
import { principalFromCollectionToken } from '../../services/x402/collectionTokenPrincipal';

/**
 * Gateway trust mode for /v1 (M3, blocker B2).
 *
 * When V1_TRUST_GATEWAY_AUTH=true the APISIX gateway has already
 * authenticated the key, checked the action scope, rate-limited, and
 * spend-gated the request via the /internal/v1/authenticate forward-auth
 * endpoint. The app then trusts the APISIX-injected principal headers and
 * skips re-auth, keeping only fine-grained channel authorization
 * (authorizeChannelAccess) in the controllers.
 *
 * Trust boundary: principal headers are accepted ONLY when the request
 * carries the shared secret APISIX injects (X-Gateway-Secret, verified in
 * constant time against V1_GATEWAY_SHARED_SECRET). A direct-to-app /v1
 * request with forged principal headers is rejected 401. The second layer —
 * a NetworkPolicy restricting who can reach the app at all — lives in
 * kubernetes/base/network-policies.yml.
 *
 * When the flag is off (dev / no-gateway), the M1/M2 in-process middleware
 * chain runs unchanged. The v1Edge* dispatchers below decide per-request so
 * the mode is reversible with a config change alone.
 */

export const GATEWAY_SECRET_HEADER = 'x-gateway-secret';
export const ALL_CHANNELS_MARKER = '*';

/** Principal headers injected upstream by APISIX from the forward-auth response */
export const PRINCIPAL_HEADERS = {
  keyId: 'x-llm-key-id',
  publicKeyId: 'x-llm-public-key-id',
  owner: 'x-llm-owner',
  scopes: 'x-llm-scopes',
  channels: 'x-llm-channels',
  rateLimit: 'x-llm-rate-limit',
  budget: 'x-llm-budget'
} as const;

export function isGatewayTrustEnabled(): boolean {
  return process.env.V1_TRUST_GATEWAY_AUTH === 'true';
}

/**
 * Constant-time check of the gateway shared secret. False when the secret
 * is unconfigured — trust mode must never degrade to accepting bare headers.
 */
export function verifyGatewaySecret(req: Request): boolean {
  const configured = process.env.V1_GATEWAY_SHARED_SECRET || '';
  const presented = req.header(GATEWAY_SECRET_HEADER) || '';
  if (!configured || !presented) {
    return false;
  }
  const a = Buffer.from(presented);
  const b = Buffer.from(configured);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isValidScope(value: string): value is ProgrammaticApiKeyScope {
  return (VALID_SCOPES as string[]).includes(value);
}

/** Rebuilds the ProgrammaticPrincipal from gateway headers; null if malformed. */
export function principalFromHeaders(req: Request): ProgrammaticPrincipal | null {
  const keyId = req.header(PRINCIPAL_HEADERS.keyId);
  const publicKeyId = req.header(PRINCIPAL_HEADERS.publicKeyId);
  const ownerUserId = req.header(PRINCIPAL_HEADERS.owner);
  const scopesRaw = req.header(PRINCIPAL_HEADERS.scopes);
  const channelsRaw = req.header(PRINCIPAL_HEADERS.channels);
  const rateLimitRaw = req.header(PRINCIPAL_HEADERS.rateLimit);
  const budgetRaw = req.header(PRINCIPAL_HEADERS.budget);

  if (!keyId || !publicKeyId || !ownerUserId || !scopesRaw || channelsRaw === undefined || !rateLimitRaw) {
    return null;
  }

  const scopes = scopesRaw.split(',').map(s => s.trim()).filter(Boolean);
  if (scopes.length === 0 || !scopes.every(isValidScope)) {
    return null;
  }

  const rateLimitPerMinute = parseInt(rateLimitRaw, 10);
  if (!Number.isFinite(rateLimitPerMinute) || rateLimitPerMinute <= 0) {
    return null;
  }

  let budgetUsdMicrosPeriod: number | null = null;
  if (budgetRaw !== undefined && budgetRaw !== '') {
    budgetUsdMicrosPeriod = parseInt(budgetRaw, 10);
    if (!Number.isFinite(budgetUsdMicrosPeriod) || budgetUsdMicrosPeriod < 0) {
      return null;
    }
  }

  const allChannels = channelsRaw.trim() === ALL_CHANNELS_MARKER;

  return {
    keyId,
    publicKeyId,
    ownerUserId,
    scopes: scopes as ProgrammaticApiKeyScope[],
    allChannels,
    allowedChannelIds: allChannels
      ? []
      : channelsRaw.split(',').map(s => s.trim()).filter(Boolean),
    rateLimitPerMinute,
    budgetUsdMicrosPeriod
  };
}

/** Trust-mode principal resolution: shared secret first, then headers. */
const v1GatewayPrincipal = (req: Request, res: Response, next: NextFunction) => {
  if (!verifyGatewaySecret(req)) {
    return next(problems.unauthorized('Missing or invalid gateway credentials.'));
  }
  const principal = principalFromHeaders(req);
  if (!principal) {
    return next(problems.unauthorized('Missing or malformed gateway principal headers.'));
  }
  req.principal = principal;
  // The edge owns the rate limit in trust mode; keep the contract's success
  // header by echoing the value forward-auth computed (APISIX forwards it)
  const remaining = req.header('x-ratelimit-remaining');
  if (remaining && /^\d+$/.test(remaining)) {
    res.setHeader('X-RateLimit-Remaining', remaining);
  }
  next();
};

/**
 * A collection token (T3) presented as `Authorization: Bearer ct_...`; undefined
 * otherwise. Bearer only (ruling R13): a credential in the query string would land in
 * the morgan, APISIX and ingress access logs, so `?collection_token=` is never read. A
 * bearer that is not a ct_ token is not ours to interpret and is ignored.
 */
export function presentedCollectionToken(req: Request): string | undefined {
  const authorization = req.header('authorization');
  if (!authorization) {
    return undefined;
  }
  const match = /^Bearer\s+(ct_\S*)$/i.exec(authorization.trim());
  return match ? match[1] : undefined;
}

/**
 * What a collection token may call: GET on its collection's job status, the collection,
 * its sources and its transcripts. Everything else (writes, queries, quotes, usage,
 * listings) is 403 for a token, before any controller runs. Paths are relative to /v1.
 */
const TOKEN_READABLE_PATHS = [
  /^\/jobs\/[^/]+\/?$/,
  /^\/collections\/[^/]+\/?$/,
  /^\/channels\/[^/]+\/?$/,
  /^\/channels\/[^/]+\/sources\/?$/,
  /^\/sources\/[^/]+\/?$/,
  /^\/videos\/[^/]+\/transcript\/?$/,
];

export function isCollectionTokenRoute(req: Request): boolean {
  return req.method === 'GET' && TOKEN_READABLE_PATHS.some(pattern => pattern.test(req.path));
}

/** Collection-token resolution: 401 unless the token is live, 403 off the read paths. */
const v1CollectionTokenAuth = async (req: Request, token: string, next: NextFunction) => {
  try {
    const principal = await principalFromCollectionToken(token);
    if (!principal) {
      return next(problems.unauthorized('Invalid or revoked collection token.'));
    }
    if (!isCollectionTokenRoute(req)) {
      return next(problems.forbidden(
        "A collection token only reads its collection: GET the job, the collection, its sources or a video's transcript."
      ));
    }
    req.principal = principal;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * The three edge concerns, dispatched per request so the mode flips with
 * configuration alone (additive and reversible — the M1/M2 path is intact).
 *
 * Auth also accepts a collection token (T3, bearer only) when no key credential is present: in trust
 * mode only behind a valid gateway secret and without gateway principal headers (a
 * request the gateway authenticated keeps that principal); in-process only without
 * X-API-Key. Every other request takes exactly the path it took before T3.
 */
export const v1EdgeAuth = (req: Request, res: Response, next: NextFunction) => {
  // A principal set upstream (the x402 payer, T3-P3) is already authenticated.
  if (req.principal) return next();
  const token = presentedCollectionToken(req);
  if (isGatewayTrustEnabled()) {
    if (token !== undefined && verifyGatewaySecret(req) && req.header(PRINCIPAL_HEADERS.keyId) === undefined) {
      return v1CollectionTokenAuth(req, token, next);
    }
    return v1GatewayPrincipal(req, res, next);
  }
  if (token !== undefined && !req.header('X-API-Key')) {
    return v1CollectionTokenAuth(req, token, next);
  }
  return v1ApiKeyAuth(req, res, next);
};

export const v1EdgeRateLimiter = (req: Request, res: Response, next: NextFunction) =>
  isGatewayTrustEnabled() ? next() : v1RateLimiter(req, res, next);

export const v1EdgeSpendPreGate = (req: Request, res: Response, next: NextFunction) =>
  isGatewayTrustEnabled() ? next() : v1SpendPreGate(req, res, next);

import crypto from 'crypto';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';
import { searchTargetCollectionId } from '../search/houseCollections';

/**
 * Daily free allowance on PUBLIC collections (TC1 D4). Redis counters per UTC day:
 *
 *   v1:free:u:{userId}:{yyyymmdd}   per keyed account, all its keys together (and x402 never)
 *   v1:free:ip:{ipHash}:{yyyymmdd}  per keyless client IP
 *   v1:free:all:{yyyymmdd}          global backstop over both
 *
 * A unit is consumed atomically (one Lua script increments the caller's counter and the
 * global one; if either is over its limit both are rolled back). Pre-gates only peek. A
 * failed query refunds its unit, best effort.
 *
 * FAIL CLOSED TO PAID: Redis absent or any counter error means "no free allowance", never
 * free. A limit of 0 disables that tier (nothing is free through it).
 */

export type FreeCaller = { kind: 'user'; userId: string } | { kind: 'ip'; ip: string | undefined };

/** A consumed unit: the exact keys it incremented, so a refund after midnight still hits them. */
export interface FreeUnit {
  callerKey: string;
  globalKey: string;
}

export interface AllowanceLimits {
  perUser: number;
  perIp: number;
  global: number;
}

export const DEFAULT_ALLOWANCE: Readonly<AllowanceLimits> = Object.freeze({ perUser: 20, perIp: 3, global: 500 });

/** Counters outlive their day by a day, then expire. */
export const FREE_COUNTER_TTL_SECONDS = 48 * 60 * 60;

export const FREE_CONSUME_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
local g = redis.call('INCR', KEYS[2])
if g == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
if c > tonumber(ARGV[1]) or g > tonumber(ARGV[2]) then
  redis.call('DECR', KEYS[1])
  redis.call('DECR', KEYS[2])
  return 0
end
return 1
`;

export const FREE_REFUND_LUA = `
for i = 1, 2 do
  local v = tonumber(redis.call('GET', KEYS[i]) or '0')
  if v > 0 then redis.call('DECR', KEYS[i]) end
end
return 1
`;

function readLimit(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 0) {
    // A malformed allowance must not hand out free queries: treat it as 0.
    logger.warn(`v1 public allowance: ${name}="${raw}" is not a non-negative integer; that tier is off`);
    return 0;
  }
  return value;
}

/** Read at call time, so an overlay change needs no rebuild. */
export function allowanceLimits(env: NodeJS.ProcessEnv = process.env): AllowanceLimits {
  return {
    perUser: readLimit(env, 'PUBLIC_FREE_QUERIES_PER_USER_DAY', DEFAULT_ALLOWANCE.perUser),
    perIp: readLimit(env, 'PUBLIC_FREE_QUERIES_PER_IP_DAY', DEFAULT_ALLOWANCE.perIp),
    global: readLimit(env, 'PUBLIC_FREE_QUERIES_GLOBAL_DAY', DEFAULT_ALLOWANCE.global),
  };
}

/** yyyymmdd in UTC: the allowance rolls at UTC midnight. */
export function utcDay(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
}

/** sha256 hex of the client IP. Pseudonymous, not anonymous: the IPv4 space is small enough to reverse. */
export function ipHash(ip: string): string {
  return crypto.createHash('sha256').update(ip).digest('hex');
}

/** The caller's counter key and its limit, or null when the caller has no usable identity. */
function callerCounter(caller: FreeCaller, day: string, limits: AllowanceLimits): { key: string; limit: number } | null {
  if (caller.kind === 'user') {
    return caller.userId ? { key: `v1:free:u:${caller.userId}:${day}`, limit: limits.perUser } : null;
  }
  return caller.ip ? { key: `v1:free:ip:${ipHash(caller.ip)}:${day}`, limit: limits.perIp } : null;
}

function globalKey(day: string): string {
  return `v1:free:all:${day}`;
}

/**
 * Why no free unit (#52): 'exhausted' = none is left, or the tier gives none (a limit of 0, no caller
 * identity); 'unavailable' = Redis cannot tell (no client yet, or the call threw). Both still mean
 * "not free" (fail closed); a caller that shows people a message tells them apart.
 */
export type FreeResult = { ok: true; unit: FreeUnit } | { ok: false; reason: 'exhausted' | 'unavailable' };
export type PeekResult = { ok: true } | { ok: false; reason: 'exhausted' | 'unavailable' };

/** The shared consume: the caller's counter and its limit, and the global key and its limit. */
async function consumeUnit(callerKey: string, callerLimit: number, globalCounterKey: string, globalLimit: number, label: string): Promise<FreeResult> {
  if (callerLimit <= 0 || globalLimit <= 0) return { ok: false, reason: 'exhausted' };
  const redis = getRedisClient();
  if (!redis) return { ok: false, reason: 'unavailable' };
  try {
    const granted = await redis.eval(FREE_CONSUME_LUA, 2, callerKey, globalCounterKey,
      String(callerLimit), String(globalLimit), String(FREE_COUNTER_TTL_SECONDS));
    return Number(granted) === 1
      ? { ok: true, unit: { callerKey, globalKey: globalCounterKey } }
      : { ok: false, reason: 'exhausted' };
  } catch (error: unknown) {
    logger.warn(`${label}: consume failed, treating as not free: ${error instanceof Error ? error.message : error}`);
    return { ok: false, reason: 'unavailable' };
  }
}

/** peekFree, telling "none left" from "Redis cannot tell" (#52). Never consumes. */
export async function peekFreeResult(caller: FreeCaller, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<PeekResult> {
  const limits = allowanceLimits(env);
  const day = utcDay(now);
  const counter = callerCounter(caller, day, limits);
  if (!counter || counter.limit <= 0 || limits.global <= 0) return { ok: false, reason: 'exhausted' };
  const redis = getRedisClient();
  if (!redis) return { ok: false, reason: 'unavailable' };
  try {
    const [mine, all] = await redis.mget(counter.key, globalKey(day));
    return Number(mine ?? 0) < counter.limit && Number(all ?? 0) < limits.global ? { ok: true } : { ok: false, reason: 'exhausted' };
  } catch (error: unknown) {
    logger.warn(`v1 public allowance: peek failed, treating as paid: ${error instanceof Error ? error.message : error}`);
    return { ok: false, reason: 'unavailable' };
  }
}

/** Whether a free unit would be available now. Never consumes; false on any doubt (the /v1 callers). */
export async function peekFree(caller: FreeCaller, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return (await peekFreeResult(caller, now, env)).ok;
}

/** consumeFree, telling "none left" from "Redis cannot tell" (#52). */
export async function consumeFreeResult(caller: FreeCaller, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<FreeResult> {
  const limits = allowanceLimits(env);
  const day = utcDay(now);
  const counter = callerCounter(caller, day, limits);
  if (!counter) return { ok: false, reason: 'exhausted' };
  return consumeUnit(counter.key, counter.limit, globalKey(day), limits.global, 'v1 public allowance');
}

/** Consume one free unit atomically. The unit, or null when none is left or Redis cannot tell (the /v1 callers: both are "pay"). */
export async function consumeFree(caller: FreeCaller, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<FreeUnit | null> {
  const result = await consumeFreeResult(caller, now, env);
  return result.ok ? result.unit : null;
}

/** Give a consumed unit back (the query failed). Best effort: never throws. */
export async function refundFree(unit: FreeUnit): Promise<void> {
  const redis = getRedisClient();
  if (!redis) return;
  try {
    await redis.eval(FREE_REFUND_LUA, 2, unit.callerKey, unit.globalKey);
  } catch (error: unknown) {
    logger.warn(`v1 public allowance: refund failed: ${error instanceof Error ? error.message : error}`);
  }
}

/**
 * The web allowance (#51): anonymous searches from the /talks page (POST /api/public/search/:slug),
 * on their OWN counters, so the page and the /v1 API never spend each other's free units:
 *
 *   v1:free:web:ip:{ipHash}:{yyyymmdd}  per client IP   (PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY, 10)
 *   v1:free:web:all:{yyyymmdd}          global, web only (PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY, 1000)
 *
 * Same Lua, same TTL, same fail-closed rule and same refund as the API's allowance. A signed-in
 * visitor uses the account allowance (v1:free:u:…), unchanged.
 */
export interface WebAllowanceLimits {
  perIp: number;
  global: number;
}

export const DEFAULT_WEB_ALLOWANCE: Readonly<WebAllowanceLimits> = Object.freeze({ perIp: 10, global: 1000 });

export function webAllowanceLimits(env: NodeJS.ProcessEnv = process.env): WebAllowanceLimits {
  return {
    perIp: readLimit(env, 'PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY', DEFAULT_WEB_ALLOWANCE.perIp),
    global: readLimit(env, 'PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY', DEFAULT_WEB_ALLOWANCE.global),
  };
}

function webKeys(ip: string, day: string): { ipKey: string; allKey: string } {
  return { ipKey: `v1:free:web:ip:${ipHash(ip)}:${day}`, allKey: `v1:free:web:all:${day}` };
}

/** Consume one web unit for this IP atomically, telling "none left" from "Redis cannot tell" (#52). */
export async function consumeFreeWebResult(ip: string | undefined, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<FreeResult> {
  if (!ip) return { ok: false, reason: 'exhausted' };
  const limits = webAllowanceLimits(env);
  const { ipKey, allKey } = webKeys(ip, utcDay(now));
  return consumeUnit(ipKey, limits.perIp, allKey, limits.global, 'web allowance');
}

/** Consume one web unit for this IP atomically; null when none is left, the IP is unknown or Redis cannot tell. */
export async function consumeFreeWeb(ip: string | undefined, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<FreeUnit | null> {
  const result = await consumeFreeWebResult(ip, now, env);
  return result.ok ? result.unit : null;
}

export interface AllowanceStatus {
  kind: 'anon' | 'account';
  limit: number;
  /** null = unknown: Redis cannot tell right now (#52), so the page shows no count rather than "0 left". */
  remaining: number | null;
}

/**
 * What is left today, for the page (never consumes). Anonymous: the IP's web counter (and 0 when
 * the global web cap is reached). Signed in: the account counter (and 0 when the API's global cap is
 * reached). A tier that gives nothing (a limit of 0, no IP) is 0; when Redis cannot tell (no client,
 * an error) remaining is null, "unknown" (#52), never a misleading 0.
 */
export async function remainingFree(
  caller: { kind: 'anon'; ip: string | undefined } | { kind: 'account'; userId: string },
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env
): Promise<AllowanceStatus> {
  const day = utcDay(now);
  let limit: number;
  let globalLimit: number;
  let keys: [string, string] | null;
  if (caller.kind === 'anon') {
    const web = webAllowanceLimits(env);
    limit = web.perIp;
    globalLimit = web.global;
    keys = caller.ip ? (({ ipKey, allKey }) => [ipKey, allKey] as [string, string])(webKeys(caller.ip, day)) : null;
  } else {
    const api = allowanceLimits(env);
    limit = api.perUser;
    globalLimit = api.global;
    keys = caller.userId ? [`v1:free:u:${caller.userId}:${day}`, globalKey(day)] : null;
  }
  const status = (remaining: number | null): AllowanceStatus => ({ kind: caller.kind, limit, remaining: remaining === null ? null : Math.max(0, remaining) });
  if (!keys || limit <= 0 || globalLimit <= 0) return status(0);
  const redis = getRedisClient();
  if (!redis) return status(null);
  try {
    const [mine, all] = await redis.mget(keys[0], keys[1]);
    return Number(all ?? 0) >= globalLimit ? status(0) : status(limit - Number(mine ?? 0));
  } catch (error: unknown) {
    logger.warn(`allowance status unavailable: ${error instanceof Error ? error.message : error}`);
    return status(null);
  }
}

/** The next UTC midnight, when every allowance rolls. */
export function allowanceResetsAt(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

/** POST /v1/collections/{id}/query, as the pre-gates see the path (with or without the /v1 prefix). */
export const COLLECTION_QUERY_PATH = /^(?:\/v1)?\/collections\/([^/]+)\/query\/?$/;

/**
 * The collection a POST may query under the public rules: a collection query's id, or the house
 * collection behind a search path (TC3, /v1/search/{slug}). Null for any other path.
 */
export function publicQueryTarget(path: string): string | null {
  const collectionQuery = COLLECTION_QUERY_PATH.exec(path);
  return collectionQuery ? collectionQuery[1] : searchTargetCollectionId(path);
}

/**
 * For the keyed spend pre-gates (forward-auth, v1SpendPreGate): true only when the target is a
 * PUBLIC collection AND the caller's account has free allowance left (peek, nothing consumed).
 * Then the wallet check is skipped so an empty wallet still gets its free answers. Any doubt
 * (missing or private collection, a DB or Redis error) is false: today's budget check runs.
 */
export async function freePublicQueryAvailable(collectionId: string, userId: string): Promise<boolean> {
  try {
    // Lazy: the pre-gates' suites mock config/db and must not load the model graph.
    const { default: Channel } = await import('../../db/models/Channel');
    const collection = await Channel.findOne({ where: { id: collectionId }, attributes: ['id', 'kind', 'visibility'] });
    if (!collection || collection.kind !== 'collection' || collection.visibility !== 'public') {
      return false;
    }
  } catch {
    return false; // includes a malformed id (the uuid cast throws)
  }
  return peekFree({ kind: 'user', userId });
}

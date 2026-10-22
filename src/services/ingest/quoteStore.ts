import crypto from 'crypto';
import { getRedisClient } from '../../config/redis';

/**
 * Single-use quotes in Redis, shared by every binding quote: /v1 ingest (v1:quote:…), the
 * dashboard (dash:quote:…), uploads and widget content (Issue #34 P3). A quote is a key holding
 * JSON with a TTL; spending moves it into a "used" marker so exactly one caller wins, and a
 * definitive refusal can give it back with its original expiry.
 */

/**
 * Spend a quote atomically: move it into its used marker, in one Redis script, so of any
 * number of concurrent callers exactly one gets 1. The marker holds `<claim>|<quote JSON>` and
 * keeps the quote's remaining TTL, so restoreQuote can give it back with its original expiry.
 */
const CONSUME_QUOTE_LUA = `
local quote = redis.call('GET', KEYS[1])
if not quote then return 0 end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 1 then ttl = 1000 end
redis.call('DEL', KEYS[1])
redis.call('SET', KEYS[2], ARGV[1] .. '|' .. quote, 'PX', ttl)
return 1`;

/**
 * Give a spent quote back, only while its used marker still belongs to `claim`: an old
 * request can never reopen a quote another payment has since claimed, and a second restore
 * is a no-op. The quote returns with the marker's remaining TTL (its original expiry).
 */
const RESTORE_QUOTE_LUA = `
local marker = redis.call('GET', KEYS[2])
local prefix = ARGV[1] .. '|'
if not marker or string.sub(marker, 1, #prefix) ~= prefix then return 0 end
local ttl = redis.call('PTTL', KEYS[2])
redis.call('DEL', KEYS[2])
if ttl < 1 then return 0 end
redis.call('SET', KEYS[1], string.sub(marker, #prefix + 1), 'PX', ttl)
return 1`;

/** Spend a quote once: true only for the one caller that moved it. Throws when Redis is down. */
export async function spendQuote(cacheKey: string, usedKey: string, claim: string): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) {
    throw new Error('quote store unavailable');
  }
  return Number(await redis.eval(CONSUME_QUOTE_LUA, 2, cacheKey, usedKey, claim)) === 1;
}

/** Give a spent quote back while its marker still belongs to `claim`. Throws when Redis is down. */
export async function restoreSpentQuote(cacheKey: string, usedKey: string, claim: string): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) {
    throw new Error('quote store unavailable');
  }
  return Number(await redis.eval(RESTORE_QUOTE_LUA, 2, cacheKey, usedKey, claim)) === 1;
}

/** Store a quote's JSON under its key for `ttlSeconds`. False when Redis is down or the write failed. */
export async function putQuote(cacheKey: string, entry: unknown, ttlSeconds: number): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) return false;
  try {
    await redis.set(cacheKey, JSON.stringify(entry), 'EX', ttlSeconds);
    return true;
  } catch {
    return false;
  }
}

/** Read a quote's JSON, or null when missing, expired, unreadable or Redis is down. */
export async function getQuote<T>(cacheKey: string): Promise<T | null> {
  const redis = getRedisClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(cacheKey);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A quote id: qt_ and 24 base62 characters. */
export function newQuoteId(): string {
  const bytes = crypto.randomBytes(24);
  let id = 'qt_';
  for (let i = 0; i < 24; i++) id += BASE62[bytes[i] % 62];
  return id;
}

/** How long a quote is good for: INGEST_QUOTE_TTL_SECONDS, else 900 s (the /v1 ingest default). */
export function quoteTtlSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.INGEST_QUOTE_TTL_SECONDS);
  return Number.isInteger(n) && n > 0 ? n : 900;
}

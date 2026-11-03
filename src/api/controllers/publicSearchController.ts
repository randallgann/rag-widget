import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { problems, ProblemError } from '../middlewares/problemDetails';
import { houseCollection, SearchSummary } from '../../services/search/houseCollections';
import {
  authorizeSearch,
  emptySearchResult,
  isEmptyMatch,
  prepareSearch,
  resolveSearch,
  runSearch,
  SearchResult,
} from '../../services/search/searchService';
import {
  AllowanceStatus,
  allowanceResetsAt,
  consumeFreeWebResult,
  freePublicQueryAvailable,
  remainingFree,
} from '../../services/v1/publicAllowance';
import { isPublicCollection } from '../../services/v1/publicCollection';
import type { ProgrammaticPrincipal } from '../../types/programmaticApi';

/**
 * The public search page's API (#51; ISSUE_51_PUBLIC_TALKS_SEARCH_PAGE.md §1.3), same-origin,
 * no API key:
 *
 *   GET  /api/public/search/:slug/meta  what the collection holds, its example questions and
 *                                       the visitor's free searches left today
 *   POST /api/public/search/:slug       {question, filters?}: the house-collection search, the
 *                                       /v1 search's steps and answer (searchService)
 *
 * Anonymous: the WEB allowance (its own Redis keys, 10/IP and 1,000/day by default), then a
 * 402 `web_allowance_reached` that is a sign-in prompt, never an x402 payment document (no
 * PAYMENT-REQUIRED, no `accepts`). When Redis cannot tell (#52) it is a 503
 * `web_allowance_unavailable` with Retry-After: still not free, but not "used up" either. Signed in (the dashboard's Bearer): the account allowance,
 * then $0.02 from the wallet, behind the same pre-gate as /v1, else 402 insufficient balance.
 * Every outcome writes a collection_query_events row with source 'web' (refusals as 'refused').
 */

/** The anonymous web visitor: no account, nothing billed (the x402 rail's keyless shape, R1). */
export const WEB_ANONYMOUS_PRINCIPAL: Readonly<ProgrammaticPrincipal> = Object.freeze<ProgrammaticPrincipal>({
  authMode: 'web',
  keyId: 'web',
  publicKeyId: 'web',
  ownerUserId: '',
  scopes: ['query'],
  allChannels: true,
  allowedChannelIds: [],
  rateLimitPerMinute: 20,
  budgetUsdMicrosPeriod: null,
});

/** A signed-in visitor: their account, no API key (authMode 'web': no key row, F13). */
export function webPrincipal(userId: string): ProgrammaticPrincipal {
  return { ...WEB_ANONYMOUS_PRINCIPAL, ownerUserId: userId, allowedChannelIds: [] };
}

/** Where a visitor signs in and comes back to the page (the login allowlists the path, §1.3.5). */
export function signInUrl(pagePath: string): string {
  return `/api/auth/login?returnTo=${encodeURIComponent(pagePath)}`;
}

const TOP_UP_URL = '/settings/billing';

/** The anonymous visitor has used today's web allowance: a sign-in prompt, not a payment request. */
export function webAllowanceReached(status: AllowanceStatus, pagePath: string): ProblemError {
  return new ProblemError({
    status: 402,
    title: 'Free searches used up',
    detail: `You've used today's ${status.limit} free searches. Sign in or create a free account for more.`,
    typeSlug: 'web-allowance',
    extensions: {
      code: 'web_allowance_reached',
      limit: status.limit,
      resets_at: allowanceResetsAt(),
      sign_in_url: signInUrl(pagePath),
    },
  });
}

/**
 * The web allowance could not be read (#52): Redis is not connected yet or failed. Not "used up":
 * nothing was asked and nothing refused, so it is a short 503 with Retry-After, never the sign-in card.
 */
export function webAllowanceUnavailable(): ProblemError {
  return new ProblemError({
    status: 503,
    title: 'Search is briefly unavailable',
    detail: 'Try again in a moment.',
    typeSlug: 'web-allowance-unavailable',
    retryAfterSeconds: 10,
    extensions: { code: 'web_allowance_unavailable' },
  });
}

/** The video id of a citation, from its watch URL (the locator's `v`), when there is one. */
export function youtubeIdOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const v = parsed.searchParams.get('v') ?? (parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1) : null);
    return v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** The /v1 answer, each citation with its youtube_id and thumbnail, plus the allowance left. */
export function pageAnswer(result: SearchResult, allowance: AllowanceStatus) {
  return {
    ...result,
    citations: result.citations.map(c => {
      const youtubeId = youtubeIdOf(c.locator?.url);
      return {
        ...c,
        youtube_id: youtubeId,
        thumbnail_url: youtubeId ? `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg` : null,
      };
    }),
    allowance,
  };
}

async function recordRefusal(collectionId: string, callerKind: 'anon' | 'key', userId: string | null, ip: string | undefined): Promise<void> {
  const { recordPublicQueryEvent } = await import('../../services/v1/publicQueryEvents');
  await recordPublicQueryEvent({ collectionId, callerKind, userId, ip: ip ?? null, outcome: 'refused', feeUsdMicros: 0, source: 'web' });
}

/** POST /api/public/search/:slug */
export const postPublicSearch = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const prepared = await prepareSearch(req.params.slug, req.body);
    const pagePath = prepared.house.pagePath;
    const user = req.resolvedUser;

    if (!user) {
      await authorizeSearch(WEB_ANONYMOUS_PRINCIPAL, prepared.collection);
      const restriction = await resolveSearch(prepared);
      if (isEmptyMatch(restriction)) {
        res.json(pageAnswer(emptySearchResult(), await remainingFree({ kind: 'anon', ip: req.ip })));
        return;
      }
      const free = await consumeFreeWebResult(req.ip);
      if (!free.ok && free.reason === 'unavailable') {
        // #52: Redis cannot tell (e.g. a pod's first seconds). No key touched, no event: a retry, not a refusal.
        logger.warn('public search: the web allowance is unavailable (Redis); answering 503');
        throw webAllowanceUnavailable();
      }
      if (!free.ok) {
        await recordRefusal(prepared.collection.id, 'anon', null, req.ip);
        throw webAllowanceReached(await remainingFree({ kind: 'anon', ip: req.ip }), pagePath);
      }
      const result = await runSearch(prepared, restriction, { ...WEB_ANONYMOUS_PRINCIPAL, allowedChannelIds: [] }, {
        kind: 'anon', ip: req.ip, freeUnit: free.unit, source: 'web',
      });
      res.json(pageAnswer(result, await remainingFree({ kind: 'anon', ip: req.ip })));
      return;
    }

    const principal = webPrincipal(user.id);
    await authorizeSearch(principal, prepared.collection);
    const restriction = await resolveSearch(prepared);
    if (isEmptyMatch(restriction)) {
      res.json(pageAnswer(emptySearchResult(), await remainingFree({ kind: 'account', userId: user.id })));
      return;
    }
    // The /v1 pre-gate (v1SpendPreGate): a public collection's free unit, else the wallet must
    // cover the fee. Without it an empty wallet would be answered and charged nothing.
    const isPublic = isPublicCollection(prepared.collection);
    if (!(isPublic && await freePublicQueryAvailable(prepared.collection.id, user.id))) {
      const [{ checkQueryBudget, budgetDenialProblem }, { loadPricingConfig, publicQueryFee, queryFee }] = await Promise.all([
        import('../../services/programmaticApiKey/costGovernance'),
        import('../../services/pricing/pricingService'),
      ]);
      const pricing = loadPricingConfig();
      const budget = await checkQueryBudget(principal, isPublic ? publicQueryFee(pricing) : queryFee(pricing));
      if (!budget.allowed) {
        if (isPublic) await recordRefusal(prepared.collection.id, 'key', user.id, req.ip);
        throw budgetDenialProblem(budget, { top_up_url: TOP_UP_URL });
      }
    }
    const result = await runSearch(prepared, restriction, principal, { kind: 'key', ip: req.ip, source: 'web' });
    res.json(pageAnswer(result, await remainingFree({ kind: 'account', userId: user.id })));
  } catch (error) {
    next(error);
  }
};

const SUMMARY_TTL_MS = 60_000;
const summaryCache = new Map<string, { at: number; summary: SearchSummary }>();

/** The adapter's summary, cached in memory for a minute per collection. */
async function cachedSummary(slug: string, collectionId: string, load: () => Promise<SearchSummary>, now = Date.now()): Promise<SearchSummary> {
  const key = `${slug}:${collectionId}`;
  const hit = summaryCache.get(key);
  if (hit && now - hit.at < SUMMARY_TTL_MS) return hit.summary;
  const summary = await load();
  summaryCache.set(key, { at: now, summary });
  return summary;
}

/** For tests: forget the cached summaries. */
export function resetPublicSearchCacheForTests(): void {
  summaryCache.clear();
}

/** GET /api/public/search/:slug/meta */
export const getPublicSearchMeta = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const house = houseCollection(req.params.slug);
    let summary: SearchSummary;
    try {
      summary = await cachedSummary(house.slug, house.collectionId, () => house.adapter.summary(house.collectionId));
    } catch (error: unknown) {
      logger.error(`public search meta '${house.slug}': summary unavailable: ${error instanceof Error ? error.message : error}`);
      throw new ProblemError({ status: 503, title: 'Service unavailable', detail: `The '${house.slug}' search is unavailable.`, typeSlug: 'search-unavailable' });
    }
    const user = req.resolvedUser;
    const allowance = user
      ? await remainingFree({ kind: 'account', userId: user.id })
      : await remainingFree({ kind: 'anon', ip: req.ip });
    res.set('Cache-Control', 'no-store');
    res.json({
      slug: house.slug,
      title: house.title,
      ...summary,
      example_questions: house.exampleQuestions,
      filters: house.adapter.filterFields,
      allowance,
      sign_in_url: signInUrl(house.pagePath),
      signed_in: Boolean(user),
    });
  } catch (error) {
    next(error);
  }
};

/** Exposed for the route's 404 on an unknown path under /api/public/search. */
export const publicSearchNotFound = (req: Request, _res: Response, next: NextFunction) => {
  next(problems.notFound(`No such endpoint: ${req.method} ${req.originalUrl}`));
};

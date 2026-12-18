import type Channel from '../../db/models/Channel';
import { logger } from '../../config/logger';
import { problems, ProblemError, ProblemFieldError } from '../../api/middlewares/problemDetails';
import { authorizeCollectionQuery, requireScope } from '../programmaticApiKey/authorization';
import { isPublicCollection } from '../v1/publicCollection';
import type { PublicQueryCaller, V1Citation, V1QueryResult } from '../v1/v1QueryService';
import type { ProgrammaticPrincipal } from '../../types/programmaticApi';
import { houseCollection, HouseCollection, SearchRestriction } from './houseCollections';

/**
 * POST /v1/search/{slug} (TC3; TALKS_COLLECTION_PLAN.md §11.2): a collection query of a house
 * collection, restricted by the adapter's filters. Shared by the keyed controller and both x402
 * halves, so every caller gets the same validation, the same restriction and the same answer:
 *
 *   prepareSearch   the slug (404 / 503), the body and the filters (400), the collection
 *   authorizeSearch the query scope; a public collection answers anyone, a private one only its owner (403)
 *   resolveSearch   the adapter's restriction (null: no filter given)
 *   runSearch       a filter that matched nothing answers 200 answer:null with no charge and no
 *                   free unit; otherwise v1QueryService.query, the collection query's own path
 *                   (pricing, the free allowance, events, the snippet cap), with restrictContentIds
 */

export const MAX_SEARCH_QUESTION_LENGTH = 4000;

/** chat-copilot refuses more content ids than this in one request (ContentIdFilter.MaxIds). */
export const MAX_RESTRICTED_IDS = 2000;

export interface PreparedSearch {
  house: HouseCollection;
  collection: Channel;
  question: string;
  filters: Record<string, unknown>;
}

export type SearchCitation = V1Citation & { facets?: Record<string, unknown> };

export type SearchResult = Omit<V1QueryResult, 'answer' | 'citations' | 'session_id'> & {
  answer: string | null;
  citations: SearchCitation[];
  /** The videos the filters matched; null when no filter was given. */
  matched: number | null;
  session_id?: string;
};

/** The top-level body fields a search accepts; anything else is refused (§11.10 R-a). */
export const SEARCH_BODY_FIELDS = ['question', 'filters'] as const;

/**
 * The body: a question (1-4000 characters) and optional filters. Single-turn: session_id is refused.
 * Any other top-level field is a 400 (R-a): ignoring it silently turned a filtered, paid request into
 * an unfiltered one when a filter was sent beside `filters` instead of inside it. A field named like
 * one of the adapter's filters (`filterNames`) is told to go in `filters`.
 */
export function validateSearchBody(body: unknown, filterNames: readonly string[] = []): { question: string; filters: unknown } {
  const b = (body ?? {}) as Record<string, unknown>;
  const errors: ProblemFieldError[] = [];
  for (const key of Object.keys(b)) {
    if ((SEARCH_BODY_FIELDS as readonly string[]).includes(key) || key === 'session_id') continue;
    errors.push(filterNames.includes(key)
      ? { field: key, message: `${key} is a filter: send it inside filters, e.g. {"question": "…", "filters": {"${key}": …}}` }
      : { field: key, message: `unknown field; the fields are ${SEARCH_BODY_FIELDS.join(', ')}` });
  }
  if (typeof b.question !== 'string' || b.question.trim().length === 0) {
    errors.push({ field: 'question', message: 'question is required' });
  } else if (b.question.length > MAX_SEARCH_QUESTION_LENGTH) {
    errors.push({ field: 'question', message: `question must be at most ${MAX_SEARCH_QUESTION_LENGTH} characters` });
  }
  if (b.session_id !== undefined) {
    errors.push({ field: 'session_id', message: 'a search answers single-turn questions; omit session_id' });
  }
  if (errors.length > 0) {
    throw problems.badRequest('Request body failed validation.', errors);
  }
  return { question: b.question as string, filters: b.filters };
}

/** The slug, the body and the filters validated, and the house collection loaded. Nothing is charged. */
export async function prepareSearch(slug: string, body: unknown): Promise<PreparedSearch> {
  const house = houseCollection(slug);
  const { question, filters } = validateSearchBody(body, house.adapter.filterFields.map(f => f.name));
  const validFilters = await house.adapter.validate(filters, house.collectionId);
  // Lazy: suites that mock config/db must not load the model graph unless a search runs.
  const { default: ChannelModel } = await import('../../db/models/Channel');
  let collection: Channel | null = null;
  try {
    collection = await ChannelModel.findOne({ where: { id: house.collectionId } });
  } catch {
    collection = null;
  }
  if (!collection || collection.kind !== 'collection') {
    logger.error(`v1 search '${slug}': its collection ${house.collectionId} does not exist or is not a collection`);
    throw new ProblemError({ status: 503, title: 'Service unavailable', detail: `The '${slug}' search is not configured.`, typeSlug: 'search-unavailable' });
  }
  return { house, collection, question, filters: validFilters };
}

/**
 * The query scope, then the collection's visibility (§11.2.4): a public house collection answers
 * any caller; a private one only its owner (with the key's channel allowlist), anyone else 403.
 * 403, not the collection query's 404: the slug is public, so there is no existence to hide.
 */
export async function authorizeSearch(principal: ProgrammaticPrincipal, collection: Channel): Promise<void> {
  requireScope(principal, 'query');
  if (isPublicCollection(collection)) return;
  if (collection.userId !== principal.ownerUserId) {
    throw problems.forbidden('This search is not public yet.');
  }
  await authorizeCollectionQuery(principal, collection.id);
}

/** The adapter's restriction; a 400 when it is too broad for one chat-copilot request. */
export async function resolveSearch(prepared: PreparedSearch): Promise<SearchRestriction | null> {
  const restriction = await prepared.house.adapter.resolve(prepared.collection.id, prepared.filters);
  if (restriction && restriction.videoIds.length + restriction.youtubeIds.length > MAX_RESTRICTED_IDS) {
    throw problems.badRequest(`The filters match ${restriction.videoIds.length} videos; narrow them.`, [
      { field: 'filters', message: `a filtered search covers at most ${MAX_RESTRICTED_IDS / 2} videos` },
    ]);
  }
  return restriction;
}

/** A filter matched nothing: nothing to ask, so nothing is charged and no free unit is used. */
export function isEmptyMatch(restriction: SearchRestriction | null): boolean {
  return restriction !== null && restriction.videoIds.length === 0;
}

export function emptySearchResult(): SearchResult {
  return {
    answer: null,
    citations: [],
    matched: 0,
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, fee_usd: '0.00' },
  };
}

/** The answer: the collection query, restricted, plus `matched` and each citation's facets. */
export async function runSearch(
  prepared: PreparedSearch,
  restriction: SearchRestriction | null,
  principal: ProgrammaticPrincipal,
  caller: PublicQueryCaller
): Promise<SearchResult> {
  if (isEmptyMatch(restriction)) {
    return emptySearchResult();
  }
  const { v1QueryService } = await import('../v1/v1QueryService');
  const result = await v1QueryService.query({
    principal,
    channel: prepared.collection,
    question: prepared.question,
    route: 'collection',
    caller,
    ...(restriction && { restrictContentIds: [...restriction.videoIds, ...restriction.youtubeIds] }),
  });
  let facets = new Map<string, Record<string, unknown>>();
  try {
    facets = await prepared.house.adapter.facets(prepared.collection.id, result.citations.map(c => c.source_id));
  } catch (error: unknown) {
    // The answer is paid for: return it without facets rather than fail it.
    logger.warn(`v1 search '${prepared.house.slug}': facets unavailable: ${error instanceof Error ? error.message : error}`);
  }
  return {
    ...result,
    citations: result.citations.map(c => {
      const facet = facets.get(c.source_id);
      return facet ? { ...c, facets: facet } : c;
    }),
    matched: restriction ? restriction.videoIds.length : null,
  };
}

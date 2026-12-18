import { problems, ProblemError } from '../../api/middlewares/problemDetails';
import { talksAdapter } from './adapters/talks';

/**
 * House-collection search (TC3; TALKS_COLLECTION_PLAN.md §11): POST /v1/search/{slug} is a query
 * of one curated collection, restricted by filters. This registry is the only place a slug is
 * known. Each entry names the env variable that holds its collection id and the adapter that owns
 * its filters; everything else (pricing, the free allowance, events, the snippet cap, single-turn,
 * x402) is the collection query's, unchanged. A new house collection is one entry here, one
 * adapter and one MCP tool: no new route and no new billing code.
 */

/** One filter an adapter accepts, for docs, the MCP tool and the 400s. */
export interface SearchFilterField {
  name: string;
  type: 'string' | 'integer';
  /** The allowed values, when the field is an enum. */
  values?: readonly string[];
  description: string;
}

/** The videos a filter matched: both ids for each, because older imports tag content_id with the YouTube id. */
export interface SearchRestriction {
  videoIds: string[];
  youtubeIds: string[];
}

/** What a house collection holds, for its public page (#51): a count, a tagline and filter values. */
export interface SearchSummary {
  /** The items a search covers (talks, for the talks adapter). */
  count: number;
  /** One line for the page header, e.g. "Ask the 2026 conference talks". */
  tagline: string;
  /** Adapter-specific facts the page offers as filters (the talks adapter: conferences, years). */
  [key: string]: unknown;
}

/** The only collection-specific code of a search. `F` is the adapter's validated filter object. */
export interface SearchAdapter<F = Record<string, unknown>> {
  filterFields: readonly SearchFilterField[];
  /**
   * The filters, validated against the collection; a 400 that lists the valid values otherwise. An absent
   * value is `{}`. May read the collection's data (the talks adapter's conference list), hence the promise.
   */
  validate(filters: unknown, collectionId: string): F | Promise<F>;
  /** The matching videos of the collection, or null when no filter was given (the whole collection). */
  resolve(collectionId: string, filters: F): Promise<SearchRestriction | null>;
  /** Per-citation metadata, keyed by every id a citation's source_id may carry (videos.id and youtube_id). */
  facets(collectionId: string, sourceIds: string[]): Promise<Map<string, Record<string, unknown>>>;
  /** The collection's summary for its public page (#51). */
  summary(collectionId: string): Promise<SearchSummary>;
}

export interface HouseCollection {
  slug: string;
  collectionId: string;
  adapter: SearchAdapter;
  /** One line for the 402 description and /.well-known/x402. */
  description: string;
  /** The public page's title (#51). */
  title: string;
  /** Questions the public page offers to click (#51). */
  exampleQuestions: readonly string[];
  /** The public page's path in the dashboard SPA (#51), the login's return target. */
  pagePath: string;
}

interface RegistryEntry {
  env: string;
  adapter: SearchAdapter;
  description: string;
  title: string;
  exampleQuestions: readonly string[];
  pagePath: string;
}

const REGISTRY: Record<string, RegistryEntry> = {
  talks: {
    env: 'TALKS_COLLECTION_ID',
    adapter: talksAdapter as unknown as SearchAdapter,
    description: 'Search 2026 conference talks (AI Engineer, KubeCon, PyCon, Google, Microsoft, OpenAI, Anthropic)',
    title: 'Conference Talks 2026',
    pagePath: '/talks',
    exampleQuestions: [
      'How should you evaluate AI coding agents?',
      'What are the trade-offs of MCP versus plain function calling?',
      'How do teams run LLM inference on Kubernetes?',
      'What makes a good eval set for a RAG system?',
    ],
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The registered slugs, whether or not their collection is configured. */
export const HOUSE_SLUGS: readonly string[] = Object.keys(REGISTRY);

/** The slug's house collection: 404 for an unknown slug, 503 when its collection id is not configured. */
export function houseCollection(slug: string, env: NodeJS.ProcessEnv = process.env): HouseCollection {
  const entry = Object.prototype.hasOwnProperty.call(REGISTRY, slug) ? REGISTRY[slug] : undefined;
  if (!entry) {
    throw problems.notFound(`No such search: '${slug}'. Searches: ${HOUSE_SLUGS.join(', ')}.`);
  }
  const collectionId = (env[entry.env] ?? '').trim();
  if (!UUID.test(collectionId)) {
    throw new ProblemError({ status: 503, title: 'Service unavailable', detail: `The '${slug}' search is not configured.`, typeSlug: 'search-unavailable' });
  }
  return { slug, collectionId, adapter: entry.adapter, description: entry.description, title: entry.title, exampleQuestions: entry.exampleQuestions, pagePath: entry.pagePath };
}

/** The configured house collections (for /.well-known/x402); never throws. */
export function configuredHouseCollections(env: NodeJS.ProcessEnv = process.env): HouseCollection[] {
  return HOUSE_SLUGS.flatMap(slug => {
    try {
      return [houseCollection(slug, env)];
    } catch {
      return [];
    }
  });
}

/** POST /v1/search/{slug}, as the pre-gates see the path (with or without the /v1 prefix). */
export const SEARCH_PATH = /^(?:\/v1)?\/search\/([^/]+)\/?$/;

/** The collection a search path targets, or null (not a search path, unknown slug, not configured). */
export function searchTargetCollectionId(path: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const match = SEARCH_PATH.exec(path);
  if (!match) return null;
  try {
    return houseCollection(match[1], env).collectionId;
  } catch {
    return null;
  }
}

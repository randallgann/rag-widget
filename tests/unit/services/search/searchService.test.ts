import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

/**
 * TC3 (TALKS_COLLECTION_PLAN.md §11.2, §11.5): the registry and the search steps. An unknown slug
 * is 404 and an unconfigured one 503; the body is a question and optional filters, single-turn;
 * a public house collection answers anyone, a private one only its owner (403 otherwise); a
 * filter that matches nothing answers answer:null without querying (so nothing is charged and
 * no free unit is used); a restricted query passes both ids of each video, an unfiltered one
 * none; citations gain their facets. The query itself is mocked here: searchService.public.test
 * runs the real collection-query path.
 */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) },
}));
const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) } }));
const mockResolve = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockFacets = jest.fn<(...a: unknown[]) => Promise<Map<string, Record<string, unknown>>>>();
jest.mock('../../../../src/services/search/adapters/talks', () => {
  const actual = jest.requireActual('../../../../src/services/search/adapters/talks') as typeof import('../../../../src/services/search/adapters/talks');
  return {
    __esModule: true,
    ...actual,
    talksAdapter: { ...actual.talksAdapter,
      // P1: the conference list comes from talk_metadata; here, a fake one with the seed's slugs
      validate: actual.createTalksAdapter(async () => actual.TALK_CONFERENCES.map(conference_slug => ({ conference_slug }))).validate, resolve: (...a: unknown[]) => mockResolve(...a), facets: (...a: unknown[]) => mockFacets(...a) },
  };
});

import {
  authorizeSearch, emptySearchResult, isEmptyMatch, MAX_RESTRICTED_IDS, prepareSearch, resolveSearch, runSearch, validateSearchBody,
} from '../../../../src/services/search/searchService';
import { configuredHouseCollections, houseCollection, searchTargetCollectionId } from '../../../../src/services/search/houseCollections';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const TALKS = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const ORIGINAL_ENV = { ...process.env };
const PUBLIC = { id: TALKS, userId: 'house-owner', kind: 'collection', visibility: 'public' };
const PRIVATE = { ...PUBLIC, visibility: 'private' };
const owner: ProgrammaticPrincipal = {
  keyId: 'k-owner', publicKeyId: 'p', ownerUserId: 'house-owner', scopes: ['query'], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
};
const caller: ProgrammaticPrincipal = { ...owner, keyId: 'k-caller', ownerUserId: 'user-caller', allChannels: false };
const ANSWER = {
  answer: 'Evals first.',
  citations: [
    { type: 'video', source_id: 'v-1', title: 'T1', locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1&t=61', start_seconds: 61 } },
    { type: 'video', source_id: 'aaaaaaaaaa2', title: 'T2', locator: {} },
    { type: 'video', source_id: 'doc-x', locator: {} },
  ],
  session_id: 'sess-1',
  usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.02, fee_usd: '0.02' },
};

async function problemOf(fn: () => Promise<unknown> | unknown): Promise<ProblemError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ProblemError) return error;
    throw error;
  }
  throw new Error('expected a ProblemError');
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...ORIGINAL_ENV, TALKS_COLLECTION_ID: TALKS };
  mockChannelFindOne.mockResolvedValue(PUBLIC);
  mockQuery.mockResolvedValue(ANSWER);
  mockResolve.mockResolvedValue(null);
  mockFacets.mockResolvedValue(new Map([
    ['v-1', { conference: 'PyCon US', year: 2026, speakers: ['Ada Lovelace'], event_label: null }],
    ['aaaaaaaaaa2', { conference: 'KubeCon EU', year: 2026, speakers: [], event_label: null }],
  ]));
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('the registry', () => {
  it('talks maps to TALKS_COLLECTION_ID', () => {
    expect(houseCollection('talks')).toMatchObject({ slug: 'talks', collectionId: TALKS });
    expect(configuredHouseCollections().map(h => h.slug)).toEqual(['talks']);
    expect(searchTargetCollectionId('/v1/search/talks')).toBe(TALKS);
    expect(searchTargetCollectionId('/search/talks/')).toBe(TALKS);
  });

  it('an unknown slug is 404 and names the searches; an inherited name is not a slug', async () => {
    for (const slug of ['nope', 'constructor', '__proto__']) {
      const problem = await problemOf(() => houseCollection(slug));
      expect(problem.status).toBe(404);
      expect(problem.detail).toContain('Searches: talks.');
    }
    expect(searchTargetCollectionId('/v1/search/nope')).toBeNull();
    expect(searchTargetCollectionId('/v1/collections/c/query')).toBeNull();
  });

  it('an unset or malformed collection id is 503, and the slug is not listed', async () => {
    for (const value of [undefined, '', 'not-a-uuid']) {
      if (value === undefined) delete process.env.TALKS_COLLECTION_ID; else process.env.TALKS_COLLECTION_ID = value;
      expect((await problemOf(() => houseCollection('talks'))).status).toBe(503);
      expect(configuredHouseCollections()).toEqual([]);
      expect(searchTargetCollectionId('/v1/search/talks')).toBeNull();
    }
  });
});

describe('the body', () => {
  it('a question and optional filters', () => {
    expect(validateSearchBody({ question: 'q', filters: { year: 2026 } })).toEqual({ question: 'q', filters: { year: 2026 } });
    expect(validateSearchBody({ question: 'q' })).toEqual({ question: 'q', filters: undefined });
  });

  it.each([
    ['no question', {}, 'question'],
    ['a blank question', { question: '  ' }, 'question'],
    ['a question over 4000 characters', { question: 'x'.repeat(4001) }, 'question'],
    ['session_id (single-turn)', { question: 'q', session_id: 's' }, 'session_id'],
  ])('%s is a 400', async (_label, body, field) => {
    const problem = await problemOf(() => validateSearchBody(body));
    expect(problem.status).toBe(400);
    expect(problem.errors?.map(e => e.field)).toEqual([field]);
  });

  it('R-a: an unknown top-level field is a 400 naming the fields; a filter sent beside filters is told to go inside', async () => {
    const unknown = await problemOf(() => validateSearchBody({ question: 'q', colour: 'red' }));
    expect(unknown.status).toBe(400);
    expect(unknown.errors).toEqual([{ field: 'colour', message: 'unknown field; the fields are question, filters' }]);

    // The lead's first live call: conference at the top level. Refused, never run unfiltered.
    const misplaced = await problemOf(() => prepareSearch('talks', { question: 'How should you evaluate AI coding agents?', conference: 'ai-engineer-worlds-fair' }));
    expect(misplaced.status).toBe(400);
    expect(misplaced.errors).toEqual([{ field: 'conference', message: expect.stringContaining('conference is a filter: send it inside filters') }]);
    expect(mockChannelFindOne).not.toHaveBeenCalled();

    const several = await problemOf(() => prepareSearch('talks', { question: 'q', year: 2026, speaker: 'Ada', extra: 1 }));
    expect(several.errors?.map(e => e.field)).toEqual(['year', 'speaker', 'extra']);

    // The documented shape is unchanged.
    await expect(prepareSearch('talks', { question: 'q', filters: { conference: 'ai-engineer-worlds-fair' } })).resolves.toMatchObject({
      filters: { conference: 'ai-engineer-worlds-fair' },
    });
  });

  it('prepareSearch validates the filters too, before any lookup', async () => {
    const problem = await problemOf(() => prepareSearch('talks', { question: 'q', filters: { conference: 'nope' } }));
    expect(problem.status).toBe(400);
    expect(mockChannelFindOne).not.toHaveBeenCalled();
  });

  it('a missing house collection (or not a collection) is 503, not a 404 for the caller', async () => {
    mockChannelFindOne.mockResolvedValue(null);
    expect((await problemOf(() => prepareSearch('talks', { question: 'q' }))).status).toBe(503);
    mockChannelFindOne.mockResolvedValue({ ...PUBLIC, kind: 'channel' });
    expect((await problemOf(() => prepareSearch('talks', { question: 'q' }))).status).toBe(503);
  });
});

describe('authorizeSearch (§11.5: the collection is private until the lead flips it)', () => {
  it('public: any caller with the query scope', async () => {
    await expect(authorizeSearch(caller, PUBLIC as never)).resolves.toBeUndefined();
  });

  it('private: the owner is answered; anyone else is 403', async () => {
    mockChannelFindOne.mockResolvedValue(PRIVATE);
    await expect(authorizeSearch(owner, PRIVATE as never)).resolves.toBeUndefined();
    const problem = await problemOf(() => authorizeSearch(caller, PRIVATE as never));
    expect(problem.status).toBe(403);
    expect(problem.detail).toBe('This search is not public yet.');
  });

  it('the owner\'s key scoped to other channels is still refused (the allowlist applies)', async () => {
    mockChannelFindOne.mockResolvedValue(PRIVATE);
    const scoped = { ...owner, allChannels: false, allowedChannelIds: ['other'] };
    expect((await problemOf(() => authorizeSearch(scoped, PRIVATE as never))).status).toBe(403);
  });

  it('without the query scope: 403, public or not', async () => {
    const readOnly = { ...caller, scopes: ['read' as const] };
    expect((await problemOf(() => authorizeSearch(readOnly, PUBLIC as never))).status).toBe(403);
  });
});

describe('resolveSearch', () => {
  it('a restriction over chat-copilot\'s cap is a 400 (narrow the filters)', async () => {
    const half = MAX_RESTRICTED_IDS / 2;
    mockResolve.mockResolvedValue({ videoIds: Array.from({ length: half + 1 }, (_, i) => `v-${i}`), youtubeIds: Array.from({ length: half }, (_, i) => `y${i}`) });
    const prepared = await prepareSearch('talks', { question: 'q', filters: { year: 2026 } });
    expect((await problemOf(() => resolveSearch(prepared))).status).toBe(400);

    mockResolve.mockResolvedValue({ videoIds: Array.from({ length: half }, (_, i) => `v-${i}`), youtubeIds: Array.from({ length: half }, (_, i) => `y${i}`) });
    await expect(resolveSearch(prepared)).resolves.toMatchObject({ videoIds: expect.any(Array) });
  });

  it('an empty match is told apart from no filter', () => {
    expect(isEmptyMatch(null)).toBe(false);
    expect(isEmptyMatch({ videoIds: [], youtubeIds: [] })).toBe(true);
    expect(isEmptyMatch({ videoIds: ['v'], youtubeIds: [] })).toBe(false);
  });
});

describe('runSearch', () => {
  const keyCaller = { kind: 'key' as const, ip: '203.0.113.7' };

  it('an empty match: answer:null, matched 0, nothing charged, and no query at all (so no free unit)', async () => {
    const prepared = await prepareSearch('talks', { question: 'q', filters: { speaker: 'Nobody' } });
    const result = await runSearch(prepared, { videoIds: [], youtubeIds: [] }, caller, keyCaller);
    expect(result).toEqual(emptySearchResult());
    expect(result).toEqual({ answer: null, citations: [], matched: 0, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, fee_usd: '0.00' } });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('restricted: the collection query path with both ids of each video; matched and facets added', async () => {
    const prepared = await prepareSearch('talks', { question: 'What about evals?', filters: { conference: 'pycon-us' } });
    const restriction = { videoIds: ['v-1', 'v-2'], youtubeIds: ['aaaaaaaaaa1', 'aaaaaaaaaa2'] };
    const result = await runSearch(prepared, restriction, caller, keyCaller);

    expect(mockQuery).toHaveBeenCalledWith({
      principal: caller, channel: PUBLIC, question: 'What about evals?', route: 'collection', caller: keyCaller,
      restrictContentIds: ['v-1', 'v-2', 'aaaaaaaaaa1', 'aaaaaaaaaa2'],
    });
    expect(mockFacets).toHaveBeenCalledWith(TALKS, ['v-1', 'aaaaaaaaaa2', 'doc-x']);
    expect(result.matched).toBe(2);
    expect(result.citations[0]).toEqual({ ...ANSWER.citations[0], facets: { conference: 'PyCon US', year: 2026, speakers: ['Ada Lovelace'], event_label: null } });
    expect(result.citations[1].facets).toMatchObject({ conference: 'KubeCon EU' });
    expect(result.citations[2]).toEqual(ANSWER.citations[2]); // no facet, no key
    expect(result.usage).toEqual(ANSWER.usage);
  });

  it('unfiltered: no restrictContentIds, matched null', async () => {
    const prepared = await prepareSearch('talks', { question: 'q' });
    const result = await runSearch(prepared, null, caller, keyCaller);
    expect(mockQuery.mock.calls[0][0]).not.toHaveProperty('restrictContentIds');
    expect(result.matched).toBeNull();
  });

  it('facets failing never fails a paid answer', async () => {
    mockFacets.mockRejectedValue(new Error('db down'));
    const prepared = await prepareSearch('talks', { question: 'q' });
    const result = await runSearch(prepared, null, caller, keyCaller);
    expect(result.answer).toBe('Evals first.');
    expect(result.citations.every(c => c.facets === undefined)).toBe(true);
  });
});

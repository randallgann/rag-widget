import { describe, it, expect, jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';

/**
 * TC3 (TALKS_COLLECTION_PLAN.md §11.2.2): the Conference Talks search adapter. Filters are
 * validated (a 400 that lists the valid values), each filter and their combination becomes one
 * scoped SQL query over talk_metadata (speakers by ILIKE on any element, LIKE characters escaped),
 * no filter is no restriction, and facets are keyed by both ids of a video. The SQL runner is a
 * fake that records each query.
 */

import { CONFERENCE_CACHE_MS, containsPattern, createTalksAdapter, SqlRunner, TALK_CONFERENCES, validateTalkFilters } from '../../../../src/services/search/adapters/talks';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';

const COLLECTION = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';

function fakeRunner(rows: Array<Record<string, unknown>> = []) {
  const calls: Array<{ sql: string; replacements: Record<string, unknown> }> = [];
  const run = jest.fn<SqlRunner>(async (sql, replacements) => {
    calls.push({ sql, replacements });
    return rows;
  });
  return { run, calls };
}

function problemOf(fn: () => unknown): ProblemError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ProblemError) return error;
    throw error;
  }
  throw new Error('expected a ProblemError');
}

describe('the conferences', () => {
  it('are the ten sources with a take, in §3 order, each once (AGNTCon at take 0 is not one)', () => {
    expect(TALK_CONFERENCES).toEqual([
      'ai-engineer-worlds-fair', 'ai-engineer-europe', 'kubecon-eu', 'google-cloud-next', 'microsoft-build',
      'pycon-us', 'google-io', 'code-with-claude', 'openai-devday', 'langchain-interrupt',
    ]);
  });

  it('the mcp-shim search_talks tool lists none of them (TALKS_INGEST_AGENT P1: /v1 validates from data)', () => {
    const tools = fs.readFileSync(path.resolve(__dirname, '../../../../mcp-shim/src/tools.ts'), 'utf8');
    expect(tools).not.toContain('TALK_CONFERENCE_SLUGS');
    for (const slug of TALK_CONFERENCES) expect(tools).not.toContain(`'${slug}'`);
  });
});

describe('validateTalkFilters', () => {
  it('absent filters are none', () => {
    expect(validateTalkFilters(undefined)).toEqual({});
    expect(validateTalkFilters(null)).toEqual({});
    expect(validateTalkFilters({})).toEqual({});
  });

  it('keeps valid values; trims the speaker', () => {
    expect(validateTalkFilters({ conference: 'pycon-us', year: 2026, speaker: '  Lovelace ' }))
      .toEqual({ conference: 'pycon-us', year: 2026, speaker: 'Lovelace' });
  });

  it('a conference outside the given list is a 400 that lists it; without a list only its shape is checked', () => {
    const problem = problemOf(() => validateTalkFilters({ conference: 'nope' }, ['langchain-interrupt', 'pycon-us']));
    expect(problem.status).toBe(400);
    expect(problem.errors).toEqual([{ field: 'filters.conference', message: 'must be one of: langchain-interrupt, pycon-us' }]);
    expect(validateTalkFilters({ conference: 'nope' })).toEqual({ conference: 'nope' });
  });

  it.each([
    ['not an object', 'pycon-us', 'filters'],
    ['an array', ['pycon-us'], 'filters'],
    ['an unknown filter', { venue: 'x' }, 'filters.venue'],
    ['a year that is not an integer', { year: 2026.5 }, 'filters.year'],
    ['a year as a string', { year: '2026' }, 'filters.year'],
    ['an empty speaker', { speaker: '   ' }, 'filters.speaker'],
    ['a speaker that is too long', { speaker: 'x'.repeat(201) }, 'filters.speaker'],
    ['a conference that is not a string', { conference: 7 }, 'filters.conference'],
  ])('%s is a 400 on %s', (_label, filters, field) => {
    const problem = problemOf(() => validateTalkFilters(filters));
    expect(problem.status).toBe(400);
    expect(problem.errors?.map(e => e.field)).toContain(field);
  });

  it('every problem is reported at once', () => {
    expect(problemOf(() => validateTalkFilters({ conference: 'nope', year: 'x', venue: 1 }, ['pycon-us'])).errors?.map(e => e.field))
      .toEqual(['filters.venue', 'filters.conference', 'filters.year']);
  });
});

describe('validate: the conference list comes from talk_metadata (TALKS_INGEST_AGENT P1)', () => {
  const LIST_SQL = 'SELECT DISTINCT conference_slug FROM talk_metadata WHERE collection_id = :collectionId ORDER BY conference_slug';
  const slugs = (...names: string[]) => names.map(conference_slug => ({ conference_slug }));

  it('a slug the collection has passes, after one scoped query', async () => {
    const { run, calls } = fakeRunner(slugs('langchain-interrupt', 'pycon-us'));
    await expect(createTalksAdapter(run).validate({ conference: 'pycon-us', year: 2026 }, COLLECTION))
      .resolves.toEqual({ conference: 'pycon-us', year: 2026 });
    expect(calls).toEqual([{ sql: LIST_SQL, replacements: { collectionId: COLLECTION } }]);
  });

  it('an unknown slug is a 400 that lists the collection\'s slugs', async () => {
    const { run } = fakeRunner(slugs('langchain-interrupt', 'pycon-us'));
    await expect(createTalksAdapter(run).validate({ conference: 'nope' }, COLLECTION)).rejects.toMatchObject({
      status: 400, errors: [{ field: 'filters.conference', message: 'must be one of: langchain-interrupt, pycon-us' }],
    });
  });

  it('a conference that is in the data but not in the curate seed passes: no code change for a new conference', async () => {
    expect(TALK_CONFERENCES).not.toContain('qcon-ai-boston');
    const { run } = fakeRunner(slugs('qcon-ai-boston'));
    await expect(createTalksAdapter(run).validate({ conference: 'qcon-ai-boston' }, COLLECTION)).resolves.toEqual({ conference: 'qcon-ai-boston' });
  });

  it('caches each collection\'s list for five minutes', async () => {
    let now = 1_000_000;
    const { run } = fakeRunner(slugs('pycon-us'));
    const adapter = createTalksAdapter(run, () => now);
    await adapter.validate({ conference: 'pycon-us' }, COLLECTION);
    now += CONFERENCE_CACHE_MS - 1;
    await adapter.validate({ conference: 'pycon-us' }, COLLECTION);
    expect(run).toHaveBeenCalledTimes(1);
    await adapter.validate({ conference: 'pycon-us' }, 'another-collection');
    expect(run).toHaveBeenCalledTimes(2);
    now += 1;
    await adapter.validate({ conference: 'pycon-us' }, COLLECTION);
    expect(run).toHaveBeenCalledTimes(3);
    expect(CONFERENCE_CACHE_MS).toBe(5 * 60 * 1000);
  });

  it('no conference filter, or a shape error, makes no query', async () => {
    const { run } = fakeRunner(slugs('pycon-us'));
    const adapter = createTalksAdapter(run);
    await expect(adapter.validate({ year: 2026 }, COLLECTION)).resolves.toEqual({ year: 2026 });
    await expect(adapter.validate(undefined, COLLECTION)).resolves.toEqual({});
    await expect(adapter.validate({ conference: 'pycon-us', year: 'x' }, COLLECTION)).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it('a list that cannot be read is a 503, not a 400 and not a pass', async () => {
    const run = jest.fn<SqlRunner>(async () => { throw new Error('connection refused'); });
    await expect(createTalksAdapter(run).validate({ conference: 'pycon-us' }, COLLECTION)).rejects.toMatchObject({ status: 503 });
  });

  it('the filter field carries no static list', () => {
    const field = createTalksAdapter(fakeRunner().run).filterFields.find(f => f.name === 'conference');
    expect(field).toEqual({ name: 'conference', type: 'string', description: 'A conference slug, as returned in facets.' });
  });
});

describe('resolve', () => {
  it('no filter: null (the whole collection), and no query', async () => {
    const { run } = fakeRunner();
    expect(await createTalksAdapter(run).resolve(COLLECTION, {})).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['conference', { conference: 'pycon-us' }, ['tm.conference_slug = :conference'], { conference: 'pycon-us' }],
    ['year', { year: 2026 }, ['tm.year = :year'], { year: 2026 }],
    ['speaker', { speaker: 'Lovelace' }, ['unnest(tm.speakers)', 's.name ILIKE :speaker'], { speaker: '%Lovelace%' }],
  ])('%s: one scoped query', async (_label, filters, fragments, replacements) => {
    const { run, calls } = fakeRunner();
    await createTalksAdapter(run).resolve(COLLECTION, filters);
    expect(calls).toHaveLength(1);
    const { sql } = calls[0];
    expect(sql).toContain('FROM talk_metadata tm JOIN videos v ON v.id = tm.video_id');
    expect(sql).toContain('tm.collection_id = :collectionId AND v.channel_id = :collectionId');
    for (const f of fragments) expect(sql).toContain(f);
    expect(calls[0].replacements).toEqual({ collectionId: COLLECTION, ...replacements });
  });

  it('combined filters are ANDed in one query', async () => {
    const { run, calls } = fakeRunner();
    await createTalksAdapter(run).resolve(COLLECTION, { conference: 'kubecon-eu', year: 2026, speaker: 'Kelsey' });
    const where = calls[0].sql.split('WHERE ')[1];
    expect(where.split(' AND ').length).toBeGreaterThanOrEqual(5);
    expect(calls[0].replacements).toEqual({ collectionId: COLLECTION, conference: 'kubecon-eu', year: 2026, speaker: '%Kelsey%' });
  });

  it('returns both ids for each video; an empty match is empty lists', async () => {
    const { run } = fakeRunner([
      { video_id: 'v-1', youtube_id: 'aaaaaaaaaa1' },
      { video_id: 'v-2', youtube_id: null },
    ]);
    expect(await createTalksAdapter(run).resolve(COLLECTION, { year: 2026 })).toEqual({ videoIds: ['v-1', 'v-2'], youtubeIds: ['aaaaaaaaaa1'] });
    expect(await createTalksAdapter(fakeRunner([]).run).resolve(COLLECTION, { year: 1999 })).toEqual({ videoIds: [], youtubeIds: [] });
  });

  it('speaker matching escapes LIKE characters, so a name is matched literally', () => {
    expect(containsPattern('Ada')).toBe('%Ada%');
    expect(containsPattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });
});

describe('facets', () => {
  it('reads only this collection and keys each facet by videos.id and youtube_id', async () => {
    const { run, calls } = fakeRunner([
      { video_id: 'v-1', youtube_id: 'aaaaaaaaaa1', conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, speakers: ['Ada Lovelace'], event_label: null },
      { video_id: 'v-2', youtube_id: 'aaaaaaaaaa2', conference: 'Code with Claude', conference_slug: 'code-with-claude', year: 2026, speakers: null, event_label: 'London' },
    ]);
    const facets = await createTalksAdapter(run).facets(COLLECTION, ['v-1', 'aaaaaaaaaa2', 'v-1', '']);
    expect(calls[0].replacements).toEqual({ collectionId: COLLECTION, ids: ['v-1', 'aaaaaaaaaa2'] });
    expect(calls[0].sql).toContain('tm.collection_id = :collectionId AND v.channel_id = :collectionId');
    expect(facets.get('v-1')).toEqual({ conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, speakers: ['Ada Lovelace'], event_label: null });
    expect(facets.get('aaaaaaaaaa1')).toBe(facets.get('v-1'));
    expect(facets.get('aaaaaaaaaa2')).toMatchObject({ speakers: [], event_label: 'London' });
  });

  it('no ids: no query', async () => {
    const { run } = fakeRunner();
    expect((await createTalksAdapter(run).facets(COLLECTION, [])).size).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });
});

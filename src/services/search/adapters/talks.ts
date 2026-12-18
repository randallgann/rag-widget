import { problems, ProblemError, ProblemFieldError } from '../../../api/middlewares/problemDetails';
import { TALK_SOURCES } from '../../../scripts/talks/sources';
import type { SearchAdapter, SearchFilterField, SearchRestriction, SearchSummary } from '../houseCollections';

/**
 * The Conference Talks adapter (TC3; TALKS_COLLECTION_PLAN.md §11.2): filters on talk_metadata
 * (TC2) by conference slug, year and speaker, and gives each citation its talk's conference, year,
 * speakers and event label. Only talks of the given collection are ever read.
 */

export interface TalkFilters {
  conference?: string;
  year?: number;
  speaker?: string;
}

/**
 * The curate seed's conferences, in §3 order: every source with a take, each slug once. Not the list a filter is
 * checked against (TALKS_INGEST_AGENT P1): that comes from the collection's talk_metadata, so a new conference
 * needs no code change. Kept for the summary's display order.
 */
export const TALK_CONFERENCES: readonly string[] = [...new Set(TALK_SOURCES.filter(s => s.take > 0).map(s => s.conference_slug))];

export const MAX_SPEAKER_LENGTH = 200;

const FIELDS: readonly SearchFilterField[] = [
  { name: 'conference', type: 'string', description: 'A conference slug, as returned in facets.' },
  { name: 'year', type: 'integer', description: 'The year of the conference.' },
  { name: 'speaker', type: 'string', description: 'Part of a speaker name, case-insensitive. Speakers are known for about half the talks.' },
];

/** A raw query: the SQL with :named replacements, returning plain rows. */
export type SqlRunner = (sql: string, replacements: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;

const defaultRunner: SqlRunner = async (sql, replacements) => {
  // Lazy: suites that mock config/db must not load it unless a search runs.
  const [{ default: sequelize }, { QueryTypes }] = await Promise.all([import('../../../config/db'), import('sequelize')]);
  return sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<Array<Record<string, unknown>>>;
};

/** A LIKE pattern matching `text` anywhere, with LIKE's own characters escaped (the default escape is \). */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, c => `\\${c}`)}%`;
}

/** How long a collection's conference list is cached (TALKS_INGEST_AGENT P1). */
export const CONFERENCE_CACHE_MS = 5 * 60 * 1000;

/**
 * The filters, checked for shape; `conferences`, when given, is the collection's conference list, and a
 * conference outside it is a 400 naming that list. The adapter passes the live list (see createTalksAdapter).
 */
export function validateTalkFilters(filters: unknown, conferences?: readonly string[]): TalkFilters {
  if (filters === undefined || filters === null) return {};
  if (typeof filters !== 'object' || Array.isArray(filters)) {
    throw problems.badRequest('filters must be an object.', [{ field: 'filters', message: 'an object with conference, year and/or speaker' }]);
  }
  const f = filters as Record<string, unknown>;
  const errors: ProblemFieldError[] = [];
  for (const key of Object.keys(f)) {
    if (!FIELDS.some(field => field.name === key)) {
      errors.push({ field: `filters.${key}`, message: `unknown filter; the filters are ${FIELDS.map(field => field.name).join(', ')}` });
    }
  }
  const out: TalkFilters = {};
  if (f.conference !== undefined) {
    if (typeof f.conference !== 'string' || !f.conference) {
      errors.push({ field: 'filters.conference', message: 'must be a conference slug, as returned in facets' });
    } else if (conferences && !conferences.includes(f.conference)) {
      errors.push({ field: 'filters.conference', message: `must be one of: ${conferences.join(', ')}` });
    } else {
      out.conference = f.conference;
    }
  }
  if (f.year !== undefined) {
    if (typeof f.year !== 'number' || !Number.isInteger(f.year) || f.year < 1900 || f.year > 2999) {
      errors.push({ field: 'filters.year', message: 'must be a four-digit integer year' });
    } else {
      out.year = f.year;
    }
  }
  if (f.speaker !== undefined) {
    const speaker = typeof f.speaker === 'string' ? f.speaker.trim() : '';
    if (!speaker || speaker.length > MAX_SPEAKER_LENGTH) {
      errors.push({ field: 'filters.speaker', message: `must be a non-empty string of at most ${MAX_SPEAKER_LENGTH} characters` });
    } else {
      out.speaker = speaker;
    }
  }
  if (errors.length > 0) {
    throw problems.badRequest('The search filters are not valid.', errors);
  }
  return out;
}

export function createTalksAdapter(run: SqlRunner = defaultRunner, now: () => number = Date.now): SearchAdapter<TalkFilters> {
  // The collection's conference slugs, from its talk_metadata, cached per collection for CONFERENCE_CACHE_MS.
  // The metadata script runs in another process, so an apply cannot clear this cache: a new conference is
  // accepted within five minutes of its rows landing.
  const conferenceCache = new Map<string, { slugs: string[]; at: number }>();
  async function conferenceSlugs(collectionId: string): Promise<string[]> {
    const hit = conferenceCache.get(collectionId);
    if (hit && now() - hit.at < CONFERENCE_CACHE_MS) return hit.slugs;
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await run('SELECT DISTINCT conference_slug FROM talk_metadata WHERE collection_id = :collectionId ORDER BY conference_slug', { collectionId });
    } catch {
      throw new ProblemError({ status: 503, title: 'Service unavailable', detail: 'The talks search cannot check its conference list right now.', typeSlug: 'search-unavailable' });
    }
    const slugs = rows.map(r => String(r.conference_slug));
    conferenceCache.set(collectionId, { slugs, at: now() });
    return slugs;
  }

  return {
    filterFields: FIELDS,
    async validate(filters: unknown, collectionId: string): Promise<TalkFilters> {
      const shaped = validateTalkFilters(filters); // every shape error first, with no query
      if (shaped.conference === undefined) return shaped;
      return validateTalkFilters(filters, await conferenceSlugs(collectionId));
    },

    async resolve(collectionId: string, filters: TalkFilters): Promise<SearchRestriction | null> {
      if (filters.conference === undefined && filters.year === undefined && filters.speaker === undefined) {
        return null;
      }
      const where = ['tm.collection_id = :collectionId', 'v.channel_id = :collectionId'];
      const replacements: Record<string, unknown> = { collectionId };
      if (filters.conference !== undefined) {
        where.push('tm.conference_slug = :conference');
        replacements.conference = filters.conference;
      }
      if (filters.year !== undefined) {
        where.push('tm.year = :year');
        replacements.year = filters.year;
      }
      if (filters.speaker !== undefined) {
        where.push('EXISTS (SELECT 1 FROM unnest(tm.speakers) AS s(name) WHERE s.name ILIKE :speaker)');
        replacements.speaker = containsPattern(filters.speaker);
      }
      const rows = await run(
        `SELECT v.id AS video_id, v.youtube_id FROM talk_metadata tm JOIN videos v ON v.id = tm.video_id WHERE ${where.join(' AND ')} ORDER BY v.id`,
        replacements,
      );
      return {
        videoIds: rows.map(r => String(r.video_id)),
        youtubeIds: rows.map(r => r.youtube_id).filter((id): id is string => typeof id === 'string' && id.length > 0),
      };
    },

    /**
     * The page's header and filter values (#51): the talks with metadata in this collection, per
     * conference (in §3 order, labelled with the conference name) and the years. One query.
     */
    async summary(collectionId: string): Promise<SearchSummary> {
      const rows = await run(
        'SELECT tm.conference_slug, MIN(tm.conference) AS conference, tm.year, COUNT(*)::int AS n '
        + 'FROM talk_metadata tm JOIN videos v ON v.id = tm.video_id '
        + 'WHERE tm.collection_id = :collectionId AND v.channel_id = :collectionId '
        + 'GROUP BY tm.conference_slug, tm.year',
        { collectionId },
      );
      const bySlug = new Map<string, { slug: string; label: string; count: number }>();
      const years = new Set<number>();
      let count = 0;
      for (const r of rows) {
        const slug = String(r.conference_slug);
        const n = Number(r.n) || 0;
        count += n;
        years.add(Number(r.year));
        const entry = bySlug.get(slug) ?? { slug, label: String(r.conference), count: 0 };
        entry.count += n;
        bySlug.set(slug, entry);
      }
      const order = (slug: string) => {
        const i = TALK_CONFERENCES.indexOf(slug);
        return i === -1 ? TALK_CONFERENCES.length : i;
      };
      const conferences = [...bySlug.values()].sort((a, b) => order(a.slug) - order(b.slug) || a.slug.localeCompare(b.slug));
      const sortedYears = [...years].filter(Number.isFinite).sort((a, b) => a - b);
      const yearText = sortedYears.length === 1 ? `${sortedYears[0]}` : sortedYears.length > 1 ? `${sortedYears[0]}–${sortedYears[sortedYears.length - 1]}` : '';
      return {
        count,
        // NO_COUNT: no claimed number in the prose (the talks keep growing); count and conferences[].count stay as data (R1)
        tagline: yearText ? `Ask the ${yearText} conference talks` : 'Ask the conference talks',
        conferences,
        years: sortedYears,
      };
    },

    async facets(collectionId: string, sourceIds: string[]): Promise<Map<string, Record<string, unknown>>> {
      const facets = new Map<string, Record<string, unknown>>();
      const ids = [...new Set(sourceIds.filter(id => typeof id === 'string' && id.length > 0))];
      if (ids.length === 0) return facets;
      const rows = await run(
        'SELECT v.id AS video_id, v.youtube_id, tm.conference, tm.conference_slug, tm.year, tm.speakers, tm.event_label '
        + 'FROM talk_metadata tm JOIN videos v ON v.id = tm.video_id '
        + 'WHERE tm.collection_id = :collectionId AND v.channel_id = :collectionId AND (v.id::text IN (:ids) OR v.youtube_id IN (:ids))',
        { collectionId, ids },
      );
      for (const r of rows) {
        const facet = {
          conference: r.conference,
          conference_slug: r.conference_slug,
          year: r.year,
          speakers: Array.isArray(r.speakers) ? r.speakers : [],
          event_label: r.event_label ?? null,
        };
        facets.set(String(r.video_id), facet);
        if (typeof r.youtube_id === 'string' && r.youtube_id) facets.set(r.youtube_id, facet);
      }
      return facets;
    },
  };
}

export const talksAdapter = createTalksAdapter();

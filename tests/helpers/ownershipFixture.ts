/**
 * ownershipFixture — the where-EVALUATING model fake + the seeded ownership fixture (Phase 25 / F-04).
 *
 * WHY THIS EXISTS
 * ───────────────
 * This repo's Jest suite has NO real-DB path. Controller tests `jest.mock('@/db/models/Widget')` with
 * bare `jest.fn()`s, so a `Widget.count` mock returning `3` returns `3` NO MATTER WHAT `where` the
 * controller passed. That is the exact mechanism by which an F-04 count test can be green while proving
 * nothing: the buggy query and the fixed query hit the same canned mock and get the same canned number.
 *
 * So this fake *evaluates the where-clause* against seeded rows. In particular it reproduces
 * Sequelize's EMPTY-ARRAY behavior (`where: { channelId: [] }` renders `IN (NULL)` and matches NOTHING),
 * without which `widgetController.getWidgets`' variant of F-04 is invisible to any test.
 *
 * 🔴 BUT A HAND-WRITTEN FAKE IS A *BELIEF ABOUT* SEQUELIZE, NOT SEQUELIZE.
 * Nothing inside Jest can falsify it. `scripts/validate-f04-queries.sh` is the independent oracle:
 * real Sequelize against a throwaway Postgres. If the oracle and this fake ever disagree,
 * THE FAKE IS WRONG.
 *
 *     npm run validate:f04            # buggy-vs-fixed, all 3 F-04 sites, real Sequelize
 *     npm run validate:f04:self-test  # proves the oracle itself can reject a bad seed
 *
 * IF YOU EDIT `matchesWhere`, RUN THE ORACLE. It needs Docker, so it is deliberately NOT part of
 * `npm test` — which means a drift between this fake and real Sequelize will leave the Jest suite
 * fully green. That is the whole reason the oracle exists.
 *
 * NOTE ON `order`: the fake ignores `order` / `attributes` / `include` — they do not change WHICH rows
 * match. Rows come back in SEED ORDER, so the fixture is seeded in the order the controllers'
 * `order: [['createdAt','ASC']]` would produce.
 */

import { Op } from 'sequelize';

// ---------------------------------------------------------------------------
// Row types (only the columns the four controllers actually read).
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  auth0Id: string;
  email: string;
}

export interface ChannelRow {
  id: string;
  name: string;
  userId: string;
  // channels.kind (migration 015); every seeded row is a YouTube channel, the column's default
  kind: 'channel' | 'collection';
  status: string;
  contextId: string | null;
  knowledgeContextId: string | null;
}

export interface WidgetRow {
  id: string;
  name: string;
  userId: string | null;
  channelId: string | null;
  knowledgeContextId: string | null;
  slug: string | null;
  status: string;
}

export interface VideoRow {
  id: string;
  channelId: string;
}

export interface ContentSourceRow {
  id: string;
  widgetId: string;
}

export interface KnowledgeContextRow {
  id: string;
  userId: string;
  contextId: string;
  displayName: string | null;
  origin: string;
}

export interface OwnershipFixture {
  users: UserRow[];
  channels: ChannelRow[];
  widgets: WidgetRow[];
  videos: VideoRow[];
  contentSources: ContentSourceRow[];
  knowledgeContexts: KnowledgeContextRow[];
}

// ---------------------------------------------------------------------------
// matchesWhere — the fake's whole reason to exist.
//
// Supported clause forms (exactly the ones the four controllers use — no more):
//   { key: scalar }        -> row[key] === scalar
//   { key: null }          -> row[key] == null
//   { key: [] | [a, b] }   -> array membership; AN EMPTY ARRAY MATCHES NOTHING (Sequelize's IN (NULL))
//   { [Op.or]: [a, b] }    -> logical OR
// Anything else throws, loudly — a fake that silently ignores a clause it does not understand would
// answer "matches" for a query it never evaluated, which is the failure this whole file exists to kill.
// ---------------------------------------------------------------------------
export function matchesWhere(row: Record<string, unknown>, where?: unknown): boolean {
  if (where === undefined || where === null) return true;
  const clause = where as Record<string | symbol, unknown>;

  // Reject any symbol operator we do not implement, rather than silently ignoring it.
  for (const sym of Object.getOwnPropertySymbols(clause)) {
    if (sym !== (Op.or as unknown as symbol)) {
      throw new Error(`matchesWhere: unsupported operator ${String(sym)}`);
    }
  }

  for (const key of Object.keys(clause)) {
    const expected = clause[key];
    const actual = (row as Record<string, unknown>)[key];

    if (expected === null || expected === undefined) {
      if (actual !== null && actual !== undefined) return false;
      continue;
    }
    if (Array.isArray(expected)) {
      // 🔴 THE IN (NULL) CASE. Sequelize renders `IN (NULL)` for an empty array, which matches no row —
      // not even a row whose column IS NULL. This single line is what makes widgetController's variant
      // of F-04 (no short-circuit, `[]` straight into the query) visible to a test at all.
      if (expected.length === 0) return false;
      if (!expected.includes(actual)) return false;
      continue;
    }
    if (typeof expected === 'object') {
      throw new Error(`matchesWhere: unsupported nested clause for key "${key}"`);
    }
    if (actual !== expected) return false;
  }

  const orClauses = clause[Op.or as unknown as symbol];
  if (orClauses !== undefined) {
    if (!Array.isArray(orClauses)) {
      throw new Error('matchesWhere: Op.or must be an array of clauses');
    }
    if (!orClauses.some((c) => matchesWhere(row, c))) return false;
  }

  return true;
}

export interface ModelFake {
  count(options?: { where?: unknown }): Promise<number>;
  findAll(options?: { where?: unknown }): Promise<Record<string, unknown>[]>;
  findOne(options?: { where?: unknown }): Promise<Record<string, unknown> | null>;
}

/** An in-memory stand-in for a Sequelize model that ACTUALLY EVALUATES the where-clause. */
export function makeModelFake<T extends Record<string, unknown>>(rows: T[]): ModelFake {
  const select = (options?: { where?: unknown }): T[] =>
    rows.filter((r) => matchesWhere(r, options?.where));

  return {
    async count(options?: { where?: unknown }) {
      return select(options).length;
    },
    async findAll(options?: { where?: unknown }) {
      // Clones — mutating a result must not corrupt the fixture.
      return select(options).map((r) => ({ ...r }));
    },
    async findOne(options?: { where?: unknown }) {
      const hits = select(options);
      return hits.length > 0 ? { ...hits[0] } : null;
    },
  };
}

// ---------------------------------------------------------------------------
// THE FIXTURE. The arithmetic here is load-bearing — see the table in 25-01-PLAN.md.
//
//  | User | Channels | Widgets owned                                    | buggyRule | fixedRule |
//  | UA   | CH1, CH2 | WA1(ch1,ua) WA2(standalone,ua) WA3(standalone,ua) |     2     |     4     |
//  |      |          | WA4(ch1, userId NULL)  <- the legacy row          |           |           |
//  | UB   | (none)   | WB1, WB2 (both standalone, ub)                    |     0     |     2     |
//  | UC   | CH3      | WC1 (ch3, uc)                                     |     1     |     1     |  <- control
//
// WA4 is NOT removable: a legacy widget with user_id NULL, reachable ONLY through the OR's *channel*
// arm. Its presence is what stops a future "simplification" to a userId-only query from silently
// dropping every such row — and it is why buggyRule(UA) is 2, not 1.
// ---------------------------------------------------------------------------
export function seedOwnership(): OwnershipFixture {
  return {
    users: [
      { id: 'ua', auth0Id: 'auth0|ua', email: 'ua@example.com' },
      { id: 'ub', auth0Id: 'auth0|ub', email: 'ub@example.com' },
      { id: 'uc', auth0Id: 'auth0|uc', email: 'uc@example.com' },
      // UN owns the ORPHAN channel: a row the 013/014 backfill could not reach. The overview must
      // emit null for its identity and warn — never derive a value.
      { id: 'un', auth0Id: 'auth0|un', email: 'un@example.com' },
    ],
    channels: [
      // CH1's name is DELIBERATELY different from kc1's displayName ('AI News'). If they matched,
      // "always use the channel name" would be an UNDETECTABLE mutation of the overview controller.
      { id: 'ch1', name: 'UC Berkeley AI', userId: 'ua', kind: 'channel', status: 'active', contextId: 'ai-news', knowledgeContextId: 'kc1' },
      // CH2's KC row has displayName: null -> the overview must fall back to the CHANNEL's name.
      { id: 'ch2', name: 'Claude', userId: 'ua', kind: 'channel', status: 'active', contextId: 'claude', knowledgeContextId: 'kc2' },
      { id: 'ch3', name: 'UC Channel', userId: 'uc', kind: 'channel', status: 'active', contextId: 'uc-ctx', knowledgeContextId: 'kc3' },
      { id: 'ch4', name: 'Orphan Channel', userId: 'un', kind: 'channel', status: 'active', contextId: null, knowledgeContextId: null },
    ],
    widgets: [
      { id: 'wa1', name: 'WA1 channel-bound', userId: 'ua', channelId: 'ch1', knowledgeContextId: 'kc1', slug: null, status: 'active' },
      { id: 'wa2', name: 'WA2 standalone', userId: 'ua', channelId: null, knowledgeContextId: null, slug: 'wa2-slug', status: 'active' },
      { id: 'wa3', name: 'WA3 standalone', userId: 'ua', channelId: null, knowledgeContextId: null, slug: 'wa3-slug', status: 'active' },
      // 🔴 THE LEGACY ROW: user_id NULL, channel_id -> UA's channel. Only the OR's channel arm sees it.
      { id: 'wa4', name: 'WA4 legacy', userId: null, channelId: 'ch1', knowledgeContextId: 'kc1', slug: null, status: 'active' },
      { id: 'wb1', name: 'WB1 standalone', userId: 'ub', channelId: null, knowledgeContextId: null, slug: 'wb1-slug', status: 'active' },
      { id: 'wb2', name: 'WB2 standalone', userId: 'ub', channelId: null, knowledgeContextId: null, slug: 'wb2-slug', status: 'active' },
      { id: 'wc1', name: 'WC1 channel-bound', userId: 'uc', channelId: 'ch3', knowledgeContextId: 'kc3', slug: null, status: 'active' },
    ],
    videos: [
      { id: 'v1', channelId: 'ch1' },
      { id: 'v2', channelId: 'ch1' },
      { id: 'v3', channelId: 'ch1' },
      { id: 'v4', channelId: 'ch2' },
      { id: 'v5', channelId: 'ch2' },
    ],
    // 3 on WA2, ZERO on WA3 — one non-zero and one zero, so a `count || '—'` bug is detectable.
    contentSources: [
      { id: 'cs1', widgetId: 'wa2' },
      { id: 'cs2', widgetId: 'wa2' },
      { id: 'cs3', widgetId: 'wa2' },
    ],
    knowledgeContexts: [
      { id: 'kc1', userId: 'ua', contextId: 'ai-news', displayName: 'AI News', origin: 'channel' },
      { id: 'kc2', userId: 'ua', contextId: 'claude', displayName: null, origin: 'channel' },
      { id: 'kc3', userId: 'uc', contextId: 'uc-ctx', displayName: 'UC Context', origin: 'channel' },
    ],
  };
}

/** Memoized so a jest.mock factory and the test body see THE SAME rows. */
let shared: OwnershipFixture | null = null;
export function sharedFixture(): OwnershipFixture {
  if (!shared) shared = seedOwnership();
  return shared;
}

/** Wires every model the four controllers touch to the shared fixture. */
export function makeModelFakes(fixture: OwnershipFixture = sharedFixture()) {
  return {
    Channel: makeModelFake(fixture.channels as unknown as Record<string, unknown>[]),
    Widget: makeModelFake(fixture.widgets as unknown as Record<string, unknown>[]),
    Video: makeModelFake(fixture.videos as unknown as Record<string, unknown>[]),
    ContentSource: makeModelFake(fixture.contentSources as unknown as Record<string, unknown>[]),
    KnowledgeContext: makeModelFake(fixture.knowledgeContexts as unknown as Record<string, unknown>[]),
  };
}

// ---------------------------------------------------------------------------
// THE TWO RULES — as pure functions, BOTH ROUTED THROUGH `matchesWhere`.
//
// They must go through the fake, because the fake is the artifact under scrutiny: the discrimination
// proof would be worthless if it were computed by a *second*, independently-correct filter.
// ---------------------------------------------------------------------------
function channelIdsOf(fixture: OwnershipFixture, userId: string): string[] {
  return fixture.channels
    .filter((c) => matchesWhere(c as unknown as Record<string, unknown>, { userId }))
    .map((c) => c.id);
}

/** The BUG: ownership == "bound to one of my channels". An empty channel list matches nothing. */
export function buggyRule(fixture: OwnershipFixture, userId: string): number {
  const channelIds = channelIdsOf(fixture, userId);
  return fixture.widgets.filter((w) =>
    matchesWhere(w as unknown as Record<string, unknown>, { channelId: channelIds })
  ).length;
}

/** The FIX: ownership == "mine by user_id" OR "bound to one of my channels". */
export function fixedRule(fixture: OwnershipFixture, userId: string): number {
  const channelIds = channelIdsOf(fixture, userId);
  return fixture.widgets.filter((w) =>
    matchesWhere(w as unknown as Record<string, unknown>, {
      [Op.or]: [{ userId }, { channelId: channelIds }],
    })
  ).length;
}

// ---------------------------------------------------------------------------
// 🔴 THE GATES. Both are themselves gated by ownershipFixture.test.ts, which proves each one THROWS
// on a degraded fixture — so an empty-bodied gate cannot pass.
// ---------------------------------------------------------------------------

/**
 * THE EMPTY-FIXTURE TRAP. Every overview/count assertion in this phase would pass VACUOUSLY against a
 * fixture with 0 channels and 0 widgets. Refuse to run in that state.
 */
export function assertSeedSanity(fixture: OwnershipFixture): void {
  const uaChannels = fixture.channels.filter((c) => c.userId === 'ua').map((c) => c.id);
  const ubChannels = fixture.channels.filter((c) => c.userId === 'ub');
  const ucChannels = fixture.channels.filter((c) => c.userId === 'uc').map((c) => c.id);

  const uaBound = fixture.widgets.filter((w) => w.channelId !== null && uaChannels.includes(w.channelId));
  const uaStandalone = fixture.widgets.filter((w) => w.channelId === null && w.userId === 'ua');
  const ubStandalone = fixture.widgets.filter((w) => w.channelId === null && w.userId === 'ub');
  const ucBound = fixture.widgets.filter((w) => w.channelId !== null && ucChannels.includes(w.channelId));
  const ucStandalone = fixture.widgets.filter((w) => w.channelId === null && w.userId === 'uc');

  const problems: string[] = [];
  if (uaChannels.length < 1) problems.push('UA must own >= 1 channel');
  if (uaBound.length < 1) problems.push('UA must own >= 1 channel-bound widget');
  if (uaStandalone.length < 2) problems.push(`UA must own >= 2 standalone widgets (has ${uaStandalone.length})`);
  if (ubChannels.length !== 0) problems.push('UB must own ZERO channels (that is the short-circuit case)');
  if (ubStandalone.length < 1) problems.push('UB must own >= 1 standalone widget');
  if (ucBound.length < 1) problems.push('UC must own >= 1 channel-bound widget');
  if (ucStandalone.length !== 0) problems.push('UC must own ZERO standalone widgets (UC is the CONTROL)');
  if (fixture.widgets.length < 7) problems.push(`fixture must hold >= 7 widgets (has ${fixture.widgets.length})`);

  if (problems.length > 0) {
    throw new Error(
      'SEED SANITY FAILED — the fixture is degenerate, so every assertion against it would be ' +
        `vacuous:\n  - ${problems.join('\n  - ')}`
    );
  }
}

/**
 * THE COUNT-FIX TRAP. A fixture that cannot tell the buggy rule from the fixed rule turns a green
 * suite into a claim rather than evidence. Assert the EXACT numbers — a bare `!==` gate would have
 * waved through this plan's own first-draft arithmetic (which claimed 1 vs 4 for a fixture that
 * actually yields 2 vs 4).
 */
export function assertDiscriminating(fixture: OwnershipFixture): void {
  const expectations: Array<[string, number, number]> = [
    // [userId, expected buggy, expected fixed]
    ['ua', 2, 4],
    ['ub', 0, 2],
    ['uc', 1, 1], // the CONTROL — the fix must change nothing here
  ];

  const problems: string[] = [];
  for (const [userId, wantBuggy, wantFixed] of expectations) {
    const gotBuggy = buggyRule(fixture, userId);
    const gotFixed = fixedRule(fixture, userId);
    if (gotBuggy !== wantBuggy) {
      problems.push(`buggyRule(${userId}) === ${gotBuggy}, expected exactly ${wantBuggy}`);
    }
    if (gotFixed !== wantFixed) {
      problems.push(`fixedRule(${userId}) === ${gotFixed}, expected exactly ${wantFixed}`);
    }
  }

  if (problems.length > 0) {
    throw new Error(
      'DISCRIMINATION FAILED — this fixture cannot distinguish the F-04 bug from its fix, so a green ' +
        `suite would prove nothing:\n  - ${problems.join('\n  - ')}`
    );
  }
}

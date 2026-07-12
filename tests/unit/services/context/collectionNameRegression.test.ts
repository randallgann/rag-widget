/**
 * PHASE 24 — SUCCESS CRITERION 4: THE BEFORE/AFTER COLLECTION-NAME REGRESSION FIXTURE (D-07).
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────
 * 🔴 IF ANY EXPECTED STRING BELOW DOES NOT COME OUT BYTE-IDENTICAL, THE PHASE BROKE D-07.
 *    FIX THE RESOLVER. DO NOT EDIT THE FIXTURE.
 * ─────────────────────────────────────────────────────────────────────────────────────────
 *
 * Every `expected` value here is a HARD-CODED LITERAL — the pre-phase answer, written out by
 * hand. Nothing in this file is computed from `collectionName()`. That is the entire point: a
 * fixture that asks the resolver what it thinks and then asserts the resolver agrees with
 * itself is not an oracle and proves nothing. These strings are the independent oracle.
 *
 * Every case runs TWICE, which is what makes this a PHASE regression test rather than a unit
 * test:
 *
 *   fk-absent  — the pre-migration / projected shape: `knowledgeContextId` is ABSENT from
 *                `dataValues` entirely. The resolver must fall through (FK → KC-2 stored column
 *                → computation) and land on the SAME string.
 *   fk-present — the post-014 shape: the FK is set and points at the row the backfill would
 *                have created. The resolver takes the fast path and must land on the SAME string.
 *
 * Each fixture is labelled with the LIVE PATH it stands for, so a failure names the
 * user-visible thing that broke:
 *   channel chat · widget embed chat · /v1/query · transcript ingest · content-source delete
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// Factory mocks (not automocks) keep src/config/db out of the require graph.
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() },
}));

import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import KnowledgeContext from '../../../../src/db/models/KnowledgeContext';
import {
  CollectionType,
  ContextOrigin,
  collectionName,
  collectionNameForWidget,
  resolveForChannel,
  resolveForWidget,
  refForFolder,
  refForDocumentDefault,
} from '../../../../src/services/context/knowledgeContextResolver';

// ═══════════════════════════════════════════════════════════════════════════════════════════
// THE ACTORS. Fixed ids so the frozen literals below are readable and stable.
// ═══════════════════════════════════════════════════════════════════════════════════════════
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

const CH1_ID = 'c1000000-0000-4000-8000-000000000001'; // foldered channel, stored contextId 'claude'
const CH2_ID = 'c2000000-0000-4000-8000-000000000002'; // folderless legacy channel (F-03)
const CHU2_ID = 'c3000000-0000-4000-8000-000000000003'; // U2's channel — folder slug ALSO 'claude'

const W1_ID = 'd1000000-0000-4000-8000-000000000001'; // channel-bound widget on CH1
const W2_ID = 'd2000000-0000-4000-8000-000000000002'; // standalone widget, slug 'support'
const W3_ID = 'd3000000-0000-4000-8000-000000000003'; // standalone widget, NO slug
const W4_ID = 'd4000000-0000-4000-8000-000000000004'; // 🔴 standalone widget, slug 'claude' — COLLIDES with CH1
const W5_ID = 'd5000000-0000-4000-8000-000000000005'; // unadopted demo widget
const W6_ID = 'd6000000-0000-4000-8000-000000000006'; // adopted demo widget (backfilled era)
const W9_ID = 'd9000000-0000-4000-8000-000000000009'; // 🔴 demo widget created POST-phase, then adopted

// The knowledge_contexts rows migration 014 / the creation paths would have produced.
interface KcRow {
  id: string;
  userId: string;
  contextId: string;
  origin: ContextOrigin;
}
const KC_ROWS: Record<string, KcRow> = {
  'kc-ch1': { id: 'kc-ch1', userId: U1, contextId: 'claude', origin: 'channel' },
  'kc-ch2': { id: 'kc-ch2', userId: U1, contextId: CH2_ID, origin: 'channel' },
  'kc-chu2': { id: 'kc-chu2', userId: U2, contextId: 'claude', origin: 'channel' },
  'kc-w2': { id: 'kc-w2', userId: U1, contextId: 'support', origin: 'widget' },
  'kc-w3': { id: 'kc-w3', userId: U1, contextId: W3_ID, origin: 'widget' },
  'kc-w5': { id: 'kc-w5', userId: DEMO_ACCOUNT_ID, contextId: W5_ID, origin: 'demo' },
  // The ADOPTED widgets: the pair is (adopting user, widget.id) — set by 014's backfill for
  // W6 and by adoptDemoContent for W9. Creation era must not change the answer.
  'kc-w6': { id: 'kc-w6', userId: U1, contextId: W6_ID, origin: 'widget' },
  'kc-w9': { id: 'kc-w9', userId: U1, contextId: W9_ID, origin: 'widget' },
};

const FOLDERS: Record<string, { id: string; slug: string }> = {
  'f-claude': { id: 'f-claude', slug: 'claude' },
  'f-claude-u2': { id: 'f-claude-u2', slug: 'claude' },
};

// ═══════════════════════════════════════════════════════════════════════════════════════════
// INSTANCE BUILDERS. `dataValues` holds EXACTLY the columns the query SELECTed — that presence
// (not truthiness) is what the resolver's per-column gate reads. The fk-absent state omits
// `knowledgeContextId` from the bag ENTIRELY; the fk-present state includes it.
// ═══════════════════════════════════════════════════════════════════════════════════════════
type UpdateMock = jest.Mock<(values: Record<string, unknown>) => Promise<unknown>>;
type MockInstance = { dataValues: Record<string, unknown>; isNewRecord: boolean; update: UpdateMock };

const instance = (dataValues: Record<string, unknown>): MockInstance => {
  const update = jest.fn() as UpdateMock;
  update.mockResolvedValue(undefined);
  return { ...dataValues, dataValues, isNewRecord: false, update } as unknown as MockInstance;
};

type State = 'fk-absent (legacy fallback)' | 'fk-present (post-014)';
const isFkPresent = (state: State): boolean => state.startsWith('fk-present');

/** Add the FK column to the bag only in the fk-present state. */
const withFk = (
  state: State,
  dataValues: Record<string, unknown>,
  kcId: string,
): Record<string, unknown> =>
  isFkPresent(state) ? { ...dataValues, knowledgeContextId: kcId } : dataValues;

// The three channels, rebuilt per state (Channel.findByPk hands these to the widget legacy path).
const buildChannel = (state: State, id: string): MockInstance | null => {
  if (id === CH1_ID) {
    return instance(
      withFk(
        state,
        {
          id: CH1_ID,
          userId: U1,
          name: 'Claude',
          folderId: 'f-claude',
          contextId: 'claude',
          qdrantCollectionName: 'cc-11111111-1111-1111-1111-111111111111-claude-default',
        },
        'kc-ch1',
      ),
    );
  }
  if (id === CH2_ID) {
    // Folderless legacy channel. In the fk-present state its stored contextId is still NULL
    // (a row KC-2 never materialized) — 014 backfilled the registry from the COMPUTED value.
    // Both states must still answer `cc-{U1}-{CH2_ID}-default`.
    return instance(
      withFk(
        state,
        {
          id: CH2_ID,
          userId: U1,
          name: 'Legacy',
          folderId: null,
          contextId: null,
          qdrantCollectionName: null,
        },
        'kc-ch2',
      ),
    );
  }
  if (id === CHU2_ID) {
    return instance(
      withFk(
        state,
        {
          id: CHU2_ID,
          userId: U2,
          name: 'Claude (U2)',
          folderId: 'f-claude-u2',
          contextId: null,
          qdrantCollectionName: null,
        },
        'kc-chu2',
      ),
    );
  }
  return null;
};

let currentState: State;

beforeEach(() => {
  jest.clearAllMocks();

  (KnowledgeContext.findByPk as unknown as jest.Mock<(id: string) => Promise<KcRow | null>>)
    .mockImplementation(async (id: string) => KC_ROWS[id] ?? null);
  (KnowledgeContext.findOne as unknown as jest.Mock<(o: unknown) => Promise<KcRow | null>>)
    .mockResolvedValue(KC_ROWS['kc-ch1']);
  (KnowledgeContext.bulkCreate as unknown as jest.Mock<(r: unknown, o?: unknown) => Promise<unknown[]>>)
    .mockResolvedValue([]);

  (Folder.findByPk as unknown as jest.Mock<(id: string) => Promise<unknown>>)
    .mockImplementation(async (id: string) => FOLDERS[id] ?? null);

  (Channel.findByPk as unknown as jest.Mock<(id: string) => Promise<unknown>>)
    .mockImplementation(async (id: string) => buildChannel(currentState, id));
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// 🔴 THE FROZEN TABLE. `expected` values are HAND-WRITTEN LITERALS — the pre-phase answers.
//    They are never interpolated from U1/DEMO_ACCOUNT_ID and never computed from the resolver.
// ═══════════════════════════════════════════════════════════════════════════════════════════
interface Fixture {
  name: string;
  /** The live path this row stands for. */
  path: string;
  expected: { default: string; memory: string };
  build: (state: State) => {
    inst: MockInstance;
    nameFor: (type: CollectionType) => Promise<string>;
  };
}

const channelFixture = (id: string) => (state: State) => {
  const inst = buildChannel(state, id) as MockInstance;
  return {
    inst,
    nameFor: async (type: CollectionType) =>
      collectionName(await resolveForChannel(inst as never), type),
  };
};

const widgetFixture =
  (dataValues: Record<string, unknown>, kcId: string) =>
  (state: State) => {
    const inst = instance(withFk(state, dataValues, kcId));
    return {
      inst,
      nameFor: (type: CollectionType) => collectionNameForWidget(inst as never, type),
    };
  };

const FIXTURES: Fixture[] = [
  // ── CHANNELS ────────────────────────────────────────────────────────────────────────────
  {
    name: 'foldered channel (stored contextId "claude")',
    path: 'channel chat / /v1/query / transcript ingest (video branch)',
    expected: {
      default: 'cc-11111111-1111-1111-1111-111111111111-claude-default',
      memory: 'cc-11111111-1111-1111-1111-111111111111-claude-memory',
    },
    build: channelFixture(CH1_ID),
  },
  {
    name: 'folderless legacy channel (F-03: contextId falls back to the channel id)',
    path: 'channel chat / /v1/query',
    expected: {
      default:
        'cc-11111111-1111-1111-1111-111111111111-c2000000-0000-4000-8000-000000000002-default',
      memory:
        'cc-11111111-1111-1111-1111-111111111111-c2000000-0000-4000-8000-000000000002-memory',
    },
    build: channelFixture(CH2_ID),
  },
  {
    name: 'a DIFFERENT user’s channel with the SAME folder slug "claude" (namespaces are per-user)',
    path: 'channel chat',
    expected: {
      default: 'cc-22222222-2222-2222-2222-222222222222-claude-default',
      memory: 'cc-22222222-2222-2222-2222-222222222222-claude-memory',
    },
    build: channelFixture(CHU2_ID),
  },

  // ── WIDGETS ─────────────────────────────────────────────────────────────────────────────
  {
    // F-02/F-05 stays fixed: the stale widget-slug name stored on this row is the BUG — no data
    // ever lived under it. The CHANNEL's collection is authoritative.
    name: 'channel-bound widget with a STALE stored widget-slug name → the CHANNEL’s name wins',
    path: 'widget embed chat / kernel create / content-source delete',
    expected: {
      default: 'cc-11111111-1111-1111-1111-111111111111-claude-default',
      memory: 'cc-11111111-1111-1111-1111-111111111111-claude-memory',
    },
    build: widgetFixture(
      {
        id: W1_ID,
        userId: U1,
        name: 'Claude widget',
        channelId: CH1_ID,
        slug: 'claude-widget',
        isDemo: false,
        qdrantCollectionName:
          'cc-11111111-1111-1111-1111-111111111111-claude-widget-default', // the F-05 ghost
      },
      'kc-ch1', // KC-15: a channel-bound widget points at its CHANNEL's row
    ),
  },
  {
    name: 'standalone widget with a slug',
    path: 'widget embed chat / transcript ingest (widget branch) / content-source delete',
    expected: {
      default: 'cc-11111111-1111-1111-1111-111111111111-support-default',
      memory: 'cc-11111111-1111-1111-1111-111111111111-support-memory',
    },
    build: widgetFixture(
      {
        id: W2_ID,
        userId: U1,
        name: 'Support',
        channelId: null,
        slug: 'support',
        isDemo: false,
        qdrantCollectionName: 'cc-11111111-1111-1111-1111-111111111111-support-default',
      },
      'kc-w2',
    ),
  },
  {
    name: 'standalone widget with NO slug (contextId falls back to the widget id)',
    path: 'widget embed chat / transcript ingest (widget branch)',
    expected: {
      default:
        'cc-11111111-1111-1111-1111-111111111111-d3000000-0000-4000-8000-000000000003-default',
      memory:
        'cc-11111111-1111-1111-1111-111111111111-d3000000-0000-4000-8000-000000000003-memory',
    },
    build: widgetFixture(
      {
        id: W3_ID,
        userId: U1,
        name: 'Slugless',
        channelId: null,
        slug: null,
        isDemo: false,
        qdrantCollectionName: null,
      },
      'kc-w3',
    ),
  },

  // ── 🔴 REVIEW-MANDATED ROW 1 — THE SLUG-COLLISION TRIPWIRE (Plan 01's W4 class) ──────────
  {
    // A STANDALONE widget (channelId === null) whose slug 'claude' collides with CH1's
    // context_id, so migration 014 attaches it to the CHANNEL's `origin='channel'` row. Its
    // STORED name diverges from the computed one — and the STORED name must WIN.
    //
    // ⚠️ IF THIS RETURNS `cc-{U1}-claude-default` (the computed/channel name), the resolver has
    //    keyed name-authority on the context row's `origin` instead of on `widget.channelId` —
    //    and EVERY standalone widget that shares a channel's context row has just been orphaned:
    //    its vectors physically live under the STORED name, and nothing else records where.
    //    This is the only fixture in the suite that catches that regression.
    name: '🔴 standalone-widget-on-channel-origin-row (slug collision) → the STORED name wins',
    path: 'widget embed chat / content-source delete',
    expected: {
      default: 'cc-11111111-1111-1111-1111-111111111111-claude-legacy-default',
      memory: 'cc-11111111-1111-1111-1111-111111111111-claude-legacy-memory',
    },
    build: widgetFixture(
      {
        id: W4_ID,
        userId: U1,
        name: 'Claude (standalone)',
        channelId: null, // ← STANDALONE. The partition key.
        slug: 'claude', // ← collides with CH1's context_id
        isDemo: false,
        qdrantCollectionName:
          'cc-11111111-1111-1111-1111-111111111111-claude-legacy-default', // divergent, and TRUE
      },
      'kc-ch1', // ← the CHANNEL's row (origin: 'channel'), shared by the collision
    ),
  },

  // ── DEMO WIDGETS ────────────────────────────────────────────────────────────────────────
  {
    name: 'unadopted demo widget',
    path: 'widget embed chat (demo) / transcript ingest',
    expected: {
      default:
        'cc-00000000-0000-0000-0000-000000000001-d5000000-0000-4000-8000-000000000005-default',
      memory:
        'cc-00000000-0000-0000-0000-000000000001-d5000000-0000-4000-8000-000000000005-memory',
    },
    build: widgetFixture(
      {
        id: W5_ID,
        userId: DEMO_ACCOUNT_ID,
        name: 'Demo',
        channelId: null,
        slug: null,
        isDemo: true,
        qdrantCollectionName:
          'cc-00000000-0000-0000-0000-000000000001-d5000000-0000-4000-8000-000000000005-default',
      },
      'kc-w5',
    ),
  },
  {
    // THE SHIELD. userId re-keyed to U1, registry row moved to (U1, widget.id), but the vectors
    // never moved — they are still in cc-{DEMO_ACCOUNT_ID}-…. The STORED name is the only record
    // of where they physically live, so it wins. Recomputing would query an EMPTY collection.
    name: 'adopted demo widget (backfilled era) → the STORED DEMO_ACCOUNT_ID name wins',
    path: 'widget embed chat / transcript ingest / content-source delete',
    expected: {
      default:
        'cc-00000000-0000-0000-0000-000000000001-d6000000-0000-4000-8000-000000000006-default',
      memory:
        'cc-00000000-0000-0000-0000-000000000001-d6000000-0000-4000-8000-000000000006-memory',
    },
    build: widgetFixture(
      {
        id: W6_ID,
        userId: U1, // re-keyed by adoptDemoContent
        name: 'Adopted',
        channelId: null,
        slug: null,
        isDemo: false, // no longer a demo
        qdrantCollectionName:
          'cc-00000000-0000-0000-0000-000000000001-d6000000-0000-4000-8000-000000000006-default',
      },
      'kc-w6', // (U1, W6_ID) — migration 014's backfill pair
    ),
  },

  // ── 🔴 REVIEW-MANDATED ROW 2 — CREATED POST-PHASE, THEN ADOPTED (Plan 02 Task 3(5b)) ─────
  {
    // A demo widget MINTED AFTER this phase (so it had an FK from birth, origin='demo') and then
    // adopted — adoptDemoContent RE-POINTS the FK to (adopting user, widget.id). Its expected
    // names are byte-identical in shape to the backfilled-era twin above: CREATION ERA MUST NOT
    // CHANGE THE ANSWER. (The `ref.userId === U1` assertion — the D-01 cross-service wire unit —
    // is made in the dedicated test below, not in the string table.)
    name: '🔴 demo-widget-created-post-phase-then-adopted → the STORED DEMO_ACCOUNT_ID name wins',
    path: 'transcript ingest (fires immediately on adopt) / widget embed chat',
    expected: {
      default:
        'cc-00000000-0000-0000-0000-000000000001-d9000000-0000-4000-8000-000000000009-default',
      memory:
        'cc-00000000-0000-0000-0000-000000000001-d9000000-0000-4000-8000-000000000009-memory',
    },
    build: widgetFixture(
      {
        id: W9_ID,
        userId: U1, // the ADOPTING user
        name: 'Adopted (post-phase)',
        channelId: null,
        slug: null,
        isDemo: false,
        qdrantCollectionName:
          'cc-00000000-0000-0000-0000-000000000001-d9000000-0000-4000-8000-000000000009-default',
      },
      'kc-w9', // (U1, W9_ID) — the row adoptDemoContent re-pointed to
    ),
  },
];

const STATES: State[] = ['fk-absent (legacy fallback)', 'fk-present (post-014)'];

describe.each(STATES)('collection-name regression — %s', (state) => {
  beforeEach(() => {
    currentState = state;
  });

  for (const fixture of FIXTURES) {
    it(`[${fixture.path}] ${fixture.name}`, async () => {
      const { inst, nameFor } = fixture.build(state);

      // 🔴 The frozen literals. If these fail, the phase moved a collection name (D-07).
      expect(await nameFor('default')).toBe(fixture.expected.default);
      expect(await nameFor('memory')).toBe(fixture.expected.memory);

      if (isFkPresent(state)) {
        // SC-2: the FK fast path issues ZERO folder queries.
        expect(Folder.findByPk).not.toHaveBeenCalled();
        // Resolution is a READ. Nothing is persisted on the FK path.
        expect(inst.update).not.toHaveBeenCalled();
      }
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// The D-01 cross-service wire unit: `(userId, contextId)`. The collection name is NOT what
// crosses the wire — this pair is, and it keys the chat-copilot persona and the ingest request.
// ═══════════════════════════════════════════════════════════════════════════════════════════
describe('🔴 the adopted widget resolves to the ADOPTING user, not DEMO_ACCOUNT_ID (D-01)', () => {
  for (const state of STATES) {
    it(`${state} — post-phase-created-then-adopted widget: ref.userId === the adopting user`, async () => {
      currentState = state;
      const widget = instance(
        withFk(
          state,
          {
            id: W9_ID,
            userId: U1,
            name: 'Adopted (post-phase)',
            channelId: null,
            slug: null,
            isDemo: false,
            qdrantCollectionName:
              'cc-00000000-0000-0000-0000-000000000001-d9000000-0000-4000-8000-000000000009-default',
          },
          'kc-w9',
        ),
      );

      const ref = await resolveForWidget(widget as never);

      // If this ever returns DEMO_ACCOUNT_ID, adoption left a stale FK behind and the adopted
      // user's transcripts would be ingested under the demo account on the VERY NEXT ingest.
      expect(ref.userId).toBe(U1);
      expect(ref.userId).not.toBe(DEMO_ACCOUNT_ID);
      expect(ref.contextId).toBe(W9_ID);
    });
  }

  it('creation era does not change the answer: the post-phase widget’s names match its backfilled-era twin', () => {
    const backfilled = FIXTURES.find((f) => f.name.includes('backfilled era'))!;
    const postPhase = FIXTURES.find((f) => f.name.includes('created-post-phase'))!;

    // Same strings modulo the widget id — i.e. identical shape, both under DEMO_ACCOUNT_ID.
    const normalize = (s: string, id: string): string => s.split(id).join('{WIDGET_ID}');
    expect(normalize(postPhase.expected.default, W9_ID)).toBe(
      normalize(backfilled.expected.default, W6_ID),
    );
    expect(normalize(postPhase.expected.memory, W9_ID)).toBe(
      normalize(backfilled.expected.memory, W6_ID),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// KC-18, asserted structurally rather than by grep.
// ═══════════════════════════════════════════════════════════════════════════════════════════
describe('KC-18 — resolveForWidget does not read widget.channelId when the FK is present', () => {
  const buildSpiedWidget = (): { widget: unknown; reads: jest.Mock } => {
    const reads = jest.fn();
    const dataValues = {
      id: W1_ID,
      userId: U1,
      name: 'Claude widget',
      channelId: CH1_ID,
      slug: 'claude-widget',
      isDemo: false,
      qdrantCollectionName: 'cc-11111111-1111-1111-1111-111111111111-claude-widget-default',
      knowledgeContextId: 'kc-ch1',
    };
    const widget = instance(dataValues);
    Object.defineProperty(widget, 'channelId', {
      get() {
        reads();
        return CH1_ID;
      },
    });
    return { widget, reads };
  };

  it('CONTEXT RESOLUTION never touches channelId on the FK path', async () => {
    currentState = 'fk-present (post-014)';
    const { widget, reads } = buildSpiedWidget();

    const ref = await resolveForWidget(widget as never);

    expect(ref.source).toBe('fk');
    expect(ref.contextId).toBe('claude');
    expect(reads).not.toHaveBeenCalled(); // KC-18: channelId is demoted from RESOLUTION…
    expect(Channel.findByPk).not.toHaveBeenCalled();
  });

  it('…but NAME AUTHORITY reads it BY DESIGN — that is the partition, not a leak', async () => {
    currentState = 'fk-present (post-014)';
    const { widget, reads } = buildSpiedWidget();

    // collectionNameForWidget MUST consult channelId: it is what separates "channel-bound →
    // the channel's computed name wins" from "standalone → the STORED name wins" (the shield).
    // Asserting "never read" here would be asserting the bug.
    const name = await collectionNameForWidget(widget as never, 'default');

    expect(name).toBe('cc-11111111-1111-1111-1111-111111111111-claude-default');
    expect(reads).toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// The two state-independent ref builders (pure functions — no FK, no DB, nothing to vary).
// ═══════════════════════════════════════════════════════════════════════════════════════════
describe('collection-name regression — the pure ref builders', () => {
  it('[transcript ingest — document branch, no valid folder] the literal "default" contextId', () => {
    const ref = refForDocumentDefault(U1);
    expect(collectionName(ref, 'default')).toBe(
      'cc-11111111-1111-1111-1111-111111111111-default-default',
    );
    expect(collectionName(ref, 'memory')).toBe(
      'cc-11111111-1111-1111-1111-111111111111-default-memory',
    );
  });

  it('[transcript ingest / folder-scoped deletion] a folder slug', () => {
    const ref = refForFolder(U1, 'support');
    expect(collectionName(ref, 'default')).toBe(
      'cc-11111111-1111-1111-1111-111111111111-support-default',
    );
    expect(collectionName(ref, 'memory')).toBe(
      'cc-11111111-1111-1111-1111-111111111111-support-memory',
    );
  });
});

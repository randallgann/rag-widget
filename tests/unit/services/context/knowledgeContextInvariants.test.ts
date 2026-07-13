/**
 * KC-19 — unit tests for the pure invariant evaluator.
 *
 * `evaluateInvariants` is a pure function over a DB snapshot, so these tests need no DB and
 * no Sequelize. The model mocks below exist only to keep `src/config/db` out of the require
 * graph (the evaluator imports `collectionName` from the resolver, which imports the models).
 */
import { describe, it, expect, jest } from '@jest/globals';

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

import {
  evaluateInvariants,
  ContextSnapshot,
  InvariantFinding,
} from '../../../../src/services/context/knowledgeContextInvariants';

// ---------------------------------------------------------------------------
// Fixed ids. Literal, so the expected collection names below are readable.
// ---------------------------------------------------------------------------
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const DEMO = '00000000-0000-0000-0000-000000000001';

const emptySnapshot = (): ContextSnapshot => ({ contexts: [], channels: [], widgets: [] });

const codes = (findings: InvariantFinding[]): string[] => findings.map((f) => f.code).sort();
const withCode = (findings: InvariantFinding[], code: string): InvariantFinding[] =>
  findings.filter((f) => f.code === code);

// Snapshot-row builders — every field explicit, so a test says exactly what it means.
const ctx = (
  id: string,
  userId: string,
  contextId: string,
  origin = 'channel',
): ContextSnapshot['contexts'][number] => ({ id, userId, contextId, origin });

const chan = (
  over: Partial<ContextSnapshot['channels'][number]> & { id: string; userId: string },
): ContextSnapshot['channels'][number] => ({
  knowledgeContextId: null,
  contextId: null,
  qdrantCollectionName: null,
  status: 'active',
  ...over,
});

const wid = (
  over: Partial<ContextSnapshot['widgets'][number]> & { id: string },
): ContextSnapshot['widgets'][number] => ({
  userId: U1,
  channelId: null,
  knowledgeContextId: null,
  qdrantCollectionName: null,
  isDemo: false,
  status: 'active',
  ...over,
});

describe('evaluateInvariants (KC-19)', () => {
  describe('the clean, prod-shaped snapshot', () => {
    // The real production shape (24-PROD-DRYRUN.md): 4 channels, 0 widgets, 0 content sources
    // → exactly 4 context rows. This is what the operator must see post-deploy.
    const prodSnapshot = (): ContextSnapshot => ({
      contexts: [
        ctx('kc-1', U1, 'claude', 'channel'),
        ctx('kc-2', U1, 'gpt', 'channel'),
        ctx('kc-3', U1, 'gemini', 'channel'),
        ctx('kc-4', U1, 'c4c4c4c4-0000-0000-0000-000000000004', 'channel'),
      ],
      channels: [
        chan({
          id: 'c1',
          userId: U1,
          knowledgeContextId: 'kc-1',
          contextId: 'claude',
          qdrantCollectionName: `cc-${U1}-claude-default`,
        }),
        chan({
          id: 'c2',
          userId: U1,
          knowledgeContextId: 'kc-2',
          contextId: 'gpt',
          qdrantCollectionName: `cc-${U1}-gpt-default`,
        }),
        chan({
          id: 'c3',
          userId: U1,
          knowledgeContextId: 'kc-3',
          contextId: 'gemini',
          qdrantCollectionName: `cc-${U1}-gemini-default`,
        }),
        chan({
          id: 'c4c4c4c4-0000-0000-0000-000000000004',
          userId: U1,
          knowledgeContextId: 'kc-4',
          contextId: 'c4c4c4c4-0000-0000-0000-000000000004',
          qdrantCollectionName: `cc-${U1}-c4c4c4c4-0000-0000-0000-000000000004-default`,
        }),
      ],
      widgets: [],
    });

    it('reports zero violations and ok: true', () => {
      const report = evaluateInvariants(prodSnapshot());
      expect(report.violations).toEqual([]);
      expect(report.ok).toBe(true);
    });

    it('reports the expected counts', () => {
      const report = evaluateInvariants(prodSnapshot());
      expect(report.counts).toEqual({
        contexts: 4,
        channels: 4,
        widgets: 0,
        channelsLinked: 4,
        widgetsLinked: 0,
      });
    });

    it('an empty database is clean', () => {
      const report = evaluateInvariants(emptySnapshot());
      expect(report.ok).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.infos).toEqual([]);
    });
  });

  describe('missing links', () => {
    it('MISSING_CONTEXT_CHANNEL — an active channel with a NULL knowledgeContextId', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        channels: [chan({ id: 'c1', userId: U1, contextId: 'claude' })],
      });
      expect(codes(report.violations)).toEqual(['MISSING_CONTEXT_CHANNEL']);
      expect(report.ok).toBe(false);
      expect(report.counts.channelsLinked).toBe(0);
    });

    it('MISSING_CONTEXT_WIDGET — an owned, active widget with a NULL knowledgeContextId', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        widgets: [wid({ id: 'w1', userId: U1 })],
      });
      expect(codes(report.violations)).toEqual(['MISSING_CONTEXT_WIDGET']);
    });

    it('UNOWNED_WIDGET — a widget with a NULL userId is INFO, not a violation', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        widgets: [wid({ id: 'w1', userId: null })],
      });
      expect(report.violations).toEqual([]);
      expect(codes(report.infos)).toEqual(['UNOWNED_WIDGET']);
      expect(report.ok).toBe(true);
    });

    it('INACTIVE_ENTITY — a soft-deleted row is counted as INFO and cannot fail the gate', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        channels: [chan({ id: 'c1', userId: U1, status: 'inactive' })],
        widgets: [wid({ id: 'w1', status: 'inactive' })],
      });
      expect(report.violations).toEqual([]);
      expect(codes(report.infos)).toEqual(['INACTIVE_ENTITY', 'INACTIVE_ENTITY']);
      expect(report.ok).toBe(true);
    });

    it('DANGLING_CONTEXT_FK — an FK pointing at a knowledge_contexts row that does not exist', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-gone', contextId: 'claude' })],
      });
      expect(codes(report.violations)).toEqual(['DANGLING_CONTEXT_FK']);
    });
  });

  describe('CHANNEL_BOUND_MISMATCH (the KC-15 core rule)', () => {
    it('a channel-bound widget must share its CHANNEL’s context row', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel'), ctx('kc-2', U1, 'w1', 'widget')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' })],
        widgets: [wid({ id: 'w1', userId: U1, channelId: 'c1', knowledgeContextId: 'kc-2' })],
      });
      expect(codes(report.violations)).toContain('CHANNEL_BOUND_MISMATCH');
    });

    it('a channel-bound widget sharing its channel’s row is clean', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel')],
        channels: [
          chan({
            id: 'c1',
            userId: U1,
            knowledgeContextId: 'kc-1',
            contextId: 'claude',
            qdrantCollectionName: `cc-${U1}-claude-default`,
          }),
        ],
        widgets: [wid({ id: 'w1', userId: U1, channelId: 'c1', knowledgeContextId: 'kc-1' })],
      });
      expect(report.violations).toEqual([]);
    });
  });

  describe('FK_USER_MISMATCH — the stale-adoption class', () => {
    it('a widget re-keyed to U1 whose FK still points at the DEMO_ACCOUNT_ID row is a VIOLATION', () => {
      // The exact shape adoptDemoContent would have left behind WITHOUT Plan 02's FK re-point:
      // resolveForWidget would return DEMO_ACCOUNT_ID as the wire userId (the D-01 pair) and
      // ingest would write the adopted user's transcripts under the demo account.
      const report = evaluateInvariants({
        contexts: [ctx('kc-demo', DEMO, 'w9', 'demo')],
        channels: [],
        widgets: [
          wid({
            id: 'w9',
            userId: U1,
            knowledgeContextId: 'kc-demo',
            qdrantCollectionName: `cc-${DEMO}-w9-default`,
          }),
        ],
      });
      const mismatches = withCode(report.violations, 'FK_USER_MISMATCH');
      expect(mismatches).toHaveLength(1);
      expect(mismatches[0].id).toBe('w9');
      expect(mismatches[0].detail).toContain(U1);
      expect(mismatches[0].detail).toContain(DEMO);
      expect(report.ok).toBe(false);
    });

    it('a channel whose context row belongs to another user is a VIOLATION', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U2, 'claude', 'channel')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' })],
        widgets: [],
      });
      expect(codes(report.violations)).toContain('FK_USER_MISMATCH');
    });
  });

  describe('ADOPTED_DEMO_DIVERGENCE — the shield, visible but benign', () => {
    it('the correctly-adopted widget: zero violations, one INFO', () => {
      // Post-adoption truth: the registry row is (adopting user, widget.id) — moved by
      // adoptDemoContent / migration 014 — while the vectors STAY under DEMO_ACCOUNT_ID.
      // The stored name is the read authority. This divergence is CORRECT; if the checker
      // called it a violation it would be screaming about the thing working as designed.
      const report = evaluateInvariants({
        contexts: [
          ctx('kc-adopted', U1, 'w9', 'widget'),
          ctx('kc-demo-leftover', DEMO, 'w9', 'demo'), // orphaned by design, left in place
        ],
        channels: [],
        widgets: [
          wid({
            id: 'w9',
            userId: U1,
            knowledgeContextId: 'kc-adopted',
            qdrantCollectionName: `cc-${DEMO}-w9-default`,
          }),
        ],
      });
      expect(report.violations).toEqual([]);
      expect(report.ok).toBe(true);
      expect(withCode(report.infos, 'ADOPTED_DEMO_DIVERGENCE')).toHaveLength(1);
      // The leftover demo row is an INFO orphan, never a violation.
      const orphans = withCode(report.infos, 'ORPHAN_CONTEXT');
      expect(orphans).toHaveLength(1);
      expect(orphans[0].id).toBe('kc-demo-leftover');
    });

    it('a standalone widget whose stored name matches its computed name emits nothing', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'w1', 'widget')],
        channels: [],
        widgets: [
          wid({
            id: 'w1',
            userId: U1,
            knowledgeContextId: 'kc-1',
            qdrantCollectionName: `cc-${U1}-w1-default`,
          }),
        ],
      });
      expect(report.violations).toEqual([]);
      expect(report.infos).toEqual([]);
    });
  });

  describe('CHANNEL_DRIFT', () => {
    it('a channel whose stored contextId disagrees with its FK row is a VIOLATION', () => {
      // Stored 'claude', registry 'claude-2'. The channel resolves stored-wins; its widgets
      // resolve fk-wins — they would read DIFFERENT collections. Repair is a human's call (D-07);
      // the checker only makes it visible.
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude-2', 'channel')],
        channels: [
          chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' }),
        ],
        widgets: [],
      });
      const drift = withCode(report.violations, 'CHANNEL_DRIFT');
      expect(drift).toHaveLength(1);
      expect(drift[0].detail).toContain('claude');
      expect(drift[0].detail).toContain('claude-2');
      expect(report.ok).toBe(false);
    });
  });

  describe('NAME_MISMATCH_CHANNEL (a D-07 alarm)', () => {
    it('a channel whose stored collection name is not the one its FK row rebuilds', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel')],
        channels: [
          chan({
            id: 'c1',
            userId: U1,
            knowledgeContextId: 'kc-1',
            contextId: 'claude',
            qdrantCollectionName: `cc-${U1}-something-else-default`,
          }),
        ],
        widgets: [],
      });
      expect(codes(report.violations)).toEqual(['NAME_MISMATCH_CHANNEL']);
    });
  });

  describe('registry-table invariants', () => {
    it('ORPHAN_CONTEXT — a non-demo row nothing points at is a VIOLATION', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        contexts: [ctx('kc-1', U1, 'claude', 'channel')],
      });
      const orphans = withCode(report.violations, 'ORPHAN_CONTEXT');
      expect(orphans).toHaveLength(1);
      expect(orphans[0].id).toBe('kc-1');
    });

    it('ORPHAN_CONTEXT — a demo-origin row nothing points at is INFO (expired or adopted)', () => {
      const report = evaluateInvariants({
        ...emptySnapshot(),
        contexts: [ctx('kc-1', DEMO, 'w9', 'demo')],
      });
      expect(report.violations).toEqual([]);
      expect(codes(report.infos)).toEqual(['ORPHAN_CONTEXT']);
    });

    it('a row referenced only by an INACTIVE entity is not an orphan', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', status: 'inactive' })],
        widgets: [],
      });
      expect(withCode(report.violations, 'ORPHAN_CONTEXT')).toHaveLength(0);
    });

    it('DUPLICATE_PAIR — two rows sharing (userId, contextId)', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel'), ctx('kc-2', U1, 'claude', 'widget')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' })],
        widgets: [wid({ id: 'w1', userId: U1, knowledgeContextId: 'kc-2' })],
      });
      const dupes = withCode(report.violations, 'DUPLICATE_PAIR');
      expect(dupes).toHaveLength(1);
      expect(dupes[0].detail).toContain('kc-1');
      expect(dupes[0].detail).toContain('kc-2');
    });

    it('the same contextId under two DIFFERENT users is NOT a duplicate (real prod data)', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'claude', 'channel'), ctx('kc-2', U2, 'claude', 'channel')],
        channels: [
          chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' }),
          chan({ id: 'c2', userId: U2, knowledgeContextId: 'kc-2', contextId: 'claude' }),
        ],
        widgets: [],
      });
      expect(report.violations).toEqual([]);
    });

    it('UNPARSEABLE_CONTEXT_ID — a contextId that does not round-trip through collectionName()', () => {
      // `my ctx` normalizes to `my-ctx`, so the name cannot be parsed back to the STORED
      // context_id — the wire pair and the collection name would disagree.
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, 'my ctx', 'channel')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'my ctx' })],
        widgets: [],
      });
      expect(codes(report.violations)).toContain('UNPARSEABLE_CONTEXT_ID');
    });

    it('UNPARSEABLE_CONTEXT_ID — an empty contextId', () => {
      const report = evaluateInvariants({
        contexts: [ctx('kc-1', U1, '', 'channel')],
        channels: [chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: '' })],
        widgets: [],
      });
      expect(codes(report.violations)).toContain('UNPARSEABLE_CONTEXT_ID');
    });

    it('today’s real id shapes (uuid, slug, the literal "default") all round-trip', () => {
      const report = evaluateInvariants({
        contexts: [
          ctx('kc-1', U1, 'claude', 'channel'),
          ctx('kc-2', U1, 'c4c4c4c4-0000-0000-0000-000000000004', 'channel'),
          ctx('kc-3', U1, 'default', 'document'),
        ],
        channels: [
          chan({ id: 'c1', userId: U1, knowledgeContextId: 'kc-1', contextId: 'claude' }),
          chan({
            id: 'c2',
            userId: U1,
            knowledgeContextId: 'kc-2',
            contextId: 'c4c4c4c4-0000-0000-0000-000000000004',
          }),
          chan({ id: 'c3', userId: U1, knowledgeContextId: 'kc-3', contextId: 'default' }),
        ],
        widgets: [],
      });
      expect(withCode(report.violations, 'UNPARSEABLE_CONTEXT_ID')).toHaveLength(0);
    });
  });
});

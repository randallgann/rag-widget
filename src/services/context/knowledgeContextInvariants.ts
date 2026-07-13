/**
 * KC-19 — the knowledge-context invariant evaluator.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 🔴 THIS MODULE REPORTS. IT NEVER MUTATES.
 * It is a PURE function over a snapshot: no DB handle, no Qdrant call, no I/O, no repair
 * flag — not even behind a `--fix`. A checker that can write is a migration with no review.
 * Every repair here is a DATA-MOVEMENT decision, and those are a human's (D-07).
 * The runner that feeds it is scripts/check-knowledge-contexts.ts.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Being pure is also what makes the rules testable without a database — see
 * tests/unit/services/context/knowledgeContextInvariants.test.ts.
 *
 * THE FINDING VOCABULARY (severity in brackets):
 *
 *   MISSING_CONTEXT_CHANNEL  [violation]  active channel with no knowledge_context_id
 *   MISSING_CONTEXT_WIDGET   [violation]  active, owned widget with no knowledge_context_id
 *   UNOWNED_WIDGET           [info]       widget with a NULL user_id — it cannot resolve today either
 *   INACTIVE_ENTITY          [info]       a non-active row: counted, never a gate failure
 *   DANGLING_CONTEXT_FK      [violation]  FK points at a knowledge_contexts row that does not exist
 *   CHANNEL_BOUND_MISMATCH   [violation]  channel-bound widget not sharing its CHANNEL's row (KC-15)
 *   FK_USER_MISMATCH         [violation]  the context row belongs to a DIFFERENT user (see below)
 *   CHANNEL_DRIFT            [violation]  channel.context_id != its context row's context_id
 *   NAME_MISMATCH_CHANNEL    [violation]  channel's stored collection name != the one its row rebuilds
 *   ADOPTED_DEMO_DIVERGENCE  [info]       standalone widget's stored name != computed — THE SHIELD
 *   ORPHAN_CONTEXT           [info|viol]  nothing points at the row; INFO when origin='demo'
 *   DUPLICATE_PAIR           [violation]  two rows share a (user_id, context_id) pair
 *   UNPARSEABLE_CONTEXT_ID   [violation]  context_id does not round-trip through collectionName()
 *
 * 🔴 TWO OF THESE ARE EASY TO CONFUSE. THEY ARE OPPOSITES:
 *
 *   FK_USER_MISMATCH is a VIOLATION and is NOT the shield. It fires when an ENTITY's context
 *   ROW belongs to another user — the stale-adoption shape: `adoptDemoContent` re-keys
 *   `widget.user_id` to the adopting user, so a FK left pointing at the
 *   `(DEMO_ACCOUNT_ID, widget.id)` row would make `resolveForWidget` return DEMO_ACCOUNT_ID as
 *   the wire userId (the D-01 cross-service pair), and the adopted user's transcripts would be
 *   ingested under the demo account. Plan 02 Task 3(5b) prevents it; this class proves it stays
 *   prevented for rows minted by any future path. THE FK'S USER MUST ALWAYS BE THE ENTITY'S OWN.
 *
 *   ADOPTED_DEMO_DIVERGENCE is an INFO and IS the shield. It fires when a standalone widget's
 *   STORED collection name disagrees with the one its (correct) context row rebuilds — exactly
 *   what an adopted demo widget looks like: registry = (adopting user, widget.id), vectors still
 *   physically in `cc-{DEMO_ACCOUNT_ID}-…`. THE REGISTRY MOVES; THE DATA DOES NOT. That is
 *   working as designed. Reporting it as a violation would make the checker scream about the one
 *   thing that is correct — and invite someone to "fix" it by renaming the read authority.
 */

import { collectionName, normalizeId } from './knowledgeContextResolver';

export type Severity = 'violation' | 'info';

export interface InvariantFinding {
  code: string;
  severity: Severity;
  entity: string;
  id: string;
  detail: string;
}

/** A read-only projection of the three tables. Exactly the columns the rules need. */
export interface ContextSnapshot {
  contexts: Array<{ id: string; userId: string; contextId: string; origin: string }>;
  channels: Array<{
    id: string;
    userId: string;
    knowledgeContextId: string | null;
    contextId: string | null;
    qdrantCollectionName: string | null;
    status: string;
  }>;
  widgets: Array<{
    id: string;
    userId: string | null;
    channelId: string | null;
    knowledgeContextId: string | null;
    qdrantCollectionName: string | null;
    isDemo: boolean;
    status: string;
  }>;
}

export interface InvariantReport {
  ok: boolean;
  violations: InvariantFinding[];
  infos: InvariantFinding[];
  counts: {
    contexts: number;
    channels: number;
    widgets: number;
    channelsLinked: number;
    widgetsLinked: number;
  };
}

/** A well-formed default-collection name: `cc-{userId}-{contextId}-default`. */
const NAME_SHAPE = /^cc-[A-Za-z0-9-]+-default$/;

/** The name a context ROW rebuilds — the single naming implementation (D-03). */
function nameFromContextRow(row: { userId: string; contextId: string }): string {
  return collectionName({ userId: row.userId, contextId: row.contextId, source: 'fk' }, 'default');
}

/**
 * Evaluate every KC-19 invariant over a snapshot. Pure: same input, same report, no side effects.
 * `ok` is false iff there is at least one VIOLATION — infos never fail the gate.
 */
export function evaluateInvariants(snapshot: ContextSnapshot): InvariantReport {
  const violations: InvariantFinding[] = [];
  const infos: InvariantFinding[] = [];

  const add = (f: InvariantFinding): void => {
    (f.severity === 'violation' ? violations : infos).push(f);
  };

  const contextsById = new Map(snapshot.contexts.map((c) => [c.id, c]));

  // A row is referenced if ANY entity points at it — including an inactive one. A soft-deleted
  // channel still pins its registry row; calling that row an orphan would invite its deletion.
  const referenced = new Set<string>();
  for (const c of snapshot.channels) {
    if (c.knowledgeContextId) referenced.add(c.knowledgeContextId);
  }
  for (const w of snapshot.widgets) {
    if (w.knowledgeContextId) referenced.add(w.knowledgeContextId);
  }

  // ── CHANNELS ───────────────────────────────────────────────────────────────────────────
  for (const channel of snapshot.channels) {
    if (channel.status !== 'active') {
      add({
        code: 'INACTIVE_ENTITY',
        severity: 'info',
        entity: 'channel',
        id: channel.id,
        detail: `status=${channel.status} — skipped by the active-entity rules`,
      });
      continue;
    }

    if (!channel.knowledgeContextId) {
      add({
        code: 'MISSING_CONTEXT_CHANNEL',
        severity: 'violation',
        entity: 'channel',
        id: channel.id,
        detail: `active channel has no knowledge_context_id (stored contextId=${channel.contextId ?? 'NULL'})`,
      });
      continue;
    }

    const row = contextsById.get(channel.knowledgeContextId);
    if (!row) {
      add({
        code: 'DANGLING_CONTEXT_FK',
        severity: 'violation',
        entity: 'channel',
        id: channel.id,
        detail: `knowledge_context_id=${channel.knowledgeContextId} references a row that does not exist`,
      });
      continue;
    }

    if (row.userId !== channel.userId) {
      add({
        code: 'FK_USER_MISMATCH',
        severity: 'violation',
        entity: 'channel',
        id: channel.id,
        detail:
          `channel.userId=${channel.userId} but its context row (contextId=${row.contextId}) ` +
          `belongs to userId=${row.userId}`,
      });
    }

    if (channel.contextId && channel.contextId !== row.contextId) {
      add({
        code: 'CHANNEL_DRIFT',
        severity: 'violation',
        entity: 'channel',
        id: channel.id,
        detail:
          `stored contextId=${channel.contextId} but its context row says contextId=${row.contextId} — ` +
          `the channel resolves stored-wins while its widgets resolve fk-wins, so they would read ` +
          `different collections. Repair is a human's decision (D-07).`,
      });
    }

    if (channel.qdrantCollectionName) {
      const rebuilt = nameFromContextRow(row);
      if (channel.qdrantCollectionName !== rebuilt) {
        add({
          code: 'NAME_MISMATCH_CHANNEL',
          severity: 'violation',
          entity: 'channel',
          id: channel.id,
          detail: `stored name=${channel.qdrantCollectionName} but its context row rebuilds ${rebuilt}`,
        });
      }
    }
  }

  const channelsById = new Map(snapshot.channels.map((c) => [c.id, c]));

  // ── WIDGETS ────────────────────────────────────────────────────────────────────────────
  for (const widget of snapshot.widgets) {
    if (widget.status !== 'active') {
      add({
        code: 'INACTIVE_ENTITY',
        severity: 'info',
        entity: 'widget',
        id: widget.id,
        detail: `status=${widget.status} — skipped by the active-entity rules`,
      });
      continue;
    }

    if (!widget.userId) {
      add({
        code: 'UNOWNED_WIDGET',
        severity: 'info',
        entity: 'widget',
        id: widget.id,
        detail: 'widget has a NULL user_id — it cannot resolve a standalone context today either',
      });
      continue;
    }

    if (!widget.knowledgeContextId) {
      add({
        code: 'MISSING_CONTEXT_WIDGET',
        severity: 'violation',
        entity: 'widget',
        id: widget.id,
        detail: `active widget has no knowledge_context_id (channelId=${widget.channelId ?? 'NULL'})`,
      });
      continue;
    }

    const row = contextsById.get(widget.knowledgeContextId);
    if (!row) {
      add({
        code: 'DANGLING_CONTEXT_FK',
        severity: 'violation',
        entity: 'widget',
        id: widget.id,
        detail: `knowledge_context_id=${widget.knowledgeContextId} references a row that does not exist`,
      });
      continue;
    }

    if (row.userId !== widget.userId) {
      // 🔴 The stale-adoption class. NOT the shield — see the header.
      add({
        code: 'FK_USER_MISMATCH',
        severity: 'violation',
        entity: 'widget',
        id: widget.id,
        detail:
          `widget.userId=${widget.userId} but its context row (contextId=${row.contextId}, ` +
          `origin=${row.origin}) belongs to userId=${row.userId} — the (userId, contextId) pair ` +
          `that crosses the wire would name another user's namespace`,
      });
    }

    if (widget.channelId) {
      // KC-15: a channel-bound widget shares its CHANNEL's row — never one of its own.
      const channel = channelsById.get(widget.channelId);
      if (channel && channel.knowledgeContextId !== widget.knowledgeContextId) {
        add({
          code: 'CHANNEL_BOUND_MISMATCH',
          severity: 'violation',
          entity: 'widget',
          id: widget.id,
          detail:
            `channel-bound widget (channelId=${widget.channelId}) points at context row ` +
            `${widget.knowledgeContextId} but its channel points at ` +
            `${channel.knowledgeContextId ?? 'NULL'}`,
        });
      }
      continue;
    }

    // STANDALONE / DEMO. A stored name that disagrees with the rebuilt one is the SHIELD —
    // an INFO, never a violation. It is the only record of where the vectors physically live.
    if (widget.qdrantCollectionName) {
      const rebuilt = nameFromContextRow(row);
      if (widget.qdrantCollectionName !== rebuilt) {
        add({
          code: 'ADOPTED_DEMO_DIVERGENCE',
          severity: 'info',
          entity: 'widget',
          id: widget.id,
          detail:
            `stored name=${widget.qdrantCollectionName} != rebuilt ${rebuilt}. EXPECTED for an ` +
            `adopted demo widget: the registry moved to the adopting user, the vectors did not. ` +
            `The stored name is the read authority — do NOT "repair" it.`,
        });
      }
    }
  }

  // ── THE REGISTRY TABLE ITSELF ──────────────────────────────────────────────────────────
  const byPair = new Map<string, string[]>();
  for (const row of snapshot.contexts) {
    const key = `${row.userId} ${row.contextId}`;
    byPair.set(key, [...(byPair.get(key) ?? []), row.id]);

    // Round-trip: the name must rebuild from the RAW context_id and be parseable back to it.
    // normalizeId() rewriting the id means the collection name can no longer name this row.
    const rebuilt = nameFromContextRow(row);
    const roundTrips =
      row.contextId.length > 0 &&
      normalizeId(row.contextId) === row.contextId &&
      normalizeId(row.userId) === row.userId &&
      NAME_SHAPE.test(rebuilt);
    if (!roundTrips) {
      add({
        code: 'UNPARSEABLE_CONTEXT_ID',
        severity: 'violation',
        entity: 'knowledge_context',
        id: row.id,
        detail: `contextId=${JSON.stringify(row.contextId)} does not round-trip through collectionName() (rebuilt=${rebuilt})`,
      });
    }

    if (!referenced.has(row.id)) {
      const isDemo = row.origin === 'demo';
      add({
        code: 'ORPHAN_CONTEXT',
        severity: isDemo ? 'info' : 'violation',
        entity: 'knowledge_context',
        id: row.id,
        detail: isDemo
          ? `(${row.userId}, ${row.contextId}) origin=demo — unreferenced by design (an expired or adopted demo leaves its row behind); never deleted by this checker`
          : `(${row.userId}, ${row.contextId}) origin=${row.origin} — no channel and no widget points at this row`,
      });
    }
  }

  for (const [key, ids] of byPair) {
    if (ids.length > 1) {
      const [userId, contextId] = key.split(' ');
      add({
        code: 'DUPLICATE_PAIR',
        severity: 'violation',
        entity: 'knowledge_context',
        id: ids[0],
        detail: `(${userId}, ${contextId}) is claimed by ${ids.length} rows: ${ids.join(', ')} — one namespace, one row`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    infos,
    counts: {
      contexts: snapshot.contexts.length,
      channels: snapshot.channels.length,
      widgets: snapshot.widgets.length,
      channelsLinked: snapshot.channels.filter((c) => c.knowledgeContextId !== null).length,
      widgetsLinked: snapshot.widgets.filter((w) => w.knowledgeContextId !== null).length,
    },
  };
}

# ADR-0001: KnowledgeContext is a first-class entity, not a Folder extension

## Status

**Accepted** · 2026-07-12 · Decision ref **D-06** · Milestone `v1.5 Knowledge Context Abstraction` ·
Phase KC-3.

## Context

The platform has exactly one underlying concept that it has never named. Every retrieval, every
ingest, and every persona in this system is keyed by the pair `(userId, contextId)`:

- it names the Qdrant collection — `cc-{normalizeId(userId)}-{normalizeId(contextId)}-{type}`;
- it keys the chat-copilot persona (`UserKernelConfig`) and the kernel cache;
- it is the cross-service wire unit (**D-01**) carried by `ChatCopilotImportRequest` and consumed by
  `transcriptMemoryService`.

Until v1.5 that pair had **no owner**. The audit (spec §1) found:

- **18 construction sites** of the `cc-{user}-{context}-{type}` template, each rebuilding the name
  from whatever fields happened to be in scope;
- **4+ independent copies** of the resolution rules (foldered channel → folder slug; folderless
  channel → channel id; widget → slug or id; channel-bound widget → its channel's context);
- **6 defects (F-01…F-06)** caused directly by that duplication — chat sessions holding a raw
  channelId as their context, channel-bound widgets whose stored collection name had drifted from
  their channel's, counts computed against the wrong namespace;
- identity **re-derived from a `Folder` lookup on every hot path**, which means an unrelated action —
  renaming a folder — silently re-points a live collection.

KC-1 centralized the derivation into one resolver (**D-03**). KC-2 materialized it onto the row
(`channels.context_id`, `channels.qdrant_collection_name`, **D-05**). Both were necessary. Neither
fixed the root fact: **the schema still does not say what the system means.** There is no table whose
rows are knowledge namespaces, so "list this user's knowledge namespaces" — the exact query the KC-4
`/knowledge` surface is built on — is not answerable, and no invariant over namespaces is
expressible.

## Decision

We create a new table, `knowledge_contexts`, and make the namespace a first-class entity.

```sql
knowledge_contexts (
  id           UUID PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  context_id   VARCHAR(255) NOT NULL,
  display_name VARCHAR(255),
  origin       VARCHAR(20) NOT NULL DEFAULT 'channel'
               CHECK (origin IN ('channel','widget','demo','document')),
  UNIQUE (user_id, context_id)
)
```

`channels` and `widgets` each carry a **nullable** `knowledge_context_id` FK
(`ON DELETE SET NULL`). One row = one Qdrant namespace = one persona key.

The uniqueness is on the **pair**, not on `context_id` alone. `context_id` is unique only *within* a
user: in production today two different users each own a folder slugged `claude`, and a
`UNIQUE (context_id)` would fail on that real data on the first apply.

A **channel-bound widget points at its channel's row**, never at one of its own. That is what
demotes `widget.channel_id` from being resolution-load-bearing (KC-18): the channel delegation is
resolved **once, at creation/backfill time**, and thereafter the widget's FK *is* the answer.
`channel_id` keeps its real remaining roles — UI linkage, and persona borrowing in `v1QueryService`.

`origin` is **provenance only — never a routing input.** It records how a row came to exist, for
logging and drift detection. Routing authority is the `(user_id, context_id)` pair and nothing else.
A standalone widget can legitimately attach to an `origin='channel'` row when its slug collides with
a channel's `context_id` for the same user; keying any behavior on `origin` would orphan that
widget's vectors.

## Alternatives considered

### 1. Extend `Folder` — add `context_id` / collection columns to the `folders` table

**Rejected.** `Folder` is a *content-organization* concept: it has a hierarchy (`parent_id`), a
`content_type`, and it exists to let a user tidy their library. `KnowledgeContext` is a
*namespace-identity* concept. They differ in:

- **cardinality** — a folderless channel and a standalone widget each have a knowledge context and
  **no folder at all**; there is nothing to hang the columns on;
- **lifecycle** — deleting a folder must not delete a namespace's identity, and renaming a folder
  must not rename a live collection.

More to the point: **conflating the two is precisely how the leak happened.** The folder slug leaked
into 18 collection-name construction sites *because it was the only thing in the schema that
resembled an identity*. Extending `Folder` would ratify the confusion that caused the defects rather
than resolve it.

### 2. Keep it derived — no table; recompute from folder/channel/widget on every call

**Rejected.** This is the status quo that KC-1 and KC-2 were already fixing, and it fails on two
counts. A derived identity is **silently mutable by an unrelated action** — a folder rename
re-points a live collection out from under its vectors. And it makes *"what knowledge namespaces
does this user own?"* **unanswerable**, because the answer would be a union over three tables of a
rule with four branches. That query is the foundation of KC-4's `/knowledge` surface and of the
KC-19 invariant checker; neither can be built on a derivation.

### 3. Store the collection name as the identity — key everything on `cc-…-default`

**Rejected by D-01.** The cross-service contract is the `(userId, contextId)` **pair**, not the
name. chat-copilot rebuilds the name itself (`QdrantCollectionName.ToString()`) from the pair it is
sent. Promoting the name to the primary identity would fork that contract into two sources of truth
and put us one normalization change away from a silent, unrecoverable split between what we store
and what chat-copilot computes.

## Consequences

### Positive

- **FK-first resolution.** The resolver reads `entity → knowledge_contexts.context_id`; the
  `folders` query leaves the hot path.
- **One row = one namespace = one persona key.** The mapping the system always had is now
  representable, queryable, and constrainable.
- **Standalone widgets and folderless channels are first-class**, not edge cases of a folder rule.
- **The KC-19 invariant checker becomes expressible**: every channel and widget has a context; every
  channel-bound widget shares its channel's; every `context_id` round-trips through
  `collectionName()`.
- **KC-4 gets a real ownership surface** to render instead of a three-table reconstruction.

### Negative / accepted costs

- **A nullable FK during rollout.** Until every write path populates it, the resolver keeps a
  fallback chain (FK → KC-2 stored column → computation), which is more code than a single lookup
  (KC-17).
- **`origin` is a denormalized hint** that must be kept in step with its owner. It is provenance
  only; the moment anything branches on it, that is a bug.
- **The schema now *permits* sharing** — many channels → one context, and a widget attached to a
  channel's context — that no product surface asks for yet. This is deliberate (it is what makes the
  collision cases safe) and explicitly deferred (spec §9); it is not an invitation to build on.

### Explicitly unchanged (D-07)

The migration that lands this table **records truth; it never moves data.**

- **No Qdrant collection is renamed. Nothing is re-ingested.** `014` issues zero UPDATEs against
  `channels.context_id`, `channels.qdrant_collection_name`, or `widgets.qdrant_collection_name` —
  those columns name collections that physically exist right now.
- `knowledge_contexts.context_id` carries the **same** wire identifier KC-2 already materialized, so
  the name rebuilt from any row reproduces the existing collection **byte-for-byte**.
- The **`folders` table is untouched.** The **`/v1` contract is untouched.** **chat-copilot is
  untouched.**
- The adopted-demo widget's stored collection name (still under `DEMO_ACCOUNT_ID` while its
  `user_id` is the adopting user) **stays as it is**. That divergence is the shield that keeps its
  vectors readable (spec Amendment 1); the `knowledge_contexts` row is a *registry* entry, and the
  stored name remains the *read authority*.

## Implementation notes (2026-07-12)

What actually shipped, so this ADR is a *record* and not a plan.

**Migration `014` and its backfill order.** One migration creates `knowledge_contexts`
(`UNIQUE (user_id, context_id)`, `origin` as `VARCHAR(20)` + CHECK — not a Postgres enum) and adds
the nullable `knowledge_context_id` FK to `channels` and `widgets` (`ON DELETE SET NULL`). The
backfill runs in a fixed order and is idempotent: **channels first** (seeded FROM the stored
`context_id`, falling back to the folder-slug/channel-id rule), **then channel-bound widgets**
(linked to their CHANNEL's row — KC-15, never one of their own), **then standalone/demo widgets**.
A widget slug that collides with one of the same user's channel `context_id`s **attaches to the
existing row** — same pair, same namespace, one row. Validated on a throwaway Docker Postgres
across all three orders plus a mutation self-test.

**The FK-first fallback chain.** `resolveForChannel` / `resolveForWidget` read
FK → KC-2 stored column → computation, and each fallback **persists forward** so the next read
takes the fast path. The FK hit issues **zero `folders` queries**. The persist-back sits behind a
**per-column, per-derivation gate**: never write a column that was not SELECTed (Gate A), and never
write a value *derived from* a column that was not SELECTed (Gate B). A gate on one column does not
protect the other — a `Channel` loaded WITH `knowledge_context_id` but WITHOUT `context_id` writes
**nothing at all**, not even the FK, because an FK minted from data we never read encodes a decision
made behind the stored column's back.

**Name authority is keyed on `widget.channel_id` — explicitly NOT on `knowledge_contexts.origin`.**
`collectionNameForWidget` uses the widget's channel-boundness to pick the winner (channel-bound →
the channel's computed name; standalone → the STORED name). `origin` is a property of the *shared
row*; channel-boundness is a property of the *entity*, and one row can be shared by entities of
different kinds (the slug-collision class above). Keying authority on `origin` would hand a
standalone widget the channel's name, discard its stored one, and orphan its vectors. KC-18 demotes
`channel_id` from **context resolution** only; it is not dead, and it is not removed.

**The adopted-demo divergence.** An adopted demo widget's context row is `(adopting user,
widget.id)` — set by `014` for pre-existing rows and by `adoptDemoContent` for rows minted after
this phase, so the pair **does not depend on creation era** — while its vectors stay physically in
`cc-{DEMO_ACCOUNT_ID}-…`. The stored `qdrant_collection_name` remains the **read authority**: the
registry records what a context is *called*, never where the data *is*. The now-unreferenced
`(DEMO_ACCOUNT_ID, widget.id)` row is left in place, not deleted.

**The accepted channel-drift asymmetry.** A channel resolves **stored-wins**; its widgets resolve
**fk-wins**. If a channel's stored `context_id` ever disagreed with its registry row, the channel
and its widgets would read *different* collections. This cannot arise from this phase (`014` seeds
the registry FROM the stored column, so they agree by construction) and closing it would cost a
`Channel.findByPk` on every widget resolution, killing the FK fast path. It is **detected, not
ignored**: `CHANNEL_DRIFT` in the invariant checker.

**The ongoing gate.** `scripts/check-knowledge-contexts.ts` (KC-19) is the post-deploy invariant
check — **read-only by construction**, exit 1 on violations. Its `FK_USER_MISMATCH` class polices
the stale-adoption shape (an entity whose context row belongs to another user); its
`ADOPTED_DEMO_DIVERGENCE` class keeps the shield above *visible but benign* (INFO, never
"repaired"). D-07 is pinned by
`tests/unit/services/context/collectionNameRegression.test.ts` — frozen literal collection names,
asserted in both the FK-present and FK-absent states.

## References

- `../../KNOWLEDGE_CONTEXT_ROADMAP.md` §2 (D-06), §6 (Phase KC-3)
- `src/services/context/knowledgeContextInvariants.ts` + `scripts/check-knowledge-contexts.ts` —
  the KC-19 invariant gate (reports, never mutates)
- `tests/unit/services/context/collectionNameRegression.test.ts` — the frozen D-07 fixture
- `src/services/context/knowledgeContextResolver.ts` — the resolver whose rule the backfill mirrors
- `database/migrations/014_knowledge_contexts.sql` — the migration this ADR authorizes
- `.planning/phases/24-first-class-knowledgecontext-entity/24-PROD-DRYRUN.md` — read-only production
  dry-run: exactly 4 context rows, zero collisions, zero renamed collections

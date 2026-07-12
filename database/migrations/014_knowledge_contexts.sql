-- Migration: knowledge_contexts — the (user_id, context_id) pair becomes an entity (KC-3)
-- Version: 014
-- Date: 2026-07-12
-- Description: Creates the knowledge_contexts table (one row per knowledge namespace =
--              one Qdrant collection = one chat-copilot persona key), adds a nullable
--              knowledge_context_id FK to channels and widgets, and backfills all three
--              from the identity migration 013 (KC-2) already materialized.
--
--              Decision record: docs/adr/ADR-0001-knowledge-context-entity.md (D-06).
--
--              D-07 — THIS MIGRATION RECORDS TRUTH, IT NEVER MOVES DATA. No Qdrant
--              collection is renamed, nothing is re-ingested, no collection NAME is
--              rewritten. It only INSERTs knowledge_contexts rows and SETs the two new
--              FK columns. knowledge_contexts.context_id carries the SAME wire
--              identifier 013 stored, which already reproduces the live collection
--              names byte-for-byte.
--
--              Expected effect in prod (read-only dry-run:
--              .planning/phases/24-first-class-knowledgecontext-entity/24-PROD-DRYRUN.md):
--                * exactly 4 knowledge_contexts rows created
--                  (2 users x 2 folder slugs; BOTH users own a 'claude' folder, which is
--                   exactly why UNIQUE is on the PAIR and not on context_id alone)
--                * 4 channels linked, 0 widgets linked (prod has 0 widgets)
--                * 0 collection names changed, 0 rows touched in folders, 0 in chat_sessions
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-014.sh (three schema orders, both collision
--              classes, xmin no-op witnesses, idempotency, and a --self-test mutation
--              mode that proves the harness can fail).

-- ---------------------------------------------------------------------------
-- (1) DDL — additive, idempotent.
--
-- UNIQUE (user_id, context_id) IS ON THE PAIR, DELIBERATELY. A context_id is unique
-- only WITHIN a user: two different users each owning a folder slugged 'claude' is
-- real production data today. A UNIQUE(context_id) would abort this migration on the
-- first apply. It is also the tenant-isolation boundary — every INSERT and every link
-- predicate below is scoped by user_id.
--
-- The FKs are ON DELETE SET NULL, NEVER CASCADE. Deleting a context row must not
-- delete a channel or a widget: the row is a REGISTRY entry, not the entity's owner.
-- If one is ever removed, the resolver's fallback chain (Plan 02: FK -> stored
-- context_id -> computation) re-derives the identity and re-attaches. A CASCADE here
-- would turn a registry cleanup into data loss.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS knowledge_contexts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    context_id VARCHAR(255) NOT NULL,
    display_name VARCHAR(255),
    origin VARCHAR(20) NOT NULL DEFAULT 'channel'
        CHECK (origin IN ('channel', 'widget', 'demo', 'document')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT knowledge_contexts_user_context_unique UNIQUE (user_id, context_id)
);

ALTER TABLE channels ADD COLUMN IF NOT EXISTS knowledge_context_id UUID
    REFERENCES knowledge_contexts(id) ON DELETE SET NULL;
ALTER TABLE widgets  ADD COLUMN IF NOT EXISTS knowledge_context_id UUID
    REFERENCES knowledge_contexts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_contexts_user_id
    ON knowledge_contexts(user_id);
CREATE INDEX IF NOT EXISTS idx_channels_knowledge_context_id
    ON channels(knowledge_context_id);
CREATE INDEX IF NOT EXISTS idx_widgets_knowledge_context_id
    ON widgets(knowledge_context_id);

COMMENT ON TABLE knowledge_contexts IS
    'One row per knowledge namespace: the (user_id, context_id) pair that names a Qdrant collection (cc-{normalized user_id}-{normalized context_id}-{type}) and keys the chat-copilot persona. The D-01 cross-service wire unit, given an owner (D-06, ADR-0001).';
COMMENT ON COLUMN knowledge_contexts.context_id IS
    'The RAW context identifier — folder slug, channel id, or widget slug/id — NOT normalized. Same value as channels.context_id (KC-2): the wire contract carries the raw id and chat-copilot normalizes it itself. Unique per user, never globally.';
COMMENT ON COLUMN knowledge_contexts.display_name IS
    'Human label for UI surfaces (KC-4). Cosmetic only — never an input to routing or naming.';
COMMENT ON COLUMN knowledge_contexts.origin IS
    'PROVENANCE ONLY — how this row came to exist. NEVER a routing input and never branched on outside logging/drift detection. A standalone widget may legitimately attach to an origin=''channel'' row when its slug collides with a channel context_id of the same user; keying authority on origin would orphan that widget''s vectors. Routing authority is the (user_id, context_id) pair, and nothing else.';
COMMENT ON COLUMN channels.knowledge_context_id IS
    'FK to this channel''s knowledge namespace. Nullable during rollout (the resolver keeps a fallback chain, KC-17). ON DELETE SET NULL — losing the registry row must never delete the channel.';
COMMENT ON COLUMN widgets.knowledge_context_id IS
    'FK to this widget''s knowledge namespace. A CHANNEL-BOUND widget points at its CHANNEL''s row, never one of its own (KC-15) — which is what demotes widget.channel_id from resolution (KC-18). Nullable during rollout. ON DELETE SET NULL.';

-- ---------------------------------------------------------------------------
-- (2) KC-15 BACKFILL — five statements. THE ORDER IS THE CORRECTNESS ARGUMENT.
--     Do not reorder them.
-- ---------------------------------------------------------------------------

-- (2a) One row per distinct (user_id, context_id) across CHANNELS, sourced from KC-2's
-- STORED column and never re-joined to `folders`. Re-deriving from folders here would
-- contradict stored-wins (D-05) and could hand a channel a different identity than the
-- one its live collection is named for.
--
-- Two things are load-bearing and neither is optional:
--
--   * GROUP BY collapses TWO CHANNELS OF THE SAME USER SHARING A FOLDER SLUG into ONE
--     row. A plain `SELECT DISTINCT c.user_id, c.context_id, c.name` would emit two
--     rows for the same pair whenever the channel names differ, and the UNIQUE
--     constraint would abort the migration mid-flight. MIN(c.name) is only there to
--     make display_name deterministic.
--
--   * ON CONFLICT ... DO NOTHING makes a re-run — and every future collision class —
--     a no-op instead of a constraint violation.
INSERT INTO knowledge_contexts (user_id, context_id, display_name, origin)
SELECT c.user_id, c.context_id, MIN(c.name), 'channel'
FROM channels c
WHERE c.context_id IS NOT NULL
GROUP BY c.user_id, c.context_id
ON CONFLICT (user_id, context_id) DO NOTHING;

-- (2b) Link the channels BY LOOKUP.
--
-- By lookup, never by RETURNING: an ON CONFLICT DO NOTHING insert returns NOTHING for
-- the rows it skipped, so a RETURNING-based link would silently leave every colliding
-- channel unlinked. The lookup finds the row whether this run created it or a previous
-- one did — which is also what makes the statement idempotent.
--
-- `kc.user_id = c.user_id` is the tenant boundary: a same-slug channel of a DIFFERENT
-- user can never match.
UPDATE channels c
SET knowledge_context_id = kc.id
FROM knowledge_contexts kc
WHERE kc.user_id = c.user_id
  AND kc.context_id = c.context_id
  AND c.knowledge_context_id IS NULL;

-- (2c) KC-15's CORE RULE — a channel-bound widget points at its CHANNEL's row, never
-- one of its own.
--
-- THIS MUST RUN BEFORE (2d). That ordering is the whole guarantee: once a channel-bound
-- widget has a non-NULL FK it cannot fall through into the standalone insert, so it can
-- never mint a private context row that would split its vectors from its channel's.
-- (2d)'s own `w.channel_id IS NULL` guard is the second lock on the same door.
UPDATE widgets w
SET knowledge_context_id = c.knowledge_context_id
FROM channels c
WHERE w.channel_id = c.id
  AND c.knowledge_context_id IS NOT NULL
  AND w.knowledge_context_id IS NULL;

-- (2d) One row per distinct (user_id, slug||id) across STANDALONE widgets.
--
--   * NULLIF(w.slug, '') mirrors the TS rule `widget.slug || widget.id`: JS treats ''
--     as FALSY and falls through to the id, but SQL's COALESCE('', x) returns ''. Without
--     NULLIF an empty-string slug would register the context '' — a namespace that
--     matches no collection that exists. (Seeded as W8 in the validation harness.)
--
--   * `w.user_id IS NOT NULL` is REQUIRED — widgets.user_id is nullable. Such a widget
--     cannot resolve today either (the resolver throws); it gets no row and a NULL FK,
--     and the KC-19 invariant checker (Plan 03) reports it. It must not crash the
--     migration.
--
--   * ON CONFLICT ... DO NOTHING is what absorbs the CROSS-ENTITY collision: a
--     standalone widget whose slug equals one of the SAME user's channel context_ids.
--     No second row is created; (2e) then attaches the widget to the channel's existing
--     row, and both entities point at it. That is correct — they are the same namespace.
--
-- THE ADOPTED DEMO WIDGET (is_demo=false, user_id = the ADOPTING user, stored collection
-- name still under DEMO_ACCOUNT_ID) falls through here as an ordinary standalone widget
-- and gets the pair (adopting_user, widget.id) with origin='widget'. That is deliberate,
-- not a bug to "fix" to DEMO_ACCOUNT_ID:
--   - it is exactly what resolveForWidget returns for such a widget TODAY, and
--   - (userId, contextId) is the D-01 wire unit consumed by transcriptMemoryService and
--     the kernel persona key — changing it would break ingest for adopted content.
-- Plan 02 makes adoptDemoContent re-point the FK to this SAME pair at adoption time, so
-- a widget adopted after this migration lands on the row a backfilled one would have.
-- Its STORED qdrant_collection_name is not touched (D-07): that name remains the read
-- authority for the physical collection. The divergence is the shield (spec Amendment 1).
INSERT INTO knowledge_contexts (user_id, context_id, display_name, origin)
SELECT w.user_id,
       COALESCE(NULLIF(w.slug, ''), w.id::text),
       MIN(w.name),
       CASE WHEN bool_or(w.is_demo) THEN 'demo' ELSE 'widget' END
FROM widgets w
WHERE w.channel_id IS NULL
  AND w.user_id IS NOT NULL
  AND w.knowledge_context_id IS NULL
GROUP BY w.user_id, COALESCE(NULLIF(w.slug, ''), w.id::text)
ON CONFLICT (user_id, context_id) DO NOTHING;

-- (2e) Link the standalone widgets BY LOOKUP — which is what makes the cross-entity
-- collision above resolve to the ONE existing row (the channel's), with both the channel
-- and the widget pointing at it.
UPDATE widgets w
SET knowledge_context_id = kc.id
FROM knowledge_contexts kc
WHERE w.channel_id IS NULL
  AND w.user_id IS NOT NULL
  AND kc.user_id = w.user_id
  AND kc.context_id = COALESCE(NULLIF(w.slug, ''), w.id::text)
  AND w.knowledge_context_id IS NULL;

-- Every statement above is guarded on `knowledge_context_id IS NULL` or by
-- ON CONFLICT DO NOTHING. That is what makes the whole migration re-runnable: a second
-- apply rewrites ZERO rows (proved with xmin witnesses in the validation harness).

-- ---------------------------------------------------------------------------
-- (3) WHAT THIS MIGRATION MUST NOT DO — D-07.
--
-- This file issues NO UPDATE against:
--     channels.context_id
--     channels.qdrant_collection_name
--     widgets.qdrant_collection_name
-- and it touches NEITHER `folders` NOR `chat_sessions` — not one row.
--
-- Those three columns name Qdrant collections that PHYSICALLY EXIST TODAY. Rewriting
-- any of them would move the read target away from the data: the vectors would still be
-- in the old collection while every query went to the new name. This migration ADDS a
-- registry layer OVER that identity; it does not restate, normalize, or "repair" it.
--
-- In particular, an ADOPTED DEMO WIDGET stores a name under DEMO_ACCOUNT_ID while its
-- user_id is the adopting user, so its knowledge_contexts row (user_id = adopting user)
-- DELIBERATELY DISAGREES with its stored collection name. That is the pre-existing,
-- documented divergence (spec Amendment 1). The FK row is the REGISTRY; the stored name
-- remains the READ AUTHORITY (Plan 02 keeps that shield). DO NOT "repair" it here — an
-- UPDATE that made them agree would point the widget at an empty collection.
--
-- A grep gate in the plan's verify and assertions 9/10/11 of
-- scripts/validate-migration-014.sh enforce all of this.
-- ---------------------------------------------------------------------------

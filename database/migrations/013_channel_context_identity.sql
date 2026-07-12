-- Migration: Materialize the channel's knowledge-context identity (KC-2)
-- Version: 013
-- Date: 2026-07-11
-- Description: Adds channels.context_id and channels.qdrant_collection_name and
--              backfills them from current truth using exactly the D-04 rule that
--              src/services/context/knowledgeContextResolver.ts implements
--              (foldered channel -> folder slug; otherwise -> channel.id). Also
--              repairs the two known legacy damage classes: F-02 channel-bound
--              widgets whose stored collection name diverged (KC-11), and F-01
--              chat_sessions still holding a raw channelId as context_id (KC-12).
--
--              D-07 — THIS MIGRATION RECORDS TRUTH, IT NEVER MOVES DATA. No Qdrant
--              collection is renamed, nothing is re-ingested. The names backfilled
--              here reproduce, byte-for-byte, the collections that ALREADY exist in
--              Qdrant (proved by the read-only prod dry-run in
--              .planning/phases/23-materialized-context-identity/23-PROD-DRYRUN.md).
--
--              Expected effect in prod: 4 channels backfilled (all foldered),
--              0 widgets repaired (prod has 0 widgets), exactly 2 chat_sessions
--              repaired (the other 7 already hold the folder slug and are untouched).

-- ---------------------------------------------------------------------------
-- (1) DDL — additive, idempotent.
-- ---------------------------------------------------------------------------

ALTER TABLE channels ADD COLUMN IF NOT EXISTS context_id VARCHAR(255);
ALTER TABLE channels ADD COLUMN IF NOT EXISTS qdrant_collection_name VARCHAR(255);

COMMENT ON COLUMN channels.context_id IS
    'Materialized knowledge-context identity (D-05). Stores the RAW folder slug (or the raw channel id for a folderless channel) — NOT a normalized value, because the cross-service wire contract carries the raw contextId and chat-copilot normalizes it itself. Authoritative once written: the resolver reads it before recomputing.';
COMMENT ON COLUMN channels.qdrant_collection_name IS
    'Materialized Qdrant collection name for this channel: cc-{normalized user_id}-{normalized context_id}-default. Derived from the STORED context_id (stored-wins, D-05) so it always names the collection for the identity the row actually holds.';

-- ---------------------------------------------------------------------------
-- (2) KC-07 backfill of `channels`.
--
-- These are TWO SEPARATE UPDATEs with SEPARATE guards, and that is DELIBERATE.
-- A single UPDATE guarded by `WHERE context_id IS NULL` would leave a row that has
-- context_id set but a NULL qdrant_collection_name PERMANENTLY UNREACHABLE — the
-- guard would skip it on every future run. Split guards let each column heal
-- independently. Do not merge them.
-- ---------------------------------------------------------------------------

-- (2a) context_id — the RAW slug.
--
-- The LEFT JOIN is what preserves the folderless channel (F-03 legacy branch):
-- no folder row -> f.slug is NULL -> COALESCE falls through to the channel id.
--
-- NULLIF(f.slug, '') IS MANDATORY. The TS rule is `folder.slug || channel.id`, and
-- JS treats '' as FALSY, so an empty-string slug falls through to channel.id. SQL's
-- COALESCE('', x) returns '' — it does NOT fall through. Without NULLIF the SQL and
-- the TS resolver would disagree for an empty-string slug, and stored truth would
-- diverge from computed truth. (No such row exists in prod today; the Docker
-- validation seeds one precisely so this can never ship undetected.)
--
-- `WHERE c.context_id IS NULL` is what makes this idempotent: a second run updates
-- 0 rows. UUIDs are cast to text explicitly so the concatenation is deterministic.
UPDATE channels c
SET context_id = COALESCE(NULLIF(f.slug, ''), c.id::text)
FROM channels c2
LEFT JOIN folders f ON f.id = c2.folder_id
WHERE c2.id = c.id
  AND c.context_id IS NULL;

-- (2b) qdrant_collection_name — derived from the STORED context_id, and NORMALIZED.
--
-- Two properties, both load-bearing:
--
--   * It derives the name from the STORED context_id, not from a fresh folder join.
--     That is stored-wins (D-05) expressed in SQL: the name recorded is always the
--     name FOR THE IDENTITY THE ROW ACTUALLY HOLDS, so this statement can never
--     re-point a row at a collection other than its own stored identity. It also
--     means a row with context_id set and the name NULL is healable — which is the
--     entire reason for the split guard above.
--
--   * regexp_replace(x, '[^a-zA-Z0-9]', '-', 'g') is the BYTE-EXACT SQL MIRROR of
--     normalizeId (knowledgeContextResolver.ts:74-80): every non-[a-zA-Z0-9] char
--     becomes exactly one '-', with no collapsing and no trimming — which is
--     precisely what the per-character 'g' replace does. It is applied to the
--     user_id and context_id SEGMENTS and to NOTHING ELSE: the 'cc-' / '-default'
--     literals and the '-' separators are structure, not payload, and the literal
--     'default' is already conforming. On every id shape that exists today this is
--     the identity function, so NO EXISTING COLLECTION IS RENAMED (D-07). It is here
--     so that a future non-conforming slug yields the SAME name in SQL as in TS
--     instead of silently diverging. Do not "simplify" it away as unnecessary —
--     scripts/validate-migration-013.sh seeds a '_'-bearing slug to prove the parity.
UPDATE channels c
SET qdrant_collection_name =
      'cc-' || regexp_replace(c.user_id::text, '[^a-zA-Z0-9]', '-', 'g')
          || '-' || regexp_replace(c.context_id, '[^a-zA-Z0-9]', '-', 'g')
          || '-default'
WHERE c.qdrant_collection_name IS NULL
  AND c.context_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- (3) KC-11 — repair channel-bound widgets whose stored name diverged (F-02).
--
-- Scoped `WHERE w.channel_id = c.id`, so it touches CHANNEL-BOUND widgets ONLY.
-- A STANDALONE widget's stored name is the ADOPTED-DEMO SHIELD (adoptDemoContent
-- re-keys widget.userId but deliberately never touches qdrant_collection_name, so
-- the stored name is the only record of where those vectors actually live) — SQL
-- must NEVER rewrite it, and this predicate makes it structurally unreachable.
--
-- A no-op in prod today (0 widgets), but this is live code for the demo/adoption
-- flow and for any fresh install.
-- ---------------------------------------------------------------------------

UPDATE widgets w
SET qdrant_collection_name = c.qdrant_collection_name
FROM channels c
WHERE w.channel_id = c.id
  AND c.qdrant_collection_name IS NOT NULL
  AND w.qdrant_collection_name IS DISTINCT FROM c.qdrant_collection_name;

-- ---------------------------------------------------------------------------
-- (4) KC-12 — repair the F-01 chat_sessions rows.
--
-- Exactly the sessions still holding a raw channelId as their context_id get moved
-- onto the channel's materialized identity. The `c.context_id IS DISTINCT FROM
-- c.id::text` guard is what protects a legitimately FOLDERLESS channel's sessions:
-- for those, context_id = channel.id is CORRECT and must not be rewritten.
--
-- Touches exactly 2 rows in prod; the 7 rows already holding the folder slug
-- 'claude' are untouched.
-- ---------------------------------------------------------------------------

UPDATE chat_sessions s
SET context_id = c.context_id
FROM channels c
WHERE s.channel_id = c.id
  AND s.context_id = c.id::text
  AND c.context_id IS DISTINCT FROM c.id::text;

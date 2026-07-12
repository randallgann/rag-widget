-- Rollback for 014_knowledge_contexts.sql
--
-- Drops the two FK columns FIRST, then the table. That order is required: the columns
-- reference knowledge_contexts(id), so dropping the table first would either fail or
-- need a CASCADE (which would silently drop the columns anyway, unlogged).
--
-- THIS ROLLBACK IS LOSSLESS. The knowledge-context identity is not deleted by it — it
-- is still fully recorded where KC-2 (migration 013) put it:
--     channels.context_id / channels.qdrant_collection_name
--     widgets.qdrant_collection_name
-- and it remains re-derivable by src/services/context/knowledgeContextResolver.ts. A
-- rollback loses the REGISTRY, not the TRUTH; re-applying 014 reconstructs exactly the
-- same rows and the same linkage (asserted in scripts/validate-migration-014.sh).
--
-- No Qdrant collection is touched here either. Nothing was renamed on the way up, so
-- there is nothing to rename on the way down (D-07).

ALTER TABLE channels DROP COLUMN IF EXISTS knowledge_context_id;
ALTER TABLE widgets  DROP COLUMN IF EXISTS knowledge_context_id;

DROP TABLE IF EXISTS knowledge_contexts;

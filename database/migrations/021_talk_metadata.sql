-- Migration: talk metadata for the Conference Talks collection (TC2)
-- Version: 021
-- Date: 2026-10-22
-- Description: One row per video of a talks collection, with the conference, year and speakers
--              the TC3 search_talks filters will use. Loaded from the reviewed CSV
--              (docs/talks/2026.csv in llmexpert-platform) by dist/scripts/talks-metadata.js;
--              it is derived data and can be rebuilt from that CSV at any time.
--
--              Plan: docs/milestones/TALKS_COLLECTION_PLAN.md §10 (TC2) in llmexpert-platform.
--              Numbered 021: 020 is the #34 wallet (§9.2).
--
--              No Qdrant collection is touched and no collection name is involved.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-021.sh.

CREATE TABLE IF NOT EXISTS talk_metadata (
    video_id UUID PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    conference TEXT NOT NULL,
    conference_slug TEXT NOT NULL,
    year SMALLINT NOT NULL,
    speakers TEXT[] NOT NULL DEFAULT '{}',
    event_label TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_talk_metadata_collection_conference_year
    ON talk_metadata(collection_id, conference_slug, year);
CREATE INDEX IF NOT EXISTS idx_talk_metadata_speakers ON talk_metadata USING GIN (speakers);

COMMENT ON TABLE talk_metadata IS
    'Conference-talk facts for a video in a talks collection (TC2): conference, year, speakers. Loaded from the reviewed docs/talks CSV by dist/scripts/talks-metadata.js; re-derivable.';

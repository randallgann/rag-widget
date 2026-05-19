-- Migration: Add product_surface column to users for Creator/Studio feature flag
-- Version: 008
-- Date: 2026-05-18
-- Description: Adds product_surface ENUM column to users table with default 'studio'.
--              Every existing row is backfilled to 'studio' via the column default on ADD COLUMN.
--              This establishes the FLAG-01 foundation for the Creator/Studio feature tier system.

-- Create the ENUM type for product surface (idempotent guard)
DO $$ BEGIN
  CREATE TYPE product_surface_enum AS ENUM ('creator', 'studio');
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- Add product_surface column to users (idempotent)
-- PostgreSQL backfills existing rows with the DEFAULT value on ADD COLUMN with NOT NULL
ALTER TABLE users
ADD COLUMN IF NOT EXISTS product_surface product_surface_enum NOT NULL DEFAULT 'studio';

-- Document the column semantics
COMMENT ON COLUMN users.product_surface IS 'Product surface tier: creator = Creator plan (limited features, no YouTube/Upload/Library), studio = Studio plan (full feature access). Defaults to studio so no existing user loses access.';

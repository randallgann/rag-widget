-- Migration: Add home view configuration to widgets
-- Version: 003
-- Date: 2026-01-29
-- Description: Adds home_view_config JSONB column to widgets table for help center landing page

-- Add home_view_config column to widgets table
ALTER TABLE widgets ADD COLUMN IF NOT EXISTS home_view_config JSONB DEFAULT NULL;

-- Add comment for documentation
COMMENT ON COLUMN widgets.home_view_config IS 'Home view configuration for help center landing page. Schema: {enabled: boolean, greeting: string, logoUrl?: string, showStartChat: boolean, ticketCategories: Array<{id, label, icon, enabled}>, bookmarks: Array<{id, label, icon, url}>}';

-- Create an index for querying widgets with home view enabled
-- Using a partial index since most widgets won't have this configured initially
CREATE INDEX IF NOT EXISTS idx_widgets_home_view_enabled
  ON widgets ((home_view_config->>'enabled'))
  WHERE home_view_config IS NOT NULL;

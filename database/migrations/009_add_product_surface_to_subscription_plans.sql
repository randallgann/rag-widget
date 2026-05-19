-- Migration: Add product_surface column to subscription_plans + seed Creator/Studio rows
-- Version: 009
-- Date: 2026-05-19
-- Description: Extends subscription_plans with a nullable product_surface ENUM column.
--              Legacy rows (Starter, Pro, Business) stay NULL so the Stripe webhook will
--              NOT flip their subscribers' users.product_surface (per phase-16 D-L1).
--              Two new plan rows are seeded: Creator (product_surface='creator') and
--              Studio (product_surface='studio'). Their stripe_price_id values are read
--              from PostgreSQL GUC custom settings (`app.stripe_creator_price_id` and
--              `app.stripe_studio_price_id`) which the deploy pipeline injects via
--              `SET LOCAL` / `psql -v` per D-S2. `current_setting(..., true)` returns
--              NULL if the GUC is unset, which is acceptable for idempotency — the
--              downstream stripeService.validatePriceId() rejects NULL priceIds.
--
-- Idempotency note: subscription_plans.name has NO UNIQUE constraint (see init.sql
-- lines 308-322), so bare `ON CONFLICT DO NOTHING` is invalid here. We use
-- INSERT ... SELECT ... WHERE NOT EXISTS guards instead.
-- The product_surface_enum type was created by migration 008 (users.product_surface)
-- and is NOT redeclared here.

-- Add nullable product_surface column (idempotent)
ALTER TABLE subscription_plans
ADD COLUMN IF NOT EXISTS product_surface product_surface_enum NULL;

-- Document the column semantics
COMMENT ON COLUMN subscription_plans.product_surface IS 'Maps a subscription plan to the user product surface tier (creator | studio). NULL for legacy token plans — webhook will not flip user surface on those.';

-- Seed Creator row (idempotent: skip if a row named 'Creator' already exists)
INSERT INTO subscription_plans
  (name, description, price_cents, tokens_included, widgets_included,
   stripe_price_id, features, is_active, sort_order, product_surface)
SELECT
  'Creator',
  'Turn your YouTube channel into an AI knowledge base',
  4900,
  250000,
  1,
  current_setting('app.stripe_creator_price_id', true),
  '["1 YouTube channel", "Transcript-based knowledge base", "Embeddable chat widget for your site", "Included tokens for conversations"]'::jsonb,
  TRUE,
  10,
  'creator'
WHERE NOT EXISTS (SELECT 1 FROM subscription_plans WHERE name = 'Creator');

-- Seed Studio row (idempotent: skip if a row named 'Studio' already exists)
INSERT INTO subscription_plans
  (name, description, price_cents, tokens_included, widgets_included,
   stripe_price_id, features, is_active, sort_order, product_surface)
SELECT
  'Studio',
  'For educators who need full content flexibility',
  14900,
  500000,
  999,
  current_setting('app.stripe_studio_price_id', true),
  '["Unlimited channels", "Transcript-based knowledge base", "Embeddable chat widget for your site", "Document upload", "URL crawl", "Multi-model selector", "Included tokens for conversations"]'::jsonb,
  TRUE,
  11,
  'studio'
WHERE NOT EXISTS (SELECT 1 FROM subscription_plans WHERE name = 'Studio');

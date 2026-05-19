-- Rollback: Remove Creator/Studio seed rows and product_surface column from subscription_plans
-- Version: 009
-- Date: 2026-05-19
-- Description: Reverses 009_add_product_surface_to_subscription_plans.sql.
--              Deletes the Creator and Studio plan rows, then drops the product_surface
--              column. Does NOT drop product_surface_enum — it is still in use by
--              users.product_surface (introduced in migration 008).

DELETE FROM subscription_plans WHERE name IN ('Creator', 'Studio');

ALTER TABLE subscription_plans DROP COLUMN IF EXISTS product_surface;

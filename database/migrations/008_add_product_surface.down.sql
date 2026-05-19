-- Rollback: Remove product_surface column from users
-- Version: 008
-- Date: 2026-05-18
-- Description: Reverses 008_add_product_surface.sql.
--              Drops the product_surface column from users then removes the ENUM type.

ALTER TABLE users DROP COLUMN IF EXISTS product_surface;

DROP TYPE IF EXISTS product_surface_enum;

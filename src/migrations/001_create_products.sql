CREATE TABLE products (
    id           uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    sku          text         NOT NULL,
    name         text         NOT NULL,
    description  text         NOT NULL DEFAULT '',
    category     text         NOT NULL,
    -- Money as integer minor units (cents) to avoid floating point rounding.
    price_cents  bigint       NOT NULL CHECK (price_cents >= 0),
    currency     char(3)      NOT NULL DEFAULT 'USD',
    stock        integer      NOT NULL DEFAULT 0 CHECK (stock >= 0),
    attributes   jsonb        NOT NULL DEFAULT '{}'::jsonb,
    -- Incremented on every update; exposed as the ETag for optimistic concurrency.
    version      integer      NOT NULL DEFAULT 1,
    -- Millisecond precision so values round-trip exactly through JS Date,
    -- which keeps keyset-pagination cursors on created_at exact.
    created_at   timestamptz(3) NOT NULL DEFAULT now(),
    updated_at   timestamptz(3) NOT NULL DEFAULT now(),
    deleted_at   timestamptz(3)
);

-- All indexes are partial on live rows: deleted products never appear in reads,
-- and every read query includes `deleted_at IS NULL` so the planner can use them.

-- SKU is unique among live products; a deleted product's SKU can be reused.
CREATE UNIQUE INDEX products_sku_live_uq ON products (sku) WHERE deleted_at IS NULL;

-- Default listing order (newest first), with and without a category filter.
CREATE INDEX products_created_idx
    ON products (created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX products_category_created_idx
    ON products (category, created_at DESC, id DESC) WHERE deleted_at IS NULL;

-- Price sorting / price-range filtering, with and without a category filter.
-- Btree indexes scan backwards for price DESC, so one index covers both directions.
CREATE INDEX products_price_idx
    ON products (price_cents, id) WHERE deleted_at IS NULL;
CREATE INDEX products_category_price_idx
    ON products (category, price_cents, id) WHERE deleted_at IS NULL;

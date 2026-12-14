# Product Catalog API

A REST backend for an e-commerce product catalog: create, read, update, and delete products, and list them with filtering (category, price range), sorting, and cursor pagination.

**Stack:** TypeScript, Node.js, Fastify, PostgreSQL 17, Zod for validation, Vitest for tests.

The design assumes a catalog of a few hundred thousand products where reads far outnumber writes. The sections below explain each decision and the trade-offs behind it.

---

## Quick start

With Docker:

```bash
docker compose up --build        # Postgres + migrations + API on :3000
```

With a local Postgres:

```bash
npm install
createdb catalog
DATABASE_URL=postgres://localhost:5432/catalog npm run migrate
DATABASE_URL=postgres://localhost:5432/catalog npm run seed      # 300k products, ~12s
DATABASE_URL=postgres://localhost:5432/catalog npm run dev
```

Tests run against a real Postgres database (`catalog_test` by default, override with `TEST_DATABASE_URL`):

```bash
createdb catalog_test
npm test
```

Configuration is via environment variables; see [`.env.example`](.env.example).

---

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/products` | List products with filters and pagination |
| `GET` | `/products/:id` | Get one product |
| `POST` | `/products` | Create a product |
| `PATCH` | `/products/:id` | Partially update a product |
| `DELETE` | `/products/:id` | Delete a product (soft delete) |
| `GET` | `/health` | Liveness and database check |

### Product shape

```json
{
  "id": "7b5627a7-b1b2-4093-aaac-b8c3ba523d5f",
  "sku": "SEED-00214701",
  "name": "Product 214701",
  "description": "Seeded product number 214701",
  "category": "books",
  "price_cents": 1003,
  "currency": "USD",
  "stock": 107,
  "attributes": { "color": "green" },
  "version": 1,
  "created_at": "2026-02-24T00:25:46.296Z",
  "updated_at": "2026-02-24T00:25:46.296Z"
}
```

`POST` requires `sku`, `name`, `category`, and `price_cents`. `description`, `currency` (default `USD`), `stock` (default `0`), and `attributes` (default `{}`) are optional. Unknown fields are rejected so client typos fail loudly instead of being silently dropped.

### Listing

```
GET /products?category=books&min_price_cents=1000&max_price_cents=5000&sort=price_asc&limit=20
```

| Param | Notes |
| --- | --- |
| `category` | Exact match on a category slug |
| `min_price_cents`, `max_price_cents` | Inclusive price range |
| `sort` | `newest` (default), `price_asc`, `price_desc` |
| `limit` | 1–100, default 20 |
| `cursor` | The `next_cursor` from the previous page |

```json
{ "data": [ ... ], "next_cursor": "eyJzIjoicHJpY2VfYXNjIiwiayI6MTAwMywi..." }
```

`next_cursor` is `null` on the last page. To get the next page, repeat the request with the same filters and sort and add `&cursor=<next_cursor>`.

### Conditional requests

- Every product response carries `ETag: "<version>"`.
- `GET /products/:id` with `If-None-Match: "<version>"` returns `304 Not Modified` when nothing changed.
- `PATCH` and `DELETE` accept `If-Match: "<version>"`. If someone else modified the product first, the request fails with `412 Precondition Failed` instead of silently overwriting their change.

### Errors

All errors share one shape:

```json
{ "error": { "code": "validation_error", "message": "Request validation failed",
             "details": [{ "path": "price_cents", "message": "Too small: expected number to be >=0" }] } }
```

| Status | When |
| --- | --- |
| 400 | Invalid body, query, id, or cursor |
| 401 | Write without a valid API key (only when `ADMIN_API_KEY` is set) |
| 404 | Product doesn't exist or was deleted |
| 409 | SKU already used by another live product |
| 412 | `If-Match` version is stale |

---

## Design and reasoning

### Datastore: PostgreSQL

The access patterns are what drove the choice:

- **Filter by category and price range, sorted, paginated.** That is an equality filter plus a range filter plus an ordering, which a composite B-tree index serves directly. A key-value store can't do range queries without building secondary indexes by hand. A document store like MongoDB could do it, but it offers nothing here that Postgres lacks.
- **Small dataset.** A few hundred thousand products is roughly 100–200 MB including indexes, so the whole working set fits in memory on a modest instance. Scale here is a read-throughput problem, not a storage or sharding problem, and Postgres scales reads well with replicas.
- **Integrity on writes.** SKU uniqueness, non-negative prices, and atomic version checks are constraints the database enforces, not application code that can race.
- **Flexible attributes.** Products in different categories have different properties (size, color, wattage). A `jsonb` column holds those without a schema migration per category, while the core fields that get filtered and sorted stay as typed columns.

When full-text search or faceted filtering becomes a requirement, I'd add a search engine (OpenSearch, Typesense) fed from Postgres rather than replace it. Postgres stays the source of truth.

### Data model

See [`src/migrations/001_create_products.sql`](src/migrations/001_create_products.sql).

- **Prices are integer cents (`bigint`)**, never floats, so `0.1 + 0.2` rounding bugs can't happen. The API exposes `price_cents` directly so clients don't have to guess at units.
- **UUID primary keys.** They don't leak catalog size or allow enumeration the way sequential ids do, and they can be generated anywhere.
- **`version` column**, incremented on every write. It doubles as the ETag and as the optimistic-concurrency token.
- **Soft delete (`deleted_at`).** Orders, carts, and analytics often reference products, so a hard delete would break history. Every index is partial (`WHERE deleted_at IS NULL`), so deleted rows cost nothing on reads. SKU uniqueness applies only to live products, so a deleted product's SKU can be reused.
- **`timestamptz(3)` (millisecond precision).** JavaScript `Date` has millisecond precision while Postgres defaults to microseconds. Without this, a cursor built from `created_at` would be slightly off from the stored value, and pagination could skip or repeat rows.
- **Category as a text slug** on the product. This keeps the exercise focused. In production I'd probably have a `categories` table (with hierarchy) and a foreign key.

### Indexes

Each listing pattern has an index that matches both its filter and its sort, so Postgres reads exactly `limit + 1` index entries and never sorts:

| Query shape | Index |
| --- | --- |
| newest first | `(created_at DESC, id DESC)` |
| category, newest first | `(category, created_at DESC, id DESC)` |
| price range, sorted by price (asc or desc) | `(price_cents, id)` |
| category + price range, sorted by price | `(category, price_cents, id)` |

`id` is the last column in every index because it's the tie-breaker that makes the sort order total, which keyset pagination needs (many products share a price). B-tree indexes can be scanned backwards, so one index covers both `price_asc` and `price_desc`.

Measured with `EXPLAIN ANALYZE` on 300k seeded rows (20 categories, prices from $0.99 to $2,000), on a laptop:

| Query | Plan | Time |
| --- | --- | --- |
| category + price range, `price_asc`, first page | Index scan, `category_price_idx` | 0.13 ms |
| same, deep page via cursor | Index scan, `category_price_idx` | 0.10 ms |
| no filter, `newest`, deep page via cursor | Index scan, `created_idx` | 0.09 ms |
| category, `newest` | Index scan, `category_created_idx` | 0.09 ms |
| price range, `price_desc` | Backward index scan, `price_idx` | 0.12 ms |
| narrow price range, `newest` (no matching index) | Bitmap scan + top-N sort | 0.94 ms |
| **`OFFSET 200000`**, for comparison | Index scan through 200k rows | **268 ms** |

The one combination without a dedicated index (price range sorted by `newest`) is still under 1 ms, because a narrow range matches few rows and a wide one lets the planner walk `created_idx` and stop early. I didn't add more indexes for it: each one slows down writes and uses memory, and it isn't needed yet.

### Pagination: keyset (cursor), not offset

`OFFSET n` makes the database read and discard `n` rows, so deep pages get slower in direct proportion to depth (268 ms at row 200k in the table above). It also shifts results when products are added or removed between page loads, so users see duplicates or miss items.

Keyset pagination remembers the last row's `(sort_key, id)` and asks for rows strictly after it:

```sql
WHERE (price_cents, id) > ($last_price, $last_id) ORDER BY price_cents, id LIMIT 21
```

That is an index seek, so every page costs the same whether it's the first or the ten-thousandth. I fetch `limit + 1` rows to know whether another page exists, which avoids a `COUNT(*)`.

The cursor is opaque to clients (base64url JSON) so its contents can change later without breaking anyone. It records the sort order it was issued for, and reusing it with a different `sort` returns 400 instead of wrong results.

**Trade-offs:** no "jump to page 37" and no exact total count. That's acceptable for catalog browsing (infinite scroll, next/previous). If a UI needs "about 12,000 results", I'd add an estimated count from the planner or the search engine rather than an exact `COUNT(*)` on every request.

### Scaling reads

Reads are served in layers, each one taking load off the next:

1. **HTTP caching.** `Cache-Control: public, max-age=…` lets a CDN or browser serve repeat requests without reaching the service at all. ETags make revalidation cheap (`304`, no body).
2. **In-process LRU cache** ([`service.ts`](src/products/service.ts)). Individual products (60s TTL) and listing pages (10s TTL) are cached in memory. Concurrent misses for the same key are coalesced into one database query, so a product suddenly getting popular causes one query, not hundreds.
3. **Read replicas.** Reads go through a separate connection pool (`DATABASE_READ_URL`), so pointing it at a replica moves all read traffic off the primary. Writes, and the "does it exist?" check right after a failed write, always use the primary.
4. **Horizontal scaling.** The service is stateless apart from the cache, so more instances can run behind a load balancer.

Load test on one Node process on a laptop (autocannon, 50 connections, against 300k rows):

| Endpoint | Cache on | Cache off |
| --- | --- | --- |
| `GET /products/:id` | ~27,000 req/s, p50 1 ms | ~11,000 req/s, p50 4 ms |
| `GET /products?category=…&min/max_price…&limit=20` | ~9,500 req/s, p50 4 ms | ~4,100 req/s, p50 11 ms |

### Cache consistency

Caching trades some freshness for throughput, so here are the guarantees:

- **On the instance that handles a write**, the change is visible immediately. The product's cache entry is replaced with the new row and all cached listing pages are dropped. Dropping every page is crude but correct: writes are rare, and working out which pages contain a product is hard (a price change can move it between pages).
- **On other instances**, a change shows up within the cache TTL (60s for a product, 10s for listings). For a catalog that's normally fine, and the TTLs are configurable (`0` disables the cache).
- **The update itself is never stale.** `PATCH` with `If-Match` checks the version in the database, not in the cache, so stale reads can't cause lost updates.

If tighter freshness were needed across instances, the next step is broadcast invalidation: Postgres `LISTEN/NOTIFY` (no new infrastructure) or Redis pub/sub, with each instance evicting the affected keys. A shared Redis cache becomes worthwhile once there are enough instances that per-instance hit rates drop.

One more caveat: with a read replica, a read right after a write can hit a replica that hasn't caught up yet. Write responses return the fresh row from the primary, so clients that use the response directly are unaffected.

### Writes

- **Optimistic concurrency.** `UPDATE … WHERE id = $1 AND version = $2` checks and applies the change in one atomic statement, with no locks held between the read and the write. If no row matches, a follow-up query on the primary decides between 404 (gone) and 412 (stale). `If-Match` is optional so simple clients still work; admin tools should always send it.
- **`PATCH` semantics.** Only the fields sent are changed. `attributes` is replaced as a whole rather than deep-merged, which is easier to reason about and lets clients remove keys.
- **SKU conflicts** are enforced by the unique index and mapped to 409, so two concurrent creates with the same SKU can't both succeed.

### Safety

- All SQL is parameterized. The `PATCH` column list is checked against an allow-list even though Zod has already validated the keys.
- `statement_timeout` (5s by default) stops a pathological query from tying up a pooled connection.
- Writes can require `Authorization: Bearer <ADMIN_API_KEY>`. This stands in for real authentication (OAuth/JWT with roles), which is out of scope here.
- Request bodies and queries are validated strictly (types, ranges, lengths, unknown fields rejected), with errors that say which field failed.
- Graceful shutdown: on `SIGTERM`, in-flight requests finish before the connection pool closes.

---

## Project layout

```
src/
  server.ts                 entry point, graceful shutdown
  app.ts                    Fastify setup, error handling, health check
  config.ts                 env-based configuration
  db.ts                     writer/reader connection pools
  errors.ts                 typed HTTP errors
  products/
    routes.ts               HTTP layer: parsing, ETags, status codes, auth
    service.ts              business rules + caching
    repository.ts           SQL
    schema.ts               Zod schemas and types
    cursor.ts               keyset cursor encode/decode
  migrations/               plain SQL, applied in order
  scripts/
    migrate.ts              migration runner (advisory-locked, transactional)
    seed.ts                 generates N products server-side
test/
  products.test.ts          API integration tests against real Postgres
  cursor.test.ts            cursor unit tests
```

Each layer has one job: routes handle HTTP, the service owns caching and business rules, and the repository owns SQL. Swapping the cache for Redis, or adding a search engine for listings, only touches one layer.

## Testing

37 tests run against a real Postgres database, because the behavior that matters most here (index-backed pagination, unique constraints, atomic version checks) lives in the database and mocks would hide it. They cover:

- CRUD happy paths, defaults, `Location`, and `ETag` headers
- Validation failures, malformed JSON, and malformed ids and cursors
- SKU conflicts, including SKU reuse after delete
- Optimistic concurrency (`If-Match` → 412) and `If-None-Match` → 304
- Cache invalidation: updates, creates, and deletes are visible immediately
- Pagination correctness: each sort order walks every row exactly once in the right order, using data with deliberate ties on price and timestamp so the `id` tie-breaker is exercised
- Write protection when an admin API key is configured

CI (GitHub Actions) runs the type check, tests, and build against a Postgres service container.

## What I'd add next

- **Search:** `q=` text search, first with `pg_trgm`/`tsvector`, then a dedicated search engine once relevance ranking and facets matter, kept in sync through an outbox table or change data capture.
- **Richer filters:** multiple categories, `in_stock`, attribute filters (a GIN index on `attributes`).
- **Cross-instance cache invalidation** with `LISTEN/NOTIFY`, plus CDN purge on writes.
- **Idempotency keys** on `POST`, so client retries can't create duplicates when the SKU isn't a reliable natural key.
- **Operations:** OpenAPI spec generated from the Zod schemas, Prometheus metrics (latency, cache hit rate, pool saturation), rate limiting, and real authentication.

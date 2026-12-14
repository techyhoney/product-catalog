function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://localhost:5432/catalog';

export const config = {
  port: int('PORT', 3000),
  host: process.env.HOST ?? '0.0.0.0',
  logLevel: process.env.LOG_LEVEL ?? 'info',

  databaseUrl,
  // Reads can be routed to a replica. Defaults to the primary.
  databaseReadUrl: process.env.DATABASE_READ_URL || databaseUrl,
  dbPoolMax: int('DB_POOL_MAX', 20),
  dbStatementTimeoutMs: int('DB_STATEMENT_TIMEOUT_MS', 5000),

  // When set, POST/PATCH/DELETE require `Authorization: Bearer <key>`.
  adminApiKey: process.env.ADMIN_API_KEY || undefined,

  cache: {
    productTtlMs: int('CACHE_PRODUCT_TTL_MS', 60_000),
    listTtlMs: int('CACHE_LIST_TTL_MS', 10_000),
    maxEntries: int('CACHE_MAX_ENTRIES', 50_000),
  },

  httpCache: {
    productMaxAgeS: int('HTTP_PRODUCT_MAX_AGE_S', 30),
    listMaxAgeS: int('HTTP_LIST_MAX_AGE_S', 10),
  },
} as const;

export type Config = typeof config;

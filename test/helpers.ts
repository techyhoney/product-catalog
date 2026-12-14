import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { config, type Config } from '../src/config.js';
import { createDb, type Db } from '../src/db.js';
import { migrate } from '../src/scripts/migrate.js';

export interface TestContext {
  app: FastifyInstance;
  db: Db;
}

export async function setupDb(): Promise<Db> {
  await migrate(config.databaseUrl, () => {});
  return createDb();
}

export async function freshApp(db: Db, overrides: Partial<Config> = {}): Promise<FastifyInstance> {
  await db.writer.query('TRUNCATE products');
  const app = buildApp({ db, logger: false, config: { ...config, ...overrides } });
  await app.ready();
  return app;
}

let skuSeq = 0;
export function productInput(overrides: Record<string, unknown> = {}) {
  skuSeq += 1;
  return {
    sku: `SKU-${skuSeq}`,
    name: `Product ${skuSeq}`,
    category: 'electronics',
    price_cents: 1999,
    ...overrides,
  };
}

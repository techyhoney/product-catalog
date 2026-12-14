import pg from 'pg';
import { config } from './config.js';

// BIGINT (int8) columns come back as strings by default. Prices are stored in
// minor units and stay far below Number.MAX_SAFE_INTEGER, so parse them.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

function createPool(connectionString: string, applicationName: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: config.dbPoolMax,
    application_name: applicationName,
    statement_timeout: config.dbStatementTimeoutMs,
    idleTimeoutMillis: 30_000,
  });
  // An idle client erroring (e.g. DB restart) must not crash the process.
  pool.on('error', (err) => console.error('postgres pool error', err));
  return pool;
}

export interface Db {
  writer: pg.Pool;
  reader: pg.Pool;
  close(): Promise<void>;
}

export function createDb(): Db {
  const writer = createPool(config.databaseUrl, 'catalog-writer');
  const reader =
    config.databaseReadUrl === config.databaseUrl
      ? writer
      : createPool(config.databaseReadUrl, 'catalog-reader');
  return {
    writer,
    reader,
    async close() {
      await writer.end();
      if (reader !== writer) await reader.end();
    },
  };
}

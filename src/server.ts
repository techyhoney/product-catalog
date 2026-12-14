import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db.js';

const db = createDb();
const app = buildApp({ db });

async function shutdown(signal: string) {
  app.log.info({ signal }, 'shutting down');
  // Stop accepting connections and drain in-flight requests, then release the pool.
  await app.close();
  await db.close();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

app.listen({ port: config.port, host: config.host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

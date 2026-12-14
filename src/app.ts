import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { config as defaultConfig, type Config } from './config.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import { ProductRepository } from './products/repository.js';
import { productRoutes } from './products/routes.js';
import { ProductService } from './products/service.js';

export interface AppOptions {
  db: Db;
  config?: Config;
  logger?: boolean;
}

export function buildApp({ db, config = defaultConfig, logger = true }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: logger ? { level: config.logLevel } : false,
    // Tolerate trailing slashes: /products/ == /products
    routerOptions: { ignoreTrailingSlash: true },
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'validation_error',
          message: 'Request validation failed',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }
    if (err instanceof AppError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    // Fastify's own client errors (malformed JSON, wrong content-type, body too large...).
    const status = (err as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: 'bad_request', message: err.message } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'internal', message: 'Internal server error' } });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'Route not found' } }),
  );

  app.get('/health', async (_req, reply) => {
    try {
      await db.reader.query('SELECT 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  const service = new ProductService(new ProductRepository(db), config.cache);
  productRoutes(app, service, config);

  return app;
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import { preconditionFailed, unauthorized } from '../errors.js';
import {
  idParamSchema,
  listQuerySchema,
  productCreateSchema,
  productUpdateSchema,
  type Product,
} from './schema.js';
import type { ProductService } from './service.js';

const etagOf = (p: Pick<Product, 'version'>) => `"${p.version}"`;

/** Parses `If-Match: "<version>"` into an expected version. `*` or absent means unconditional. */
function expectedVersion(req: FastifyRequest): number | undefined {
  const header = req.headers['if-match'];
  if (header === undefined || header.trim() === '*') return undefined;
  const m = /^\s*(?:W\/)?"(\d+)"\s*$/.exec(header);
  // A tag we didn't issue can never match the current representation.
  if (!m) throw preconditionFailed();
  return Number(m[1]);
}

function notModified(req: FastifyRequest, etag: string): boolean {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  return header.split(',').some((t) => {
    const tag = t.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}

export function productRoutes(
  app: FastifyInstance,
  service: ProductService,
  config: Pick<Config, 'adminApiKey' | 'httpCache'>,
) {
  const requireAdmin = async (req: FastifyRequest) => {
    if (!config.adminApiKey) return;
    if (req.headers.authorization !== `Bearer ${config.adminApiKey}`) throw unauthorized();
  };

  const sendProduct = (reply: FastifyReply, product: Product, status = 200) =>
    reply.code(status).header('etag', etagOf(product)).send(product);

  app.get('/products', async (req, reply) => {
    const query = listQuerySchema.parse(req.query);
    const page = await service.list(query);
    reply.header('cache-control', `public, max-age=${config.httpCache.listMaxAgeS}`);
    return page;
  });

  app.get('/products/:id', async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const product = await service.get(id);
    reply.header('cache-control', `public, max-age=${config.httpCache.productMaxAgeS}`);
    if (notModified(req, etagOf(product))) {
      return reply.code(304).header('etag', etagOf(product)).send();
    }
    return sendProduct(reply, product);
  });

  app.post('/products', { preHandler: requireAdmin }, async (req, reply) => {
    const input = productCreateSchema.parse(req.body);
    const product = await service.create(input);
    reply.header('location', `/products/${product.id}`);
    return sendProduct(reply, product, 201);
  });

  app.patch('/products/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const version = expectedVersion(req);
    const patch = productUpdateSchema.parse(req.body);
    const product = await service.update(id, patch, version);
    return sendProduct(reply, product);
  });

  app.delete('/products/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    await service.delete(id, expectedVersion(req));
    return reply.code(204).send();
  });
}

import { LRUCache } from 'lru-cache';
import type { Config } from '../config.js';
import { notFound, preconditionFailed } from '../errors.js';
import type { ProductRepository } from './repository.js';
import type { ListQuery, Product, ProductCreate, ProductPage, ProductUpdate } from './schema.js';

/**
 * Business logic plus a read-through, in-process cache.
 *
 * Reads dominate, so hot products and hot listing pages are served from memory.
 * `LRUCache.fetch` coalesces concurrent misses for the same key into a single
 * DB query (no thundering herd on a popular product).
 *
 * Writes on this instance invalidate immediately. Other instances converge
 * within the TTL, which bounds staleness (see README: "Caching").
 * A TTL of 0 disables that cache.
 */
export class ProductService {
  private readonly products: LRUCache<string, Product> | null;
  private readonly pages: LRUCache<string, ProductPage, ListQuery> | null;

  constructor(
    private readonly repo: ProductRepository,
    cacheConfig: Config['cache'],
  ) {
    this.products =
      cacheConfig.productTtlMs > 0
        ? new LRUCache<string, Product>({
            max: cacheConfig.maxEntries,
            ttl: cacheConfig.productTtlMs,
            fetchMethod: async (id) => (await repo.findById(id)) ?? undefined,
          })
        : null;
    this.pages =
      cacheConfig.listTtlMs > 0
        ? new LRUCache<string, ProductPage, ListQuery>({
            max: Math.max(Math.floor(cacheConfig.maxEntries / 10), 1),
            ttl: cacheConfig.listTtlMs,
            fetchMethod: async (_key, _stale, { context }) => repo.list(context),
          })
        : null;
  }

  async get(id: string): Promise<Product> {
    const product = this.products ? await this.products.fetch(id) : await this.repo.findById(id);
    if (!product) throw notFound('Product');
    return product;
  }

  async list(query: ListQuery): Promise<ProductPage> {
    if (!this.pages) return this.repo.list(query);
    const key = JSON.stringify([
      query.category, query.min_price_cents, query.max_price_cents,
      query.sort, query.limit, query.cursor,
    ]);
    return (await this.pages.fetch(key, { context: query }))!;
  }

  async create(input: ProductCreate): Promise<Product> {
    const product = await this.repo.create(input);
    this.afterWrite(product.id, product);
    return product;
  }

  async update(id: string, patch: ProductUpdate, expectedVersion?: number): Promise<Product> {
    const product = await this.repo.update(id, patch, expectedVersion);
    if (!product) throw await this.missOrStale(id, expectedVersion);
    this.afterWrite(id, product);
    return product;
  }

  async delete(id: string, expectedVersion?: number): Promise<void> {
    const deleted = await this.repo.softDelete(id, expectedVersion);
    if (!deleted) throw await this.missOrStale(id, expectedVersion);
    this.afterWrite(id);
  }

  private async missOrStale(id: string, expectedVersion?: number) {
    if (expectedVersion !== undefined && (await this.repo.exists(id))) return preconditionFailed();
    return notFound('Product');
  }

  private afterWrite(id: string, fresh?: Product) {
    if (this.products) {
      // delete() also aborts any in-flight fetch for this key, so a read that
      // started before the write can't repopulate the cache with the old row.
      this.products.delete(id);
      if (fresh) this.products.set(id, fresh);
    }
    // Any listing page may include (or now exclude) this product. Writes are
    // rare, so dropping all cached pages is simpler than tracking membership.
    this.pages?.clear();
  }
}

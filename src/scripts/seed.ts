import pg from 'pg';
import { config } from '../config.js';

// Usage: npm run seed -- [count]   (default 300000)
// Generates rows server-side with generate_series, so 300k rows take seconds.
const count = Number(process.argv[2] ?? 300_000);

const CATEGORIES = [
  'electronics', 'books', 'clothing', 'home', 'garden', 'toys', 'sports',
  'beauty', 'grocery', 'automotive', 'office', 'pets', 'music', 'health',
  'jewelry', 'tools', 'baby', 'shoes', 'outdoors', 'games',
];

async function main() {
  const client = new pg.Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    const started = Date.now();
    await client.query(
      `
      INSERT INTO products (sku, name, description, category, price_cents, stock, attributes, created_at, updated_at)
      SELECT
        'SEED-' || lpad(g::text, 8, '0'),
        'Product ' || g,
        'Seeded product number ' || g,
        ($2::text[])[1 + (g % array_length($2::text[], 1))],
        -- Skewed toward cheaper items: $0.99 .. ~$2,000
        99 + floor(power(random(), 3) * 200000)::bigint,
        floor(random() * 500)::int,
        jsonb_build_object('color', (ARRAY['red','green','blue','black','white'])[1 + (g % 5)]),
        ts, ts
      FROM (
        -- Referencing g keeps random() per-row rather than evaluated once.
        SELECT g, now() - (random() * interval '730 days') - (g * interval '0 seconds') AS ts
        FROM generate_series(1, $1::int) AS g
      ) s
      ON CONFLICT DO NOTHING
      `,
      [count, CATEGORIES],
    );
    await client.query('ANALYZE products');
    console.log(`seeded ${count} products in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { after, before, describe, it } from 'node:test';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { compile, isIdSegment } from '../src/compile.ts';
import { operations } from '../src/operation.ts';

import { declarations } from '../src/typescript.ts';
import { browseShop, exchange, isolate } from './helpers.ts';

isolate();

describe('compiling a recording', () => {
  let shop: Shop;
  let result: ReturnType<typeof compile>;
  let exchanges: Awaited<ReturnType<typeof browseShop>>;
  before(async () => {
    shop = await startShop();
    exchanges = await browseShop(shop);
    result = compile(exchanges, { name: 'shop', start: `${shop.url}/`, capturedAt: '2027-01-01T00:00:00Z' });
  });
  after(() => shop.server.close());

  const get = (id: string) => operations(result.spec).find((ref) => ref.id === id)!;

  it('finds and names the operations', () => {
    assert.deepEqual(
      operations(result.spec)
        .map((ref) => `${ref.id} ${ref.method} ${ref.path}`)
        .sort(),
      [
        'createOrders post /api/v1/orders',
        'getOrders get /api/v1/orders',
        'getSession get /api/session',
        'getStores get /api/v1/stores',
        'getStoresMenu get /api/v1/stores/{storeId}/menu',
        'storeHours post /graphql/StoreHours',
      ],
    );
  });

  it('writes no credential into the spec', () => {
    const text = JSON.stringify(result.spec);
    const sid = /sid=([^;]+)/.exec(exchanges[0]!.requestHeaders.cookie!)![1]!;
    const csrf = exchanges.find((e) => e.requestHeaders['x-csrf-token'])!.requestHeaders['x-csrf-token']!;
    assert.ok(!text.includes(sid), 'session cookie');
    assert.ok(!text.includes(csrf), 'CSRF token');
    assert.equal(result.secrets.cookies[0]?.value, sid);
  });

  it('works out that the CSRF token comes from another call', () => {
    assert.deepEqual(get('createOrders').operation['x-apiglass'].binds, [
      { in: 'header', name: 'x-csrf-token', from: { operationId: 'getSession', pointer: '/csrfToken' } },
    ]);
  });

  it('notes where ids can be found', () => {
    assert.deepEqual(get('getStoresMenu').operation['x-apiglass'].sources?.storeId, {
      operationId: 'getStores',
      pointer: '/stores/*/id',
    });
  });

  it('prints types that TypeScript can read', () => {
    const text = declarations('shop', result.spec);
    assert.match(text, /storeId: seen in getStores\(\) at stores\[\]\.id/);
    // Throws on a syntax error, such as a comment that ends too early.
    stripTypeScriptTypes(text);
    assert.throws(() => stripTypeScriptTypes(text.replace('stores[].id', '/stores/*/id')));
  });

  it('separates reads from writes, including over GraphQL', () => {
    assert.equal(get('storeHours').operation['x-apiglass'].effect, 'read');
    assert.equal(get('createOrders').operation['x-apiglass'].effect, 'write');
  });

  it('gives the same spec for the same recording', () => {
    const again = compile(exchanges, {
      name: 'shop',
      start: `${shop.url}/`,
      capturedAt: '2027-01-01T00:00:00Z',
    });
    assert.deepEqual(again.spec, result.spec);
  });
});

describe('filtering', () => {
  it('keeps first-party JSON and drops assets, trackers and failures', () => {
    const { spec, stats } = compile(
      [
        exchange('GET', 'https://www.example.com/app.js', {}, { resourceType: 'script' }),
        exchange('GET', 'https://www.google-analytics.com/g/collect', {}),
        exchange('POST', 'https://www.example.com/telemetry/v1', {}),
        exchange('GET', 'https://api.example.com/items', { items: [] }),
        exchange('GET', 'https://api.example.com/broken', {}, { status: 500 }),
        exchange('GET', 'https://cdn.other.net/feed', { a: 1 }),
      ],
      { name: 'x', start: 'https://www.example.com/' },
    );
    assert.deepEqual(
      operations(spec).map((ref) => ref.path),
      ['/items'],
    );
    assert.deepEqual(stats.skippedHosts, { 'cdn.other.net': 1 });
  });

  it('reads data embedded in a server-rendered page', () => {
    const html =
      '<html><script id="__NEXT_DATA__" type="application/json">{"props":{"price":12}}</script></html>';
    const { spec } = compile(
      [
        exchange('GET', 'https://example.com/product/shoe', null, {
          responseBody: html,
          responseHeaders: { 'content-type': 'text/html' },
          resourceType: 'document',
        }),
      ],
      { name: 'x', start: 'https://example.com/' },
    );
    const [ref] = operations(spec);
    assert.deepEqual(ref!.operation['x-apiglass'].extract, { scriptId: '__NEXT_DATA__' });
  });
});

describe('path parameters', () => {
  it('recognises ids', () => {
    for (const id of [
      '42',
      '9f1c2d3e-aaaa-4bbb-8ccc-1234567890ab',
      '507f1f77bcf86cd799439011',
      'INV-20991',
      '2026-11-30',
    ]) {
      assert.ok(isIdSegment(id), id);
    }
    for (const word of ['orders', 'v2', 'v2beta1', 'search', 'oauth2', 'menu-items', 'top10'])
      assert.ok(!isIdSegment(word), word);
  });

  it('merges slugs only when the answers look the same', () => {
    const product = (slug: string) =>
      exchange('GET', `https://example.com/api/product/${slug}`, { name: slug, price: 3, stock: 1 });
    const slugs = compile(['soup', 'salad', 'bread'].map(product), { name: 'x' });
    assert.deepEqual(
      operations(slugs.spec).map((ref) => ref.path),
      ['/api/product/{productId}'],
    );

    const different = compile(
      [
        exchange('GET', 'https://example.com/api/users', { users: [], total: 1 }),
        exchange('GET', 'https://example.com/api/prices', { currency: 'EUR', rows: [] }),
        exchange('GET', 'https://example.com/api/stock', { items: [], warehouse: 'x' }),
      ],
      { name: 'x' },
    );
    assert.equal(operations(different.spec).length, 3);
  });
});

describe('credentials in unusual places', () => {
  const hex = 'f3a9c1d27be84650a1b2c3d4e5f60718';
  it('hides query keys, personal headers and body fields', () => {
    const { spec, secrets } = compile(
      [
        exchange(
          'POST',
          `https://example.com/api/find?api_key=${hex}&q=shoes`,
          { ok: true },
          {
            requestHeaders: {
              'content-type': 'application/json',
              'x-user': 'someone@example.com',
              'x-app-version': '4.2',
            },
            requestBody: JSON.stringify({ text: 'shoes', auth: { accessToken: hex } }),
          },
        ),
      ],
      { name: 'x' },
    );
    const text = JSON.stringify(spec);
    assert.ok(!text.includes(hex));
    assert.ok(!text.includes('someone@example.com'));
    assert.equal(operations(spec)[0]!.operation['x-apiglass'].headers?.['x-app-version'], '4.2');
    assert.equal(Object.values(secrets.values['https://example.com']!).filter((v) => v === hex).length, 2);
  });

  it('keeps paging cursors, which only look like tokens', () => {
    const { spec } = compile(
      [
        exchange('GET', 'https://example.com/api/rows?pageToken=abc123', {
          rows: [],
          nextPageToken: 'def456',
        }),
      ],
      { name: 'x' },
    );
    assert.equal(operations(spec)[0]!.operation.parameters?.[0]?.name, 'pageToken');
  });
});

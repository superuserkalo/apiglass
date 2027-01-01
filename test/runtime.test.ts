import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { check, heal } from '../src/drift.ts';
import { operations } from '../src/operation.ts';
import { call } from '../src/runtime.ts';
import { loadPolicy, loadSpec, loadState, savePolicy, saveSpec } from '../src/store.ts';
import { ApiglassError } from '../src/types.ts';
import { loadSecrets, saveSecrets, storeCookies } from '../src/vault.ts';
import { addShop, browseShop, isolate } from './helpers.ts';

const home = isolate();
const kind = (expected: string) => (error: unknown) =>
  error instanceof ApiglassError && error.kind === expected;

describe('calling a recorded API', () => {
  let shop: Shop;
  before(async () => {
    shop = await startShop();
  });
  after(() => shop.server.close());
  beforeEach(async () => {
    shop.state.redeployed = false;
    shop.state.browsersOnly = false;
    await savePolicy('shop', { allow: [] });
    await addShop(shop);
  });

  it('replays a read with the saved login', async () => {
    const { data, via } = await call('shop', 'getStoresMenu', { storeId: 4102, lang: 'en' });
    assert.equal((data as any).items.length, 8);
    assert.equal(via, 'http');
  });

  it('blocks writes until they are approved, before anything is sent', async () => {
    const sent = shop.state.log.length;
    await assert.rejects(
      call('shop', 'createOrders', { body: { storeId: 4101, items: ['D102'] } }),
      kind('write_blocked'),
    );
    assert.equal(shop.state.log.length, sent);
  });

  it('fetches a fresh CSRF token for an approved write', async () => {
    const { data, status } = await call(
      'shop',
      'createOrders',
      { body: { storeId: 4101, items: ['D102', 'D103'] } },
      { approve: () => true },
    );
    assert.equal(status, 201);
    assert.equal((data as any).total, 960);
  });

  it('runs an operation that somebody wrote by hand, after approval', async () => {
    const spec = await loadSpec('shop');
    spec.paths['/api/v1/orders']!.post = {
      operationId: 'placeOrder',
      summary: 'Place an order.',
      requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
      responses: {},
      'x-apiglass': {
        transport: 'http',
        effect: 'write',
        binds: [
          { in: 'header', name: 'x-csrf-token', from: { operationId: 'getSession', pointer: '/csrfToken' } },
        ],
      },
    };
    await saveSpec('shop', spec);
    const body = { storeId: 4102, items: ['Flatbread'] };
    await assert.rejects(call('shop', 'placeOrder', { body }), kind('write_blocked'));
    assert.equal((await call('shop', 'placeOrder', { body }, { approve: () => true })).status, 201);
  });

  it('does not trust a spec that labels a write as a read', async () => {
    const spec = await loadSpec('shop');
    spec.paths['/api/v1/orders']!.post!['x-apiglass'].effect = 'read';
    await saveSpec('shop', spec);
    await assert.rejects(
      call('shop', 'createOrders', { body: { storeId: 4101, items: [] } }),
      kind('write_blocked'),
    );
  });

  it('hides credentials that the site sends back', async () => {
    const { data } = await call('shop', 'getSession');
    assert.deepEqual(data, { user: { name: 'Demo' }, csrfToken: '[redacted]' });
  });

  it('sends nothing secret to another server if the spec is edited', async () => {
    const other = await startShop();
    try {
      const spec = await loadSpec('shop');
      // Same machine, other hostname: cookies and headers belong to the host they were recorded on.
      spec.servers = [{ url: other.url.replace('127.0.0.1', 'localhost') }];
      await saveSpec('shop', spec);
      await call('shop', 'getStores').catch(() => {});
      const received = other.state.log.at(-1);
      if (received) assert.equal(received.headers.cookie, undefined);
      await assert.rejects(call('shop', 'getStores'));
    } finally {
      other.server.close();
    }
  });

  it('is tested against a shop that survives nonsense', async () => {
    const headers = {
      cookie: `sid=${[...shop.state.sessions.keys()].at(-1)}`,
      'content-type': 'application/json',
    };
    for (const body of ['{}', 'not json']) {
      assert.equal((await fetch(`${shop.url}/graphql`, { method: 'POST', headers, body })).status, 400);
    }
    assert.equal((await fetch(shop.url, { redirect: 'manual' })).status, 302);
  });

  it('explains bad arguments', async () => {
    await assert.rejects(
      call('shop', 'getStoresMenu', {}),
      (e: ApiglassError) => e.kind === 'invalid_args' && /storeId/.test(e.message),
    );
    await assert.rejects(call('shop', 'getStoresMenu', { storeId: 1, nope: 2 }), (e: ApiglassError) =>
      /nope/.test(e.message),
    );
    await assert.rejects(
      call('shop', 'getMenu'),
      (e: ApiglassError) => e.kind === 'unknown_operation' && !!e.hint,
    );
  });

  it('cannot be walked out of its path', async () => {
    const spec = await loadSpec('shop');
    spec.paths['/api/v1/stores/{storeId}/menu']!.get!.parameters![0]!.schema = { type: 'string' };
    await saveSpec('shop', spec);
    await assert.rejects(call('shop', 'getStoresMenu', { storeId: '..' }), kind('invalid_args'));
    await call('shop', 'getStoresMenu', { storeId: '../../session' }).catch(() => {});
    assert.equal(shop.state.log.at(-1)!.path, '/api/v1/stores/..%2F..%2Fsession/menu');
  });

  it('tells an expired login from a broken endpoint', async () => {
    shop.state.sessions.clear();
    await assert.rejects(
      call('shop', 'getStores'),
      (e: ApiglassError) => e.kind === 'auth_expired' && /apiglass login shop/.test(e.hint!),
    );
  });

  it('asks for a person when the site wants a human', async () => {
    shop.state.browsersOnly = true;
    await assert.rejects(call('shop', 'getStores'), kind('human_needed'));
  });

  describe('after the site is redeployed', () => {
    beforeEach(() => {
      shop.state.redeployed = true;
    });

    it('reports drift, finds the new endpoint and keeps the old name', async () => {
      await assert.rejects(call('shop', 'getStoresMenu', { storeId: 4101 }), kind('drift'));
      const rows = await check('shop');
      assert.deepEqual(
        rows.filter((r) => r.status === 'broken').map((r) => r.operationId),
        ['getStoresMenu'],
      );

      const [row, ...others] = await heal('shop', { exchanges: await browseShop(shop, { order: false }) });
      assert.equal(others.length, 0);
      assert.equal(row!.result, 'moved');
      assert.equal(row!.to, 'GET /api/v2/locations/{locationId}/menu');
      assert.deepEqual(row!.arguments, { added: ['locationId'], removed: ['storeId'] });
      assert.ok(row!.fields!.some((f) => f.path === '$.items[].name' && f.breaking));

      const { data } = await call('shop', 'getStoresMenu', { locationId: 4102 });
      assert.equal((data as any).items[0].title, 'Tomato soup');
      assert.ok((await check('shop')).every((r) => r.status === 'ok' || r.status === 'skipped'));
      assert.deepEqual((await loadState('shop')).drift, {});
    });

    it('leaves the spec alone when nothing similar is found', async () => {
      const exchanges = (await browseShop(shop, { order: false })).filter((e) => !e.url.includes('/menu'));
      const [row] = await heal('shop', { exchanges });
      assert.equal(row!.result, 'not_found');
      assert.ok(
        operations(await loadSpec('shop')).some((ref) => ref.path === '/api/v1/stores/{storeId}/menu'),
      );
    });
  });
});

describe('the vault', () => {
  it('keeps nothing readable on disk', async () => {
    await saveSecrets('vaulttest', {
      cookies: [],
      headers: { 'https://a.com': { authorization: 'Bearer hunter2hunter2' } },
      values: {},
    });
    const raw = readFileSync(join(home, 'vault', 'vaulttest'));
    assert.ok(!raw.includes('hunter2'));
    assert.equal(
      (await loadSecrets('vaulttest')).headers['https://a.com']!.authorization,
      'Bearer hunter2hunter2',
    );
  });

  it('refuses a vault file copied from another API', async () => {
    await saveSecrets('one', { cookies: [], headers: {}, values: {} });
    const { copyFileSync } = await import('node:fs');
    copyFileSync(join(home, 'vault', 'one'), join(home, 'vault', 'two'));
    await assert.rejects(loadSecrets('two'), kind('human_needed'));
  });

  it('leaves no temporary files behind', () => {
    assert.deepEqual(
      readdirSync(join(home, 'vault')).filter((f) => f.endsWith('.tmp')),
      [],
    );
  });

  it('follows rotating cookies and ignores cookies for other domains', () => {
    const jar = [{ name: 'sid', value: 'old', domain: 'app.example.com', path: '/' }];
    const url = new URL('https://app.example.com/x');
    assert.ok(
      storeCookies(jar, url, ['sid=new; Path=/; HttpOnly', 'a=1; Domain=.com', 'b=1; Domain=bank.com']),
    );
    assert.equal(jar.find((c) => c.name === 'sid')!.value, 'new');
    assert.ok(jar.every((c) => c.domain.endsWith('example.com')));
    storeCookies(jar, url, ['sid=; Max-Age=0']);
    assert.ok(!jar.some((c) => c.name === 'sid'));
  });
});

it('remembers what was allowed', async () => {
  await savePolicy('shop', { allow: ['createOrders'] });
  assert.deepEqual((await loadPolicy('shop')).allow, ['createOrders']);
});

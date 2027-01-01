import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { add } from '../src/add.ts';
import { heal } from '../src/drift.ts';
import { operations } from '../src/operation.ts';
import { call } from '../src/runtime.ts';
import { loadSpec, profileDir } from '../src/store.ts';
import type { ApiglassError } from '../src/types.ts';
import { loadSecrets, saveSecrets } from '../src/vault.ts';
import { isolate } from './helpers.ts';

isolate();
// The demo shop answers at once, so there is no need to wait as long as for a real site.
process.env.APIGLASS_SETTLE_MS = '400';
const { chromium } = await import('playwright-core');
const open = (name: string) =>
  chromium
    .launchPersistentContext(profileDir(name), { channel: 'chrome', headless: true })
    .catch(() => undefined);
const probe = await open('probe');
await probe?.close();

/** Uses an installed Chrome. Set APIGLASS_REQUIRE_BROWSER=1 to fail instead of skipping without one. */
const skip = !probe && !process.env.APIGLASS_REQUIRE_BROWSER && 'Chrome is not installed';

describe('with a real browser', { skip }, () => {
  let shop: Shop;
  before(async () => {
    shop = await startShop();
    // Sign in by hand once, as a person would in the window that `apiglass add` opens.
    const context = (await open('shop'))!;
    const page = await context.newPage();
    await page.goto(`${shop.url}/login`);
    await page.getByLabel('Name').fill('demo');
    await page.getByLabel('Password').fill('demo');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(`${shop.url}/`);
    // A session cookie does not survive closing the browser. Real sites set an expiry.
    const [cookie] = await context.cookies();
    await context.addCookies([{ ...cookie!, expires: Date.now() / 1000 + 3600 }]);
    await context.close();
    await add(`${shop.url}/`, { name: 'shop', headless: true });
  });
  after(() => shop.server.close());
  beforeEach(() => {
    shop.state.browsersOnly = false;
  });

  it('records the page and replays it over plain HTTP', async () => {
    const ids = operations(await loadSpec('shop'))
      .map((ref) => ref.id)
      .sort();
    assert.deepEqual(ids, ['getOrders', 'getSession', 'getStores', 'getStoresMenu', 'storeHours']);
    const { data, via } = await call('shop', 'getStoresMenu', { storeId: 4103 });
    assert.equal((data as any).storeId, 4103);
    assert.equal(via, 'http');
    assert.ok(existsSync(profileDir('shop')));
  });

  it('falls back to the browser when the site refuses plain HTTP', async () => {
    shop.state.browsersOnly = true;
    const { data, via } = await call('shop', 'getStoresMenu', { storeId: 4102 });
    assert.equal((data as any).storeId, 4102);
    assert.equal(via, 'browser');
    await assert.rejects(
      call('shop', 'getStores', {}, { browser: false }),
      (e: ApiglassError) => e.kind === 'human_needed',
    );
  });

  it('renews a lost session from the saved profile', async () => {
    await saveSecrets('shop', { ...(await loadSecrets('shop')), cookies: [] });
    const { via } = await call('shop', 'getStores');
    assert.equal(via, 'http');
    assert.ok((await loadSecrets('shop')).cookies.some((c) => c.name === 'sid'));
  });

  it('repairs itself after a redeploy by opening the page again', async () => {
    shop.state.redeployed = true;
    const rows = await heal('shop');
    assert.deepEqual(
      rows.map((r) => `${r.operationId} ${r.result}`),
      ['getStoresMenu moved'],
    );
    assert.equal(
      ((await call('shop', 'getStoresMenu', { locationId: 4101 })).data as any).items[0].title,
      'Tomato soup',
    );
  });

  it('stops and asks for a person when signed out for good', async () => {
    shop.state.sessions.clear();
    await assert.rejects(
      call('shop', 'getStores'),
      (e: ApiglassError) => e.kind === 'auth_expired' && /login shop/.test(e.hint!),
    );
  });
});

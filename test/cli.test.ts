import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { addShop, isolate } from './helpers.ts';

isolate();

function cli(args: string[], stdin = '') {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, ['src/cli.ts', ...args], { env: process.env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(stdin);
  });
}

describe('the command line', { concurrency: 4 }, () => {
  let shop: Shop;
  before(async () => {
    shop = await startShop();
    await addShop(shop);
  });
  after(() => shop.server.close());

  it('prints compact JSON that can be piped', async () => {
    const { code, out } = await cli(['call', 'shop', 'getStoresMenu', '--storeId', '4101', '--lang=en']);
    assert.equal(code, 0);
    assert.equal(out.trim().split('\n').length, 1);
    assert.equal(JSON.parse(out).storeId, 4101);
  });

  it('gives agents a JSON error, a hint and a meaningful exit code', async () => {
    const write = await cli([
      'call',
      'shop',
      'createOrders',
      '--data',
      '{"body":{"storeId":4101,"items":[]}}',
    ]);
    assert.equal(write.code, 3);
    assert.deepEqual(Object.keys(JSON.parse(write.err)), ['error', 'message', 'hint']);
    assert.equal((await cli(['call', 'shop', 'nope'])).code, 2);
    assert.equal((await cli(['constructor'])).code, 2);
  });

  it('does not claim to withdraw a permission from an API that does not exist', async () => {
    const { code, err } = await cli(['deny', 'Shop', '*']);
    assert.equal(code, 2);
    assert.match(err, /Known APIs: shop/);
  });

  it('runs a script from stdin', async () => {
    const { out } = await cli(
      ['run', '-'],
      'const { stores } = await shop.getStores(); return stores.map((s) => s.city)',
    );
    assert.deepEqual(JSON.parse(out), ['Lisbon', 'Porto', 'Braga']);
  });

  it('prints types, a spec and a list', async () => {
    const [types, spec, list] = await Promise.all([
      cli(['types', 'shop']),
      cli(['spec', 'shop']),
      cli(['ls', 'shop', '--json']),
    ]);
    assert.match(types.out, /declare const shop: \{/);
    assert.equal(JSON.parse(spec.out).openapi, '3.1.0');
    assert.ok(JSON.parse(list.out).some((o: any) => o.operationId === 'createOrders' && o.allowed === false));
  });

  it('reports the health of an API', async () => {
    const { code, out } = await cli(['check', 'shop', '--json']);
    assert.equal(code, 0);
    assert.equal(JSON.parse(out).shop.filter((r: any) => r.status === 'ok').length, 5);
  });
});

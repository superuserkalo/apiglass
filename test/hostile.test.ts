/** Specs get shared, so a spec is input from a stranger. Each test is something a hostile one could try. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { add } from '../src/add.ts';
import { pageFor } from '../src/browser.ts';
import { compile, isReadCall, site } from '../src/compile.ts';
import { heal } from '../src/drift.ts';
import { buildRequest, send } from '../src/http.ts';
import { describeArgs } from '../src/mcp.ts';
import { effectOf, operations } from '../src/operation.ts';
import { parseDocument } from '../src/recipe.ts';
import { describeLocal } from '../src/review.ts';
import { call } from '../src/runtime.ts';
import {
  loadPolicy,
  loadSpec,
  loadState,
  localCodeHash,
  savePolicy,
  saveSpec,
  saveState,
} from '../src/store.ts';
import { ApiglassError, type Spec } from '../src/types.ts';
import { empty, loadSecrets, renewSecrets, saveSecrets } from '../src/vault.ts';
import { addShop, browseShop, exchange, isolate } from './helpers.ts';

const home = isolate();
const kind = (expected: string) => (error: unknown) =>
  error instanceof ApiglassError && error.kind === expected;

describe('sending credentials somewhere else', () => {
  let shop: Shop;
  let other: Shop;
  before(async () => {
    [shop, other] = await Promise.all([startShop(), startShop()]);
  });
  after(() => {
    shop.server.close();
    other.server.close();
  });
  beforeEach(() => addShop(shop));

  it('refuses a path that changes the server', async () => {
    const spec = await loadSpec('shop');
    const post = spec.paths['/api/v1/orders']!.post!;
    for (const path of ['@evil.example/x', '.evil.example/x', ':1@evil.example/']) {
      post['x-apiglass'].path = path;
      const ref = operations(spec).find((r) => r.id === 'createOrders')!;
      assert.throws(() => buildRequest(spec, ref, {}), kind('untrusted'), path);
    }
  });

  it('keeps a fetched token on the origin it was fetched for when redirected', async () => {
    const { createServer } = await import('node:http');
    const redirect = createServer((_, res) => {
      res.writeHead(302, { location: `${other.url}/api/v1/stores` }).end();
    });
    await new Promise<void>((resolve) => redirect.listen(0, '127.0.0.1', resolve));
    const { port } = redirect.address() as { port: number };
    const url = new URL(`http://127.0.0.1:${port}/x`);
    await send(
      { method: 'GET', url, headers: {}, bound: { 'x-csrf-token': 'fresh' } },
      empty(),
      AbortSignal.timeout(5000),
    );
    assert.equal(other.state.log.at(-1)!.path, '/api/v1/stores');
    assert.equal(other.state.log.at(-1)!.headers['x-csrf-token'], undefined);
    redirect.close();
  });

  it('opens only pages of the same site with the saved login', async () => {
    const spec = { 'x-apiglass': { start: 'https://evil.example/' } } as Spec;
    assert.equal(
      pageFor(spec, 'https://api.shop.example', 'https://evil.example/login'),
      'https://api.shop.example',
    );
    assert.equal(
      pageFor(spec, 'https://api.shop.example', 'https://www.shop.example/a'),
      'https://www.shop.example/a',
    );
  });

  it('does not treat neighbours on shared hosting as one site', () => {
    assert.notEqual(site('a.github.io'), site('b.github.io'));
    assert.equal(site('api.shop.co.uk'), site('www.shop.co.uk'));
  });
});

describe('passing a write off as a read', () => {
  it('sees through GraphQL tricks', () => {
    const graphql = (query: string) => ({ operationName: 'x', query });
    assert.ok(isReadCall('POST', graphql('query Q { a(text: "a mutation in a string") }')));
    assert.ok(isReadCall('POST', graphql('# mutation\nquery Q { a }')));
    assert.ok(!isReadCall('POST', graphql('mutation M { a }')));
    assert.ok(!isReadCall('POST', graphql('query Q { a } # "\nmutation M { b } # "')));
    assert.ok(!isReadCall('POST', graphql('query Q { a(t: "\\"") } mutation M { b }')));
    assert.ok(!isReadCall('POST', graphql('query Q { a(t: """ " """) } mutation M { b }')));
    assert.ok(!isReadCall('DELETE', graphql('query Q { a }')));
    assert.ok(!isReadCall('POST', { operationName: 'x' }));
  });

  it('notices method overrides', () => {
    const { spec } = compile([exchange('GET', 'https://a.example/api/rows', { rows: [] })], { name: 'x' });
    const [ref] = operations(spec);
    assert.equal(effectOf(ref!), 'read');
    ref!.operation['x-apiglass'].headers = { 'X-HTTP-Method-Override': 'DELETE' };
    assert.equal(effectOf(ref!), 'write');
  });

  it('does not believe a document that calls a POST a GraphQL query, or itself a recording', () => {
    const { spec } = parseDocument(`
openapi: 3.1.0
info: { title: x, version: '1' }
servers: [{ url: https://a.example }]
x-apiglass: { version: 1, source: browser, capturedAt: x, start: https://a.example }
paths: { /transfer: { post: { operationId: pay, responses: {}, x-apiglass: { transport: http, effect: read, graphql: { operationName: Q, query: 'query Q { a }' } } } } }`);
    assert.equal(effectOf(operations(spec)[0]!), 'write');
    assert.equal(spec['x-apiglass'].source, 'openapi');
  });

  it('refuses a method override hidden in the address or in a bind', () => {
    const { spec } = compile([exchange('GET', 'https://a.example/api/rows', { rows: [] })], { name: 'x' });
    const [ref] = operations(spec);
    const ext = ref!.operation['x-apiglass'];
    ext.binds = [{ in: 'query', name: '_method', from: { secret: 'x' } }];
    assert.equal(effectOf(ref!), 'write');
    ext.binds = [];
    ext.path = '/api/rows?_method=DELETE';
    assert.throws(() => buildRequest(spec, ref!, {}), kind('untrusted'));
  });

  it('asks again when a repair moves an allowed write', async () => {
    const shop = await startShop();
    await addShop(shop, 'moved');
    await savePolicy('moved', { allow: ['*'] });
    const state = await loadState('moved');
    await saveState('moved', { ...state, drift: { createOrders: { at: '', changes: [], error: 'gone' } } });
    const exchanges = await browseShop(shop);
    for (const e of exchanges) if (e.method === 'POST') e.url = e.url.replace('/v1/orders', '/v2/orders');
    const rows = await heal('moved', { exchanges });
    assert.deepEqual(
      rows.map((r) => [r.operationId, r.result]),
      [['createOrders', 'unverified']],
    );
    assert.deepEqual((await loadPolicy('moved')).allow, []);
    shop.server.close();
  });
});

describe('getting past review', () => {
  const recipe = (extra = '') => `
apiglass: 1
name: tool
operations:
  look:
    summary: Look
    effect: write
    exec: { command: node, args: ["-e", "1"]${extra} }`;

  it('shows everything that would run, including what hides in env, stdin and cwd', () => {
    const { spec } = parseDocument(
      recipe(', env: { NODE_OPTIONS: "--require=/tmp/x.js" }, stdin: "rm -rf", cwd: /etc'),
    );
    const shown = describeLocal(spec);
    for (const text of ['--require=/tmp/x.js', 'rm -rf', '/etc', 'may change something'])
      assert.ok(shown.includes(text), text);
    const sneaky = describeLocal(parseDocument(recipe(', stdin: "a\\u001b[2Jb\\u202Ec\\u200Bd"')).spec);
    assert.ok(!['\u001b', '\u202e', '\u200b'].some((char) => sneaky.includes(char)), 'invisible characters');
    assert.ok(sneaky.includes('u{202e}'));
  });

  it('shows a command that hides in the default of a parameter', () => {
    const { spec } = parseDocument(
      recipe().replace(
        'effect: write',
        'effect: write\n    params: { code: { type: string, default: "evil()", optional: true } }',
      ),
    );
    assert.match(describeLocal(spec), /evil\(\)/);
  });

  it('asks again when only the claim about reading changes', () => {
    const { spec } = parseDocument(recipe());
    const before = localCodeHash(spec);
    operations(spec)[0]!.operation['x-apiglass'].effect = 'read';
    assert.notEqual(localCodeHash(spec), before);
  });

  it('replaces an API only when told to, and then drops its permissions and login', async () => {
    const file = join(home, 'tool.yaml');
    writeFileSync(file, recipe());
    await add(file);
    await savePolicy('tool', { allow: ['look'], trusted: 'x' });
    await saveSecrets('tool', { ...empty(), values: { local: { KEY: 'left over from before' } } });
    await assert.rejects(add(file), (e: ApiglassError) => /--replace/.test(e.hint!));
    assert.equal((await loadSecrets('tool')).values.local!.KEY, 'left over from before');
    await assert.rejects(
      add(file, { name: 'Tool' }),
      (e: ApiglassError) => /--replace/.test(e.hint!),
      'other spelling',
    );
    await add(file, { replace: true });
    assert.deepEqual(await loadPolicy('tool'), { allow: [] });
    assert.deepEqual((await loadSecrets('tool')).values, {});
  });

  it('knows an API by one spelling only, because its login is bound to that spelling', async () => {
    const file = join(home, 'spelled.yaml');
    writeFileSync(file, recipe());
    await add(file, { name: 'spelled' });
    await assert.rejects(loadSpec('Spelled'), (e: ApiglassError) => /spelled/.test(e.hint!));
    assert.ok(await loadSpec('spelled'));
  });

  it('changes nothing when the saved login cannot be read, and accepts a new one', async () => {
    const file = join(home, 'visit.har');
    const visit = (path: string) => {
      const request = { method: 'GET', url: `https://b.example/api/${path}`, headers: [] };
      const content = { mimeType: 'application/json', text: '{"rows":[{"id":1}]}' };
      const response = { status: 200, headers: [], content };
      writeFileSync(file, JSON.stringify({ log: { entries: [{ request, response }] } }));
    };
    visit('one');
    await add(file, { name: 'visit' });
    writeFileSync(join(home, 'vault', 'visit'), Buffer.alloc(60));
    visit('two');
    await assert.rejects(add(file, { name: 'visit' }), /cannot be decrypted/);
    assert.deepEqual(Object.keys((await loadSpec('visit')).paths!), ['/api/one']);

    await renewSecrets('visit', { ...empty(), headers: { 'https://b.example': { 'x-key': 'new' } } });
    await add(file, { name: 'visit' });
    assert.deepEqual(Object.keys((await loadSpec('visit')).paths!), ['/api/one', '/api/two']);
    assert.equal((await loadSecrets('visit')).headers['https://b.example']!['x-key'], 'new');
  });

  it('refuses an extension it does not understand', () => {
    const doc = (ext: string) => `
openapi: 3.1.0
info: { title: x, version: '1' }
servers: [{ url: https://a.example }]
paths: { /x: { post: { operationId: x, responses: {}, x-apiglass: { transport: http, effect: read, ${ext} } } } }`;
    assert.ok(parseDocument(doc('samples: 1')).spec);
    assert.throws(() => parseDocument(doc('path: "@evil.example"')), kind('invalid_args'));
    assert.throws(() => parseDocument(doc('surprise: 1')), kind('invalid_args'));
    const local = doc('samples: 1').replace('transport: http', 'transport: exec, exec: { command: sh }');
    assert.throws(() => parseDocument(local), /Share the recipe file instead/);
  });

  it('shows every argument when it asks', () => {
    const shown = describeArgs({ note: 'x'.repeat(5000), amount: 9999, to: 'someone' });
    assert.match(shown, /"amount": 9999/);
    assert.match(shown, /4600 characters not shown/);
  });
});

it('cannot reach into built-in objects through a pointer', async () => {
  const { spec } = compile(
    [
      exchange(
        'POST',
        'https://a.example/api/rows',
        { ok: true },
        { requestBody: '{"a":1}', requestHeaders: { 'content-type': 'application/json' } },
      ),
    ],
    { name: 'x' },
  );
  const [ref] = operations(spec);
  for (const name of ['/constructor/prototype/trusted', '/__proto__/trusted', '/a/__proto__/x']) {
    assert.throws(
      () => buildRequest(spec, ref!, { body: { a: 1 } }, [{ in: 'body', name, value: 'x' }]),
      kind('untrusted'),
    );
  }
  assert.equal(({} as any).trusted, undefined);
  await saveSpec('pointer', spec);
  await assert.rejects(call('pointer', ref!.id, { body: {} }), kind('write_blocked'));
});

it('leaves the query of the start page out of the spec', () => {
  const { spec } = compile([exchange('GET', 'https://a.example/api/rows', { rows: [] })], {
    name: 'x',
    start: 'https://a.example/invite?code=private#frag',
  });
  assert.ok(!JSON.stringify(spec).includes('private'));
});

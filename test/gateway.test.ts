import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { type Shop, startShop } from '../examples/shop/server.ts';
import { createGateway } from '../src/mcp.ts';
import { serve } from '../src/serve.ts';
import { loadPolicy, savePolicy } from '../src/store.ts';
import { addShop, isolate } from './helpers.ts';

isolate();

const textOf = (result: any): string => result.content[0].text;
type Answer = { action: 'accept' | 'decline'; content?: Record<string, boolean> };

describe('the MCP gateway', () => {
  let shop: Shop;
  let proxy: Awaited<ReturnType<typeof serve>>;
  before(async () => {
    shop = await startShop();
    await addShop(shop);
    proxy = await serve({ port: 0 });
  });
  after(() => {
    shop.server.close();
    proxy.server.close();
    proxy.server.closeAllConnections();
  });
  beforeEach(() => savePolicy('shop', { allow: [] }));

  /** A client on the current protocol over HTTP, and one on the older protocol in memory. */
  const connect = {
    current: async (answer?: Answer) => {
      const { client, asked } = makeClient(answer, { versionNegotiation: { mode: 'auto' } });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${proxy.url}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${proxy.token}` } },
        }),
      );
      return { client, asked };
    },
    older: async (answer?: Answer) => {
      const { client, asked } = makeClient(answer, {});
      const [a, b] = InMemoryTransport.createLinkedPair();
      await (await createGateway()).connect(b as any);
      await client.connect(a);
      return { client, asked };
    },
  };
  function makeClient(answer: Answer | undefined, options: object) {
    const asked: string[] = [];
    const client = new Client(
      { name: 'test', version: '1' },
      { ...options, capabilities: answer ? { elicitation: { form: {} } } : {} },
    );
    if (answer) {
      client.setRequestHandler('elicitation/create', async (request: any) => {
        asked.push(request.params.message);
        return answer;
      });
    }
    return { client, asked };
  }

  for (const [era, open] of Object.entries(connect)) {
    describe(`with a client on the ${era} protocol`, () => {
      it('offers two tools, and finds operations by meaning', async () => {
        const { client } = await open();
        const { tools } = await client.listTools();
        assert.deepEqual(
          tools.map((t) => t.name),
          ['search', 'execute'],
        );
        const found = textOf(
          await client.callTool({ name: 'search', arguments: { query: 'menu prices for a store' } }),
        );
        assert.match(found, /^\/\/ shop\n/);
        assert.match(found, /getStoresMenu\(args: \{/);
        assert.match(found, /storeId: seen in getStores\(\)/);
        await client.close();
      });

      it('runs a script and returns only its result', async () => {
        const { client } = await open();
        const result = await client.callTool({
          name: 'execute',
          arguments: {
            code: `
            const { stores } = await shop.getStores();
            const menus = await Promise.all(stores.map((s) => shop.getStoresMenu({ storeId: s.id })));
            return menus.map((m, i) => ({ store: stores[i].name, open: m.items.filter((x) => x.available).length }));`,
          },
        });
        assert.equal(result.isError, undefined, textOf(result));
        assert.deepEqual(JSON.parse(textOf(result)), [
          { store: 'Harbour Street', open: 5 },
          { store: 'Old Market', open: 5 },
          { store: 'Station Hall', open: 5 },
        ]);
        await client.close();
      });

      const order = `
        const { stores } = await shop.getStores();
        const made = await shop.createOrders({ body: { storeId: stores[1].id, items: ['D104'] } });
        return made.storeId;`;

      it('asks before a write, and sends it once', async () => {
        const { client, asked } = await open({ action: 'accept', content: {} });
        const before = shop.state.orders.length;
        const result = await client.callTool({ name: 'execute', arguments: { code: order } });
        assert.equal(textOf(result), '4102');
        assert.equal(shop.state.orders.length, before + 1);
        assert.equal(asked.length, 1);
        assert.match(asked[0]!, /shop\.createOrders[\s\S]*D104/);
        assert.deepEqual((await loadPolicy('shop')).allow, []);
        await client.close();
      });

      it('asks about each write in a script, without repeating finished ones', async () => {
        const { client, asked } = await open({ action: 'accept', content: {} });
        const before = shop.state.orders.length;
        const code = `for (const item of ['D101', 'D101', 'D102']) await shop.createOrders({ body: { storeId: 4101, items: [item] } }); return 'done'`;
        assert.equal(textOf(await client.callTool({ name: 'execute', arguments: { code } })), 'done');
        assert.equal(asked.length, 3);
        assert.equal(shop.state.orders.length, before + 3);
        await client.close();
      });

      it('remembers "always"', async () => {
        const { client } = await open({ action: 'accept', content: { always: true } });
        await client.callTool({ name: 'execute', arguments: { code: order } });
        assert.deepEqual((await loadPolicy('shop')).allow, ['createOrders']);
        await client.close();
      });

      it('sends nothing when the user says no, or cannot be asked', async () => {
        const before = shop.state.orders.length;
        for (const answer of [{ action: 'decline' } as const, undefined]) {
          const { client } = await open(answer);
          const result = await client.callTool({ name: 'execute', arguments: { code: order } });
          assert.equal(result.isError, true);
          assert.match(textOf(result), /write_blocked|needs approval/);
          await client.close();
        }
        assert.equal(shop.state.orders.length, before);
      });
    });
  }
});

describe('apiglass mcp', () => {
  it('speaks MCP on stdio, and prints nothing else there', async () => {
    const client = new Client({ name: 'test', version: '1' });
    const env = { ...process.env } as Record<string, string>;
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: ['src/cli.ts', 'mcp'], env }),
    );
    const result = await client.callTool({ name: 'execute', arguments: { code: 'return 6 * 7' } });
    assert.equal(textOf(result), '42');
    await client.close();
  });
});

describe('the proxy', () => {
  let shop: Shop;
  let proxy: Awaited<ReturnType<typeof serve>>;
  const get = (path: string, init: RequestInit = {}) =>
    fetch(proxy.url + path, {
      ...init,
      headers: { authorization: `Bearer ${proxy.token}`, ...(init.headers as object) },
    });
  before(async () => {
    shop = await startShop();
    await savePolicy('shop', { allow: [] });
    await addShop(shop);
    proxy = await serve({ port: 0 });
  });
  after(() => {
    shop.server.close();
    proxy.server.close();
    proxy.server.closeAllConnections();
  });

  it('needs the token', async () => {
    assert.equal((await fetch(`${proxy.url}/shop/api/v1/stores`)).status, 401);
    assert.equal(
      (await get('/shop/api/v1/stores', { headers: { authorization: 'Bearer wrong' } })).status,
      401,
    );
  });

  it('serves the recorded paths', async () => {
    const response = await get('/shop/api/v1/stores/4103/menu?lang=en');
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as any).storeId, 4103);
  });

  it('describes itself without giving anything away', async () => {
    const spec = (await (await get('/shop/openapi.json')).json()) as any;
    assert.equal(spec.servers[0].url, `${proxy.url}/shop`);
    assert.ok(!JSON.stringify(spec).includes('x-apiglass'));
  });

  it('refuses writes that were not allowed in advance', async () => {
    const init = {
      method: 'POST',
      body: '{"storeId":4101,"items":[]}',
      headers: { 'content-type': 'application/json' },
    };
    assert.equal((await get('/shop/api/v1/orders', init)).status, 403);
    await savePolicy('shop', { allow: ['createOrders'] });
    assert.equal((await get('/shop/api/v1/orders', init)).status, 201);
  });

  it('refuses other Host headers, which is how DNS rebinding looks', async () => {
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const url = new URL(proxy.url);
      request(
        {
          host: url.hostname,
          port: url.port,
          path: '/shop/api/v1/stores',
          headers: { host: 'evil.example', authorization: `Bearer ${proxy.token}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      )
        .on('error', reject)
        .end();
    });
    assert.equal(status, 403);
  });
});

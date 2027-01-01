/**
 * What an agent has to read: one MCP tool per endpoint, against search + execute.
 * Uses the demo shop, so anyone can repeat it: npm run bench
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'apiglass-bench-'));
process.env.APIGLASS_HOME = home;
process.env.APIGLASS_KEYSTORE = 'file';

const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { startShop } = await import('../examples/shop/server.ts');
const { addShop } = await import('../test/helpers.ts');
const { createGateway } = await import('../src/mcp.ts');
const { call } = await import('../src/runtime.ts');
const { loadSpec } = await import('../src/store.ts');

const { inputSchema, operations, outputSchema } = await import('../src/operation.ts');

const shop = await startShop();
await addShop(shop);
const size = (value: unknown) => JSON.stringify(value).length;

// One tool per endpoint, as a generator without Code Mode would emit it.
const classic = operations(await loadSpec('shop')).map((ref) => ({
  name: `shop_${ref.id}`,
  description: ref.operation.summary,
  inputSchema: inputSchema(ref),
  outputSchema: outputSchema(ref),
}));

const client = new Client({ name: 'bench', version: '1' });
const [a, b] = InMemoryTransport.createLinkedPair();
await (await createGateway()).connect(b);
await client.connect(a);
const { tools } = await client.listTools();

// The task: which available dishes cost less than 7 euros, in every store?
const stores = (await call('shop', 'getStores')).data as { stores: { id: number }[] };
const menus = await Promise.all(
  stores.stores.map(async ({ id }) => (await call('shop', 'getStoresMenu', { storeId: id })).data),
);
const found = await client.callTool({ name: 'search', arguments: { query: 'store menu' } });
const code = `const { stores } = await shop.getStores();
return Promise.all(stores.map(async (s) => {
  const { items } = await shop.getStoresMenu({ storeId: s.id });
  return { store: s.name, dishes: items.filter((i) => i.available && i.price < 700).map((i) => i.name) };
}));`;
const answer = await client.callTool({ name: 'execute', arguments: { code } });
if (answer.isError) throw new Error(JSON.stringify(answer));

const report = {
  operations: classic.length,
  toolDefinitions: { onePerEndpoint: size(classic), codeMode: size(tools) },
  definitionsPer100Operations: {
    onePerEndpoint: Math.round((size(classic) / classic.length) * 100),
    codeMode: size(tools),
  },
  task: {
    onePerEndpoint: { calls: 1 + menus.length, characters: size(stores) + size(menus) },
    codeMode: { calls: 2, characters: size(found.content) + code.length + size(answer.content) },
  },
};
console.log(JSON.stringify(report, null, 2));
shop.server.close();
rmSync(home, { recursive: true, force: true });
process.exit(0);

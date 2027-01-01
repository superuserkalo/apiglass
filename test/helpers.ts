import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import type { Shop } from '../examples/shop/server.ts';
import { add } from '../src/add.ts';
import { compile } from '../src/compile.ts';
import { saveSpec, saveState } from '../src/store.ts';
import type { Exchange } from '../src/types.ts';
import { saveSecrets } from '../src/vault.ts';

/** Every test file gets its own home folder and never touches the real keychain. */
export function isolate(): string {
  const home = mkdtempSync(join(tmpdir(), 'apiglass-test-'));
  process.env.APIGLASS_HOME = home;
  process.env.APIGLASS_KEYSTORE = 'file';
  after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

export const exchange = (
  method: string,
  url: string,
  response: unknown,
  extra: Partial<Exchange> = {},
): Exchange => ({
  method,
  url,
  requestHeaders: {},
  status: 200,
  responseHeaders: { 'content-type': 'application/json' },
  responseBody: JSON.stringify(response),
  resourceType: 'fetch',
  page: new URL('/', url).href,
  ...extra,
});

/** Do what the shop's page does, and record it the way a browser would. */
export async function browseShop(shop: Shop, { order = true } = {}): Promise<Exchange[]> {
  const login = await fetch(`${shop.url}/login`, { method: 'POST', redirect: 'manual' });
  const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  const recorded: Exchange[] = [];
  const visit = async (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    requestBody?: string,
  ) => {
    const requestHeaders = { cookie, 'user-agent': 'Test/1.0', ...headers };
    const response = await fetch(shop.url + path, { method, headers: requestHeaders, body: requestBody });
    const responseBody = await response.text();
    recorded.push({
      method,
      url: shop.url + path,
      requestHeaders,
      ...(requestBody && { requestBody }),
      status: response.status,
      responseHeaders: Object.fromEntries(response.headers),
      responseBody,
      resourceType: 'fetch',
      page: `${shop.url}/`,
    });
    return JSON.parse(responseBody);
  };
  const json = { 'content-type': 'application/json' };
  const { csrfToken } = await visit('GET', '/api/session');
  const { stores } = await visit('GET', '/api/v1/stores');
  const base = shop.state.redeployed ? '/api/v2/locations' : '/api/v1/stores';
  await visit('GET', `${base}/${stores[0].id}/menu?lang=en`);
  await visit('GET', '/api/v1/orders?limit=5');
  await visit(
    'POST',
    '/graphql',
    json,
    JSON.stringify({
      operationName: 'StoreHours',
      query: 'query StoreHours($id: Int!) { store(id: $id) { id hours { day open close } } }',
      variables: { id: stores[0].id },
    }),
  );
  if (order) {
    await visit(
      'POST',
      '/api/v1/orders',
      { ...json, 'x-csrf-token': csrfToken },
      JSON.stringify({ storeId: stores[0].id, items: ['D101'] }),
    );
  }
  return recorded;
}

export async function addShop(shop: Shop, name = 'shop') {
  const result = compile(await browseShop(shop), { name, start: `${shop.url}/` });
  await saveSpec(name, result.spec);
  await saveSecrets(name, result.secrets);
  await saveState(name, { probes: result.probes, drift: {} });
  return result;
}

export { add };

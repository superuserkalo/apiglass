/**
 * A small shop with no public API, for trying apiglass without touching anybody else's site.
 *
 *   node examples/shop/server.ts
 *
 * It behaves like real sites do: a login cookie, a CSRF token that changes, far more data than the page
 * shows, GraphQL next to REST, and a redeploy that moves an endpoint (POST /_demo/redeploy).
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface Shop {
  server: Server;
  url: string;
  state: ShopState;
}

export interface ShopState {
  /** After a redeploy the menu lives somewhere else and two fields have new names. */
  redeployed: boolean;
  /** Refuse requests that do not come from a browser page. */
  browsersOnly: boolean;
  sessions: Map<string, { csrf: string }>;
  orders: { id: number; storeId: number; items: string[]; total: number; placedAt: string }[];
  log: { method: string; path: string; headers: IncomingMessage['headers'] }[];
}

const STORES = [
  { id: 4101, name: 'Harbour Street', city: 'Lisbon' },
  { id: 4102, name: 'Old Market', city: 'Porto' },
  { id: 4103, name: 'Station Hall', city: 'Braga' },
];
const DISHES = [
  'Tomato soup',
  'Grilled sardines',
  'Green salad',
  'Rice pudding',
  'Flatbread',
  'Lentil stew',
  'Roast pepper',
  'Almond cake',
];

/** What private endpoints really return: three useful fields and a lot of furniture. */
const furniture = (seed: number) => ({
  tracking: {
    impression: `imp-${seed}`,
    slot: seed % 7,
    experiment: { bucket: 'control', variant: null, flags: ['a', 'b', 'c'] },
  },
  assets: {
    small: `/img/${seed}-s.jpg`,
    large: `/img/${seed}-l.jpg`,
    alt: 'Photograph of the dish on a plain background',
  },
  layout: { columns: 2, badge: null, theme: 'warm', breakpoints: { sm: 320, md: 768, lg: 1200 } },
});

const menu = (storeId: number, next: boolean) => {
  const items = DISHES.map((name, i) => {
    const price = 350 + ((storeId * 7 + i * 131) % 900);
    return next
      ? { sku: `D${100 + i}`, title: name, priceCents: price, available: i % 3 !== 0, ...furniture(i) }
      : { sku: `D${100 + i}`, name, price, available: i % 3 !== 0, ...furniture(i) };
  });
  return { storeId, currency: 'EUR', items, page: { total: items.length, next: null } };
};

const page = (
  state: ShopState,
) => `<!doctype html><html lang="en"><title>Demo shop</title><h1>Demo shop</h1><ul id="menu"></ul><button id="order">Order the first dish</button><p id="done" role="status"></p>
<script>
const json = (url, init) => fetch(url, init).then((r) => r.json());
(async () => {
  const session = await json('/api/session');
  const { stores } = await json('/api/v1/stores');
  const store = stores[0].id;
  const menu = await json(${state.redeployed ? "'/api/v2/locations/' + store + '/menu?lang=en'" : "'/api/v1/stores/' + store + '/menu?lang=en'"});
  for (const item of menu.items) document.querySelector('#menu').append(Object.assign(document.createElement('li'), { textContent: item.name || item.title }));
  await json('/api/v1/orders?limit=5');
  await json('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    operationName: 'StoreHours', query: 'query StoreHours($id: Int!) { store(id: $id) { id hours { day open close } } }', variables: { id: store } }) });
  window.order = (items) => json('/api/v1/orders', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrfToken }, body: JSON.stringify({ storeId: store, items }) });
  document.querySelector('#order').onclick = async () => {
    const made = await window.order([menu.items[0].name || menu.items[0].title]);
    document.querySelector('#done').textContent = 'Order ' + made.id + ' placed';
  };
  document.title = 'ready';
})();
</script></html>`;

const LOGIN = `<!doctype html><html lang="en"><title>Sign in</title><form method="post" action="/login">
<label>Name <input name="user"></label> <label>Password <input name="password" type="password"></label> <button>Sign in</button></form></html>`;

const CHALLENGE =
  '<!doctype html><html lang="en"><title>Just a moment...</title><p>Verify you are human. captcha</p></html>';

export async function startShop(port = 0): Promise<Shop> {
  const state: ShopState = {
    redeployed: false,
    browsersOnly: false,
    sessions: new Map(),
    orders: [],
    log: [],
  };
  state.orders.push({
    id: 90001,
    storeId: 4101,
    items: ['D100'],
    total: 480,
    placedAt: '2026-11-02T12:30:00Z',
  });

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    state.log.push({ method: req.method ?? '', path: url.pathname, headers: req.headers });

    const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      const html = typeof data === 'string';
      res.writeHead(status, {
        'content-type': html ? 'text/html; charset=utf-8' : 'application/json',
        ...headers,
      });
      res.end(html ? data : JSON.stringify(data));
    };

    if (url.pathname === '/_demo/redeploy') {
      state.redeployed = true;
      return send(200, { redeployed: true });
    }
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const session = sid ? state.sessions.get(sid) : undefined;

    if (url.pathname === '/login' && req.method === 'POST') {
      const id = randomBytes(18).toString('hex');
      state.sessions.set(id, { csrf: randomBytes(18).toString('hex') });
      return send(302, '', {
        location: '/',
        'set-cookie': `sid=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
      });
    }
    if (url.pathname === '/login') return send(200, LOGIN);
    if (url.pathname === '/') return session ? send(200, page(state)) : send(302, '', { location: '/login' });
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/graphql')
      return send(404, { error: 'not found' });

    if (state.browsersOnly && !req.headers['sec-fetch-site']) return send(403, CHALLENGE);
    if (!session) return send(401, { error: 'sign in first' });

    if (url.pathname === '/api/session') {
      // A new token every time, so a recorded one is useless.
      session.csrf = randomBytes(18).toString('hex');
      return send(200, { user: { name: 'Demo' }, csrfToken: session.csrf });
    }
    if (url.pathname === '/api/v1/stores')
      return send(200, { stores: STORES.map((s) => ({ ...s, ...furniture(s.id) })) });
    const wanted = state.redeployed
      ? /^\/api\/v2\/locations\/(\d+)\/menu$/
      : /^\/api\/v1\/stores\/(\d+)\/menu$/;
    const storeId = Number(wanted.exec(url.pathname)?.[1]);
    if (storeId) {
      return STORES.some((s) => s.id === storeId)
        ? send(200, menu(storeId, state.redeployed))
        : send(404, { error: 'no such store' });
    }
    if (url.pathname === '/api/v1/orders' && req.method === 'GET') {
      return send(200, { orders: state.orders.slice(0, Number(url.searchParams.get('limit') ?? 20)) });
    }
    if (url.pathname === '/api/v1/orders' && req.method === 'POST') {
      if (req.headers['x-csrf-token'] !== session.csrf) return send(403, { error: 'bad csrf token' });
      const { storeId: store, items } = JSON.parse(body) as { storeId: number; items: string[] };
      const order = {
        id: 90000 + state.orders.length + 1,
        storeId: store,
        items,
        total: items.length * 480,
        placedAt: new Date().toISOString(),
      };
      state.orders.push(order);
      return send(201, order);
    }
    if (url.pathname === '/graphql') {
      const { variables } = JSON.parse(body) as { variables: { id: number } };
      return send(200, {
        data: { store: { id: variables.id, hours: [{ day: 'Monday', open: '09:00', close: '18:00' }] } },
      });
    }
    return send(404, { error: 'not found' });
  };
  // Agents try things. A request the shop does not understand gets an answer, and the shop stays open.
  const server = createServer((req, res) => {
    answer(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad request' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    state,
    url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`,
  };
}

if (import.meta.main) {
  const { url } = await startShop(Number(process.env.PORT ?? 4848));
  console.log(`Demo shop on ${url}. Any name and password will do.`);
}

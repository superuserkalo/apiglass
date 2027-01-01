/** Requests recorded from the demo shop in examples/shop, shortened. The credentials are made up. */
import type { Exchange } from '../../src/types.ts';

const ORIGIN = 'https://shop.example';
const COOKIE = 'sid=4f8a1c0e9b7d52630fae81c4d97b';
const CSRF = '9c41d07be2f85a6634d1e0b7a8f3';

const sample = (
  method: string,
  path: string,
  response: unknown,
  extra: Partial<Exchange> = {},
): Exchange => ({
  method,
  url: ORIGIN + path,
  status: method === 'POST' ? 201 : 200,
  responseHeaders: { 'content-type': 'application/json' },
  responseBody: JSON.stringify(response, null, 2),
  resourceType: 'fetch',
  page: `${ORIGIN}/`,
  ...extra,
  requestHeaders: { cookie: COOKIE, ...extra.requestHeaders },
});

export const START = `${ORIGIN}/`;

export const SAMPLES: Exchange[] = [
  sample('GET', '/api/session', { user: 'Demo', csrfToken: CSRF }),
  sample('GET', '/api/v1/stores', {
    stores: [
      { id: 4101, name: 'Harbour Street', city: 'Lisbon' },
      { id: 4102, name: 'Old Market', city: 'Porto' },
    ],
  }),
  sample('GET', '/api/v1/stores/4101/menu', {
    currency: 'EUR',
    items: [{ name: 'Tomato soup', price: 480, available: true }],
  }),
  sample('GET', '/api/v1/stores/4102/menu', {
    currency: 'EUR',
    items: [{ name: 'Flatbread', price: 350, available: false, note: 'Back on Friday' }],
  }),
  sample(
    'POST',
    '/api/v1/orders',
    { id: 90002, total: 480 },
    {
      requestHeaders: { 'content-type': 'application/json', 'x-csrf-token': CSRF },
      requestBody: JSON.stringify({ storeId: 4101, items: ['Tomato soup'] }),
    },
  ),
];

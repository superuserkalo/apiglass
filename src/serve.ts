/**
 * The same runtime over HTTP, for other languages and remote agents.
 *
 *   /<api>/...            the recorded paths, with credentials attached on the way out
 *   /<api>/openapi.json   a spec that points at this proxy, for any OpenAPI generator
 *   /mcp                  the Code Mode gateway
 *
 * Every request needs the token. Writes need `apiglass allow` first, because nobody is there to ask.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createGateway } from './mcp.ts';
import { type OperationRef, operations } from './operation.ts';
import { call } from './runtime.ts';
import { listApis, loadSpec } from './store.ts';
import { ApiglassError, type Args, type ErrorKind, type Spec } from './types.ts';

const STATUS: Partial<Record<ErrorKind, number>> = {
  invalid_args: 400,
  unknown_operation: 404,
  write_blocked: 403,
  untrusted: 403,
  auth_expired: 401,
  human_needed: 401,
  rate_limited: 429,
  timeout: 504,
};
const MAX_BODY = 10 * 1024 * 1024;

export interface ServeOptions {
  port?: number;
  host?: string;
  token?: string;
}

export async function serve(
  options: ServeOptions = {},
): Promise<{ server: Server; url: string; token: string }> {
  const host = options.host ?? '127.0.0.1';
  const token = options.token ?? randomBytes(24).toString('base64url');
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const mcp = createMcpHandler(() => createGateway());

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      const known = error instanceof ApiglassError ? error : new ApiglassError('upstream', 'Internal error.');
      if (!(error instanceof ApiglassError)) console.error(error);
      reply(res, STATUS[known.kind] ?? 502, known.toJSON());
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // A web page must not be able to reach this through DNS rebinding.
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (loopback && !['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
      return reply(res, 403, { error: 'forbidden', message: 'Unexpected Host header.' });
    }
    if (!authorised(req, token)) {
      res.setHeader('www-authenticate', 'Bearer');
      return reply(res, 401, {
        error: 'unauthorized',
        message: 'Send the token that apiglass serve printed, as a Bearer token.',
      });
    }
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const body = await readBody(req);

    if (url.pathname === '/mcp') {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (value !== undefined) headers.set(name, String(value));
      const hasBody = body.length > 0 && !['GET', 'HEAD'].includes(req.method ?? 'GET');
      const response = await mcp.fetch(
        new Request(url, { method: req.method, headers, ...(hasBody && { body: new Uint8Array(body) }) }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      for await (const chunk of response.body ?? []) res.write(chunk);
      return void res.end();
    }

    const [, api = '', ...rest] = url.pathname.split('/');
    if (!api) return reply(res, 200, { apis: await listApis() });
    const spec = await loadSpec(decodeURIComponent(api));
    const path = `/${rest.join('/')}`;
    if (path === '/openapi.json') return reply(res, 200, publicSpec(spec, `${url.origin}/${api}`));

    const match = route(spec, req.method ?? 'GET', path);
    if (!match)
      return reply(res, 404, {
        error: 'unknown_operation',
        message: `${req.method} ${path} is not in the spec for ${api}.`,
      });
    const args: Args = { ...match.params };
    for (const name of new Set(url.searchParams.keys())) {
      const all = url.searchParams.getAll(name);
      args[name] = all.length > 1 ? all : all[0];
    }
    if (body.length) {
      const type = req.headers['content-type'] ?? '';
      try {
        args.body = /x-www-form-urlencoded/.test(type)
          ? Object.fromEntries(new URLSearchParams(body.toString('utf8')))
          : JSON.parse(body.toString('utf8'));
      } catch {
        throw new ApiglassError('invalid_args', 'The request body is not valid JSON.');
      }
    }
    const result = await call(api, match.ref.id, args);
    if (result.drift) res.setHeader('x-apiglass-drift', String(result.drift.length));
    res.setHeader('x-apiglass-via', result.via);
    reply(res, result.status ?? 200, result.data);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 4747, host, resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return { server, token, url: `http://${host.includes(':') ? `[${host}]` : host}:${port}` };
}

function reply(res: ServerResponse, status: number, data: unknown) {
  if (res.headersSent) return void res.end();
  const empty = status === 204 || status === 304;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(empty ? undefined : JSON.stringify(data));
}

function authorised(req: IncomingMessage, token: string): boolean {
  const sent = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
  const wanted = Buffer.from(token);
  return sent.length === wanted.length && timingSafeEqual(sent, wanted);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ApiglassError('invalid_args', 'The request body is larger than 10 MB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Fixed segments win over parameters, so /orders/latest is not read as /orders/{orderId}. */
export function route(
  spec: Spec,
  method: string,
  path: string,
): { ref: OperationRef; params: Args } | undefined {
  const parts = path.split('/');
  const matches = operations(spec).flatMap((ref) => {
    const template = ref.path.split('/');
    if (ref.method !== method.toLowerCase() || template.length !== parts.length) return [];
    const params: Args = {};
    for (const [i, segment] of template.entries()) {
      const name = /^\{(.+)\}$/.exec(segment)?.[1];
      if (name) {
        try {
          params[name] = decodeURIComponent(parts[i]!);
        } catch {
          return [];
        }
      } else if (segment !== parts[i]) return [];
    }
    return [{ ref, params }];
  });
  return matches.sort((a, b) => Object.keys(a.params).length - Object.keys(b.params).length)[0];
}

/** The spec without anything about how calls are really made. */
export function publicSpec(spec: Spec, url: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { path, method, operation } of operations(spec)) {
    const { 'x-apiglass': _, servers: __, security: ___, ...rest } = operation;
    paths[path] = { ...paths[path], [method]: rest };
  }
  return {
    openapi: spec.openapi,
    info: spec.info,
    servers: [{ url }],
    security: [{ apiglass: [] }],
    paths,
    components: { ...spec.components, securitySchemes: { apiglass: { type: 'http', scheme: 'bearer' } } },
  };
}

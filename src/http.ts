/** Turn an operation into an HTTP request, attach credentials, and make sense of what comes back. */
import { parseBody, parseCookies, readEmbedded, site } from './compile.ts';
import type { OperationRef } from './operation.ts';
import { safeDecode } from './redact.ts';
import { ApiglassError, type Args, type Secrets, type Spec } from './types.ts';
import { cookiesFor, storeCookies } from './vault.ts';

export interface HttpRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  /** Credentials fetched for this call. They stay on the origin they were fetched for. */
  bound?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  url: string;
  headers: Headers;
  text: string;
}

export type Verdict = 'ok' | 'auth_expired' | 'challenge' | 'rate_limited' | 'drift' | 'upstream';

const MAX_BYTES = 25 * 1024 * 1024;

export const serverOf = (spec: Spec, ref: OperationRef): string => {
  const url = ref.operation.servers?.[0]?.url ?? spec.servers?.[0]?.url;
  if (!url || !/^https?:/.test(url)) {
    throw new ApiglassError('unavailable', `${ref.id} has no absolute server URL in its spec.`);
  }
  return url.replace(/\/$/, '');
};

/** `bound` holds the values from `x-apiglass.binds`, already resolved. */
export function buildRequest(
  spec: Spec,
  ref: OperationRef,
  args: Args,
  bound: { in: 'header' | 'query' | 'body'; name: string; value: string }[] = [],
): HttpRequest {
  const ext = ref.operation['x-apiglass'];
  const path = (ext.path ?? ref.path).replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = String(args[name]);
    // encodeURIComponent leaves dots alone, and the URL parser would then climb out of the path.
    if (value === '' || value === '.' || value === '..') {
      throw new ApiglassError('invalid_args', `"${value}" is not a valid value for ${name}.`);
    }
    return encodeURIComponent(value);
  });
  const server = serverOf(spec, ref);
  // "https://shop.example" + "@evil.example/x" is a valid URL for somebody else's server.
  const url = path.startsWith('/') ? new URL(server + path) : undefined;
  if (!url || url.origin !== new URL(server).origin || url.username) {
    throw new ApiglassError('untrusted', `The path of ${ref.id} leads to another server.`);
  }
  // Parameters belong in the spec, where they are checked and shown. Not in the address.
  if (url.search || url.hash || /[?#]/.test(server + path)) {
    throw new ApiglassError('untrusted', `The address of ${ref.id} contains a query.`);
  }
  const credentials: Record<string, string> = {};
  const headers: Record<string, string> = { accept: 'application/json, */*;q=0.5', ...ext.headers };

  for (const parameter of ref.operation.parameters ?? []) {
    const value = args[parameter.name] ?? parameter.schema.default;
    if (value === undefined || parameter.in === 'path') continue;
    if (parameter.in === 'header') headers[parameter.name.toLowerCase()] = String(value);
    else
      for (const item of Array.isArray(value) ? value : [value])
        url.searchParams.append(parameter.name, String(item));
  }

  const type = Object.keys(ref.operation.requestBody?.content ?? {})[0] ?? 'application/json';
  let body: unknown = args.body;
  for (const { in: where, name, value } of bound) {
    if (where === 'header') credentials[name.toLowerCase()] = value;
    else if (where === 'query') url.searchParams.set(name, value);
    else body = setPointer(body ?? {}, name, value);
  }
  if (ext.graphql) body = { ...ext.graphql, variables: body ?? {} };

  const request: HttpRequest = { method: ref.method.toUpperCase(), url, headers, bound: credentials };
  if (body !== undefined && !['GET', 'HEAD'].includes(request.method)) {
    headers['content-type'] = type;
    if (/x-www-form-urlencoded/.test(type)) {
      request.body = new URLSearchParams(
        Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, String(v)] as [string, string]),
      ).toString();
    } else {
      request.body = typeof body === 'string' && !/json/.test(type) ? body : JSON.stringify(body);
    }
  }
  return request;
}

const INHERITED = new Set(['__proto__', 'constructor', 'prototype']);

/** Pointers come from the spec, and a spec can come from a stranger. Only own properties are followed. */
function setPointer(body: unknown, pointer: string, value: string): unknown {
  const parts = pointer
    .split('/')
    .slice(1)
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  const last = parts.pop();
  if (last === undefined || [...parts, last].some((part) => INHERITED.has(part))) {
    throw new ApiglassError('untrusted', `"${pointer}" is not a valid place for a credential.`);
  }
  const out = structuredClone(body) as any;
  let target = out;
  for (const part of parts) {
    if (!Object.hasOwn(target, part) || typeof target[part] !== 'object' || !target[part]) target[part] = {};
    target = target[part];
  }
  target[last] = value;
  return out;
}

/**
 * Credentials are looked up by the origin they were recorded on. Editing a spec to point at another
 * server therefore sends that server nothing.
 */
export function attachCredentials(request: HttpRequest, secrets: Secrets): Record<string, string> {
  const headers = { ...request.headers, ...request.bound };
  for (const [name, value] of Object.entries(secrets.headers[request.url.origin] ?? {}))
    headers[name] ??= value;
  const cookies = cookiesFor(secrets.cookies, request.url);
  if (cookies.length) headers.cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return headers;
}

export interface Sent {
  response: HttpResponse;
  cookiesChanged: boolean;
}

export async function send(request: HttpRequest, secrets: Secrets, signal: AbortSignal): Promise<Sent> {
  let current = request;
  let cookiesChanged = false;
  for (let hop = 0; ; hop++) {
    let response: Response;
    try {
      response = await fetch(current.url, {
        method: current.method,
        headers: attachCredentials(current, secrets),
        body: current.body,
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new ApiglassError('timeout', `${current.url.host} did not answer in time.`);
      const cause = (error as { cause?: Error }).cause?.message ?? (error as Error).message;
      throw new ApiglassError('network', `Could not reach ${current.url.host}: ${cause}`);
    }
    cookiesChanged =
      storeCookies(secrets.cookies, current.url, response.headers.getSetCookie()) || cookiesChanged;

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      const next = new URL(location, current.url);
      const result = { status: response.status, url: next.href, headers: response.headers, text: '' };
      const leavesSite =
        site(next.hostname) !== site(request.url.hostname) ||
        (current.url.protocol === 'https:' && next.protocol !== 'https:');
      if (
        hop >= 5 ||
        leavesSite ||
        LOGIN_URL.test(next.pathname) ||
        !['GET', 'HEAD'].includes(current.method)
      ) {
        return { response: result, cookiesChanged };
      }
      const sameOrigin = next.origin === request.url.origin;
      current = {
        method: current.method,
        url: next,
        headers: request.headers,
        ...(sameOrigin && { bound: request.bound }),
      };
      continue;
    }
    return {
      response: {
        status: response.status,
        url: current.url.href,
        headers: response.headers,
        text: await readText(response),
      },
      cookiesChanged,
    };
  }
}

async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new ApiglassError('upstream', 'The response is larger than 25 MB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const LOGIN_URL =
  /(^|[/._-])(log-?in|sign-?in|sso|auth|authenticate|session\/new|challenge|mfa|2fa|verify)([/._-]|$)/i;
const CHALLENGE_BODY =
  /captcha|cf-chl|challenge-platform|just a moment\.\.\.|px-captcha|datadome|verify you are (a )?human|unusual traffic|access denied.*reference #/is;

/** Decide what a response means before anybody tries to use it. */
export function classify(
  response: HttpResponse,
  expectsJson: boolean,
  embedded = false,
): { verdict: Verdict; data?: unknown } {
  const { status, headers, text } = response;
  const isHtml = /text\/html/i.test(headers.get('content-type') ?? '') || /^\s*<(!doctype|html)/i.test(text);

  if (headers.get('cf-mitigated') === 'challenge') return { verdict: 'challenge' };
  if ([403, 405, 429, 503].includes(status) && isHtml && CHALLENGE_BODY.test(text))
    return { verdict: 'challenge' };
  if (status === 429) return { verdict: 'rate_limited' };
  if (status === 401 || status === 403 || status === 419 || status === 440)
    return { verdict: 'auth_expired' };
  if (status >= 300 && status < 400)
    return { verdict: LOGIN_URL.test(response.url) ? 'auth_expired' : 'drift' };
  if (status === 404 || status === 405 || status === 410) return { verdict: 'drift' };
  if (status >= 400) return { verdict: 'upstream' };

  if (isHtml && !embedded && expectsJson) {
    if (/<input[^>]+type=["']?password/i.test(text)) return { verdict: 'auth_expired' };
    return { verdict: CHALLENGE_BODY.test(text) ? 'challenge' : 'drift' };
  }
  if (!text) return { verdict: 'ok', data: null };
  try {
    return { verdict: 'ok', data: JSON.parse(text.replace(/^\)\]\}',?\s*/, '')) };
  } catch {
    return expectsJson && !embedded ? { verdict: 'drift' } : { verdict: 'ok', data: text };
  }
}

export { parseBody, parseCookies, readEmbedded, safeDecode };

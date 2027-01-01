/**
 * Traffic in, OpenAPI out. No model involved: the same recording always gives the same spec.
 *
 *   filter -> group by path shape -> infer schemas -> move credentials to the vault
 *          -> trace where tokens and ids came from -> emit
 */
import { isSecretName, isSecretValue, safeDecode } from './redact.ts';
import { infer, merge, similarity } from './schema.ts';
import type {
  Args,
  Bind,
  Exchange,
  Method,
  Operation,
  OperationExtension,
  Parameter,
  Schema,
  Secrets,
  Spec,
  ValueSource,
} from './types.ts';

const ASSET_TYPES = new Set([
  'image',
  'font',
  'stylesheet',
  'script',
  'media',
  'manifest',
  'ping',
  'preflight',
]);
const ASSET_PATH = /\.(js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|mp4|webm|mp3|wasm)$/i;
const TRACKER_HOST =
  /(^|\.)(google-analytics|googletagmanager|doubleclick|googlesyndication|google|gstatic|facebook|segment|amplitude|mixpanel|hotjar|sentry|datadoghq|datadoghq-browser-agent|browser-intake-datadoghq|newrelic|nr-data|bugsnag|fullstory|clarity|optimizely|launchdarkly|intercom|cookielaw|onetrust|branch|appsflyer|criteo|tiktok|linkedin|bing|quantserve|scorecardresearch|heapanalytics|posthog|rudderstack|logrocket|cloudflareinsights|statsig|statsigapi|braze|klaviyo)\.(com|net|io|org|co|ms|link)$/i;
const TRACKER_PATH =
  /\/(collect|beacon|telemetry|analytics|pixel|rum|metrics|csp-report|track|events?\/batch)(\/|$)/i;

/** Headers the HTTP client sets itself, or that only mean something inside a browser. */
const DROP_HEADERS =
  /^(host|connection|content-length|accept-encoding|accept-language|cookie|pragma|cache-control|dnt|te|priority|upgrade-insecure-requests|if-.*|sec-.*|proxy-.*|traceparent|tracestate|sentry-trace|baggage|x-request-id|x-correlation-id|content-type|range)$/i;

const TWO_PART_TLD = /\.(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/i;
/** Hosts where every customer has a subdomain. Neighbours there are strangers. */
const SHARED_HOST =
  /\.(github\.io|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|onrender\.com|fly\.dev|azurewebsites\.net|cloudfront\.net|amazonaws\.com|myshopify\.com|blogspot\.com)$/i;

/** The registrable domain: what has to match before two hosts may share anything. */
export function site(host: string): string {
  if (SHARED_HOST.test(host)) return host;
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  return host
    .split('.')
    .slice(TWO_PART_TLD.test(host) ? -3 : -2)
    .join('.');
}

export interface CompileOptions {
  name: string;
  source?: Spec['x-apiglass']['source'];
  /** First page opened. Decides what counts as first party. */
  start?: string;
  /** Extra hosts to keep. */
  includeHosts?: string[];
  capturedAt?: string;
}

export interface CompileResult {
  spec: Spec;
  secrets: Secrets;
  /** operationId -> arguments seen in the recording. Stays on this machine; `check` replays them. */
  probes: Record<string, Args>;
  stats: {
    recorded: number;
    kept: number;
    operations: number;
    /** Third-party hosts that returned JSON but were left out, with call counts. */
    skippedHosts: Record<string, number>;
  };
}

/** With fewer samples than this, "always sent" does not mean "required". */
const ENOUGH = 3;

function optional(schema: Schema): Schema {
  const { required: _, ...rest } = schema;
  if (rest.items) rest.items = optional(rest.items);
  if (rest.properties) {
    rest.properties = Object.fromEntries(Object.entries(rest.properties).map(([k, v]) => [k, optional(v)]));
  }
  return rest;
}

interface Call {
  index: number;
  exchange: Exchange;
  url: URL;
  segments: string[];
  json?: unknown;
  body?: unknown;
  extract?: OperationExtension['extract'];
  graphql?: OperationExtension['graphql'];
}

const parseJson = (text: string | undefined): unknown => {
  if (!text) return undefined;
  // Some APIs prefix JSON with )]}' to stop it being loaded as a script.
  const clean = text.replace(/^\)\]\}',?\s*/, '').trim();
  if (!/^[[{"\d-]|^(true|false|null)$/.test(clean)) return undefined;
  try {
    return JSON.parse(clean);
  } catch {
    return undefined;
  }
};

/** Structured data that a server-rendered page carries in a script tag. */
export function readEmbedded(html: string, extract?: OperationExtension['extract']) {
  const scripts = html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi);
  const ld: unknown[] = [];
  for (const [, attrs = '', text = ''] of scripts) {
    const id = /\bid=["']?([\w-]+)/i.exec(attrs)?.[1];
    if (
      /application\/json/i.test(attrs) &&
      id &&
      (!extract || ('scriptId' in extract && extract.scriptId === id))
    ) {
      const data = parseJson(text);
      if (data && typeof data === 'object') return { extract: { scriptId: id }, data };
    }
    if (/application\/ld\+json/i.test(attrs) && (!extract || 'ldJson' in extract)) {
      const data = parseJson(text);
      if (data) ld.push(data);
    }
  }
  return ld.length ? { extract: { ldJson: true } as const, data: ld } : undefined;
}

export function parseBody(exchange: Pick<Exchange, 'requestBody' | 'requestHeaders'>): unknown {
  if (!exchange.requestBody) return undefined;
  const type = exchange.requestHeaders['content-type'] ?? '';
  if (/x-www-form-urlencoded/i.test(type))
    return Object.fromEntries(new URLSearchParams(exchange.requestBody));
  return parseJson(exchange.requestBody);
}

function select(exchanges: Exchange[], options: CompileOptions) {
  const pages = [options.start, ...exchanges.filter((e) => e.resourceType === 'document').map((e) => e.url)];
  const pageHost =
    pages.filter((p): p is string => !!p).map((p) => new URL(p).hostname)[0] ??
    exchanges.filter((e) => e.page).map((e) => new URL(e.page!).hostname)[0];
  const home = pageHost && site(pageHost);
  const extra = new Set(options.includeHosts ?? []);
  const skippedHosts: Record<string, number> = {};
  const calls: Call[] = [];

  exchanges.forEach((exchange, index) => {
    if (!/^https?:/.test(exchange.url) || exchange.method === 'OPTIONS' || exchange.method === 'CONNECT')
      return;
    if (exchange.status === 0 || exchange.status >= 400) return;
    const url = new URL(exchange.url);
    const type = exchange.responseHeaders['content-type'] ?? '';
    const isDocument = exchange.resourceType === 'document' || /text\/html/i.test(type);
    if (!isDocument && (ASSET_TYPES.has(exchange.resourceType ?? '') || ASSET_PATH.test(url.pathname)))
      return;
    if (TRACKER_HOST.test(url.hostname) && !extra.has(url.hostname)) return;
    if (TRACKER_PATH.test(url.pathname)) return;

    let json = isDocument ? undefined : parseJson(exchange.responseBody);
    let extract: Call['extract'];
    if (isDocument && exchange.responseBody) {
      const embedded = readEmbedded(exchange.responseBody);
      if (!embedded) return;
      ({ data: json, extract } = embedded);
    }
    const mutates = !['GET', 'HEAD'].includes(exchange.method);
    if (json === undefined && !(mutates && !isDocument)) return;

    if (home && site(url.hostname) !== home && !extra.has(url.hostname)) {
      skippedHosts[url.hostname] = (skippedHosts[url.hostname] ?? 0) + 1;
      return;
    }
    const base = { index, exchange, url, segments: url.pathname.split('/').filter(Boolean), json, extract };
    const body = parseBody(exchange);
    // GraphQL sends every operation to one path, sometimes several in one request.
    const batch = Array.isArray(body) ? body : [body];
    if (batch.length === 1 && isGraphql(batch[0])) {
      const { query, variables, extensions, operationName } = batch[0];
      const named = operationName ?? /\b(?:query|mutation)\s+(\w+)/.exec(query ?? '')?.[1] ?? 'anonymous';
      calls.push({
        ...base,
        body: variables ?? {},
        graphql: { operationName: named, ...(query && { query }), ...(extensions ? { extensions } : {}) },
      });
    } else {
      calls.push({ ...base, body });
    }
  });
  return { calls, skippedHosts };
}

function isGraphql(body: any): body is {
  query?: string;
  variables?: Record<string, unknown>;
  extensions?: unknown;
  operationName?: string;
} {
  if (!body || typeof body !== 'object') return false;
  if (typeof body.query === 'string' && /^\s*(query|mutation|subscription|fragment|\{)/.test(body.query))
    return true;
  return typeof body.operationName === 'string' && !!body.extensions?.persistedQuery;
}

/** A path segment that names a record rather than a resource. */
export function isIdSegment(segment: string): boolean {
  const text = safeDecode(segment);
  return (
    /^\d+$/.test(text) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}$/i.test(text) ||
    /^[0-9a-f]{12,}$/i.test(text) ||
    /^\d{4}-\d{2}(-\d{2})?$/.test(text) ||
    /^[A-Za-z]{1,6}[-_]?\d{3,}$/.test(text) ||
    (text.length >= 10 &&
      /\d/.test(text) &&
      /[A-Za-z]/.test(text) &&
      /^[\w-]+$/.test(text) &&
      !/^v\d/.test(text) &&
      (text.match(/\d/g)?.length ?? 0) >= 3)
  );
}

const singular = (word: string) =>
  word
    .replace(/ies$/, 'y')
    .replace(/(ss|us|is)$/, '$1_')
    .replace(/([^_])s$/, '$1')
    .replace(/_$/, '');

const camel = (text: string) => {
  const parts = safeDecode(text)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  return parts
    .map((p, i) => (i ? p[0]!.toUpperCase() + p.slice(1) : p[0]!.toLowerCase() + p.slice(1)))
    .join('');
};
const pascal = (text: string) => camel(text).replace(/^./, (c) => c.toUpperCase());

interface Group {
  calls: Call[];
  template: string[];
  params: { name: string; position: number }[];
}

function group(calls: Call[]): Group[] {
  const byShape = new Map<string, Call[]>();
  for (const call of calls) {
    const shape = call.segments.map((s) => (isIdSegment(s) ? '{}' : s)).join('/');
    const key = [call.exchange.method, call.url.origin, shape, call.graphql?.operationName ?? ''].join(' ');
    byShape.set(key, [...(byShape.get(key) ?? []), call]);
  }

  // Slugs: /menu/pizza, /menu/salad, /menu/soup are one operation if only that segment varies
  // and the responses have the same shape.
  const groups = [...byShape.values()];
  for (let i = 0; i < groups.length; i++) {
    const a = groups[i]!;
    if (a[0]!.graphql) continue;
    for (let position = a[0]!.segments.length - 1; position > 0; position--) {
      const peers = groups.filter((b) => b !== a && differsOnlyAt(a[0]!, b[0]!, position));
      if (peers.length < 2) continue;
      const shape = infer(a[0]!.json);
      if (Object.keys(shape.properties ?? {}).length < 2) continue;
      if (!peers.every((b) => similarity(shape, infer(b[0]!.json)) >= 0.8)) continue;
      a.push(...peers.flat());
      for (const peer of peers) groups.splice(groups.indexOf(peer), 1);
      i = groups.indexOf(a);
      break;
    }
  }

  return groups.map((members) => {
    members.sort((x, y) => x.index - y.index);
    const first = members[0]!;
    const params: Group['params'] = [];
    const used = new Set<string>();
    const template = first.segments.map((segment, position) => {
      const varies = members.some((m) => m.segments[position] !== segment);
      if (!varies && !isIdSegment(segment)) return segment;
      const previous = first.segments[position - 1];
      let name = previous && !isIdSegment(previous) ? `${camel(singular(previous))}Id` : 'id';
      if (!/^[a-z]/i.test(name)) name = 'id';
      for (let n = 2; used.has(name); n++) name = name.replace(/\d*$/, String(n));
      used.add(name);
      params.push({ name, position });
      return `{${name}}`;
    });
    return { calls: members, template, params };
  });
}

function differsOnlyAt(a: Call, b: Call, position: number): boolean {
  return (
    a.exchange.method === b.exchange.method &&
    a.url.origin === b.url.origin &&
    !b.graphql &&
    a.segments.length === b.segments.length &&
    a.segments.every((segment, i) =>
      i === position
        ? segment !== b.segments[i] && !isIdSegment(segment)
        : segment === b.segments[i] || (isIdSegment(segment) && isIdSegment(b.segments[i]!)),
    )
  );
}

const VERBS: Record<string, string> = {
  GET: 'get',
  HEAD: 'head',
  POST: 'create',
  PUT: 'replace',
  PATCH: 'update',
  DELETE: 'delete',
};
const NOISE = /^(api|apis|rest|internal|private|public|ajax|json|graphql|v\d+(\.\d+)*|_next|data)$/i;
const ACTION =
  /^(search|find|query|list|get|fetch|create|add|update|set|remove|delete|cancel|login|logout|submit|validate|check|calculate|export|import|send|confirm|refresh)/i;

function operationName({ calls, template, params }: Group): string {
  const first = calls[0]!;
  if (first.graphql) return camel(first.graphql.operationName);
  const nouns = template
    .filter((s) => !s.startsWith('{') && !NOISE.test(s))
    .map((s) => s.replace(ASSET_PATH, ''));
  const last = nouns.at(-1);
  const endsInParam = template.at(-1)?.startsWith('{');
  let name: string;
  if (last && ACTION.test(last) && !endsInParam) {
    name = camel(last) + nouns.slice(-3, -1).map(pascal).join('');
  } else {
    const shown = nouns
      .slice(-3)
      .map((noun, i, all) => pascal(endsInParam && i === all.length - 1 ? singular(noun) : noun));
    name = (VERBS[first.exchange.method] ?? 'call') + (shown.join('') || (first.extract ? 'Page' : 'Root'));
    if (endsInParam && shown.length) name += `By${pascal(params.at(-1)!.name)}`;
  }
  return name.replace(/[^A-Za-z0-9]/g, '').replace(/^\d/, 'op$&');
}

const scalar = (value: string): unknown =>
  /^(true|false)$/.test(value)
    ? value === 'true'
    : /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(value)
      ? Number(value)
      : value;

/** Leaves of a JSON value as [pointer, text], for tracing where a value came from. */
function* leaves(value: unknown, pointer = '', budget = { left: 5000 }): Generator<[string, string]> {
  if (budget.left-- <= 0 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) yield* leaves(item, `${pointer}/${i}`, budget);
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      yield* leaves(item, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, budget);
    }
  } else {
    yield [pointer, String(value)];
  }
}

export function readPointer(value: unknown, pointer: string): unknown {
  let current: any = value;
  for (const part of pointer.split('/').slice(1)) {
    current = current?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return current;
}

export function compile(exchanges: Exchange[], options: CompileOptions): CompileResult {
  const { calls, skippedHosts } = select(exchanges, options);
  const groups = group(calls);
  const secrets: Secrets = { cookies: [], headers: {}, values: {} };
  const probes: Record<string, Args> = {};
  const paths: Spec['paths'] = {};

  const names = new Map<Group, string>();
  const taken = new Set<string>();
  for (const g of groups) {
    const base = operationName(g);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
    taken.add(name);
    names.set(g, name);
  }

  // Where each value first appeared in a read response: value -> [time, operation, pointer].
  const origins = new Map<string, { index: number; operationId: string; pointer: string; group: Group }[]>();
  for (const g of groups) {
    if (!isReadGroup(g)) continue;
    for (const call of g.calls.slice(0, 10)) {
      for (const [pointer, text] of leaves(call.json)) {
        if (text.length < 3 || /^(true|false|null)$/.test(text)) continue;
        const list = origins.get(text) ?? [];
        if (list.length < 5) list.push({ index: call.index, operationId: names.get(g)!, pointer, group: g });
        origins.set(text, list);
      }
    }
  }
  const findOrigin = (value: string, before: number, self: Group) =>
    origins.get(value)?.find((o) => o.index < before && o.group !== self);

  const originCount = new Map<string, number>();
  for (const call of calls) originCount.set(call.url.origin, (originCount.get(call.url.origin) ?? 0) + 1);
  const mainOrigin = [...originCount].sort((a, b) => b[1] - a[1])[0]?.[0];

  for (const g of groups) {
    const operationId = names.get(g)!;
    const first = g.calls[0]!;
    const last = g.calls.at(-1)!;
    const method = first.exchange.method.toLowerCase() as Method;
    const binds: Bind[] = [];
    const sources: Record<string, ValueSource> = {};
    const probe: Args = {};
    const parameters: Parameter[] = [];

    const trace = (name: string, value: string) => {
      const origin = value.length >= 3 ? findOrigin(value, last.index, g) : undefined;
      if (origin)
        sources[name] = {
          operationId: origin.operationId,
          pointer: origin.pointer.replace(/\/\d+(?=\/|$)/g, '/*'),
        };
    };

    /** A credential is fetched fresh, read from a cookie, or kept in the vault. Never written to the spec. */
    const hide = (where: Bind['in'], name: string, value: string) => {
      const origin = findOrigin(value, last.index, g);
      const sameSite = origin && site(origin.group.calls[0]!.url.hostname) === site(last.url.hostname);
      const cookie = parseCookies(last.exchange.requestHeaders.cookie).find(
        ([, v]) => v.length >= 8 && (v === value || safeDecode(v) === value),
      );
      if (origin && sameSite) {
        binds.push({ in: where, name, from: { operationId: origin.operationId, pointer: origin.pointer } });
      } else if (cookie) {
        binds.push({
          in: where,
          name,
          from: { cookie: cookie[0], ...(cookie[1] !== value && { decode: true }) },
        });
      } else if (where === 'header') {
        secrets.headers[last.url.origin] = { ...secrets.headers[last.url.origin], [name]: value };
      } else {
        const key = `${operationId}.${name.replace(/^\//, '').replaceAll('/', '.')}`;
        secrets.values[last.url.origin] = { ...secrets.values[last.url.origin], [key]: value };
        binds.push({ in: where, name, from: { secret: key } });
      }
    };

    for (const { name, position } of g.params) {
      const values = g.calls.map((c) => scalar(safeDecode(c.segments[position]!)));
      parameters.push({ name, in: 'path', required: true, schema: values.map(infer).reduce(merge) });
      probe[name] = values.at(-1);
      trace(name, safeDecode(last.segments[position]!));
    }

    const queryNames = new Set(g.calls.flatMap((c) => [...c.url.searchParams.keys()]));
    for (const name of queryNames) {
      const seen = g.calls.filter((c) => c.url.searchParams.has(name));
      const raw = seen.at(-1)!.url.searchParams.getAll(name);
      if (isSecretName(name) || raw.some(isSecretValue)) {
        hide('query', name, raw[0]!);
        continue;
      }
      const values = seen.map((c) => {
        const all = c.url.searchParams.getAll(name).map(scalar);
        return all.length > 1 ? all : all[0];
      });
      const schema = values.map(infer).reduce(merge);
      const constant =
        g.calls.length > 1 && seen.length === g.calls.length && new Set(values.map(String)).size === 1;
      if (constant) schema.default = values[0];
      parameters.push({
        name,
        in: 'query',
        ...(seen.length === g.calls.length && g.calls.length >= ENOUGH && !constant && { required: true }),
        schema,
      });
      probe[name] = values.at(-1);
      trace(name, raw[0]!);
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(last.exchange.requestHeaders)) {
      const personal = isSecretValue(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
      if (isSecretName(name) || (!DROP_HEADERS.test(name) && personal)) {
        if (name !== 'cookie') hide('header', name, value);
      } else if (!DROP_HEADERS.test(name)) {
        headers[name] = name === 'referer' ? `${new URL(value).origin}/` : value;
      }
    }

    let requestBody: Operation['requestBody'];
    const bodies = g.calls.map((c) => c.body).filter((b) => b !== undefined);
    if (bodies.length) {
      const visible = bodies.map((body, i) =>
        withoutSecrets(body, (pointer, value) => {
          if (i === bodies.length - 1) hide('body', pointer, value);
        }),
      );
      const inferred = visible.map(infer).reduce(merge);
      const schema = bodies.length >= ENOUGH ? inferred : optional(inferred);
      const type = first.exchange.requestHeaders['content-type']?.split(';')[0] || 'application/json';
      requestBody = {
        required: bodies.length === g.calls.length,
        content: { [first.graphql ? 'application/json' : type]: { schema } },
      };
      probe.body = visible.at(-1);
      for (const [pointer, text] of leaves(visible.at(-1)))
        trace(`body${pointer.replaceAll('/', '.')}`, text);
    }

    const samples = g.calls.filter((c) => c.json !== undefined).slice(0, 20);
    const response = samples.length ? samples.map((c) => infer(c.json)).reduce(merge) : undefined;
    const realPath = `/${first.segments.map((s, i) => g.template[i] ?? s).join('/')}`;
    const path = first.graphql ? `${realPath}/${first.graphql.operationName}` : realPath;
    const page = last.exchange.page ?? (first.extract ? last.exchange.url : options.start);

    const operation: Operation = {
      operationId,
      summary: summarise(first, path),
      ...(parameters.length && { parameters }),
      ...(requestBody && { requestBody }),
      responses: {
        [String(first.exchange.status)]: {
          description: 'Recorded response',
          ...(response && { content: { 'application/json': { schema: response } } }),
        },
      },
      ...(first.url.origin !== mainOrigin && { servers: [{ url: first.url.origin }] }),
      'x-apiglass': {
        transport: 'http',
        effect: isReadGroup(g) ? 'read' : 'write',
        samples: g.calls.length,
        ...(page && { seenOn: withoutQuery(page) }),
        ...(first.graphql && { path: realPath, graphql: first.graphql }),
        ...(first.extract && { extract: first.extract }),
        ...(Object.keys(headers).length && { headers }),
        ...(binds.length && { binds }),
        ...(Object.keys(sources).length && { sources }),
      },
    };

    // The same path can carry different operations (an id in one host, a slug in another).
    let key = path;
    for (let n = 2; paths[key]?.[method]; n++) key = `${path}~${n}`;
    if (key !== path) operation['x-apiglass'].path ??= realPath;
    paths[key] = { ...paths[key], [method]: operation };
    probes[operationId] = probe;
  }

  for (const call of calls) {
    for (const [name, value] of parseCookies(call.exchange.requestHeaders.cookie)) {
      const domain = call.url.hostname;
      const existing = secrets.cookies.find((c) => c.name === name && c.domain === domain);
      if (existing) existing.value = value;
      else secrets.cookies.push({ name, value, domain, path: '/' });
    }
  }

  return {
    spec: {
      openapi: '3.1.0',
      info: { title: options.name, version: '1.0.0' },
      ...(mainOrigin && { servers: [{ url: mainOrigin }] }),
      paths,
      'x-apiglass': {
        version: 1,
        source: options.source ?? 'har',
        capturedAt: options.capturedAt ?? new Date().toISOString(),
        ...(options.start && { start: withoutQuery(options.start) }),
      },
    },
    secrets,
    probes,
    stats: { recorded: exchanges.length, kept: calls.length, operations: groups.length, skippedHosts },
  };
}

/** GraphQL without comments and strings, read left to right so that neither can hide inside the other. */
const graphqlCode = (query: string) =>
  query.replace(/"""(?:\\"""|[\s\S])*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n\r]*/g, ' ');

/**
 * GET, HEAD and GraphQL queries. Everything else may change something, so it waits for approval.
 * When in doubt the answer is no: a field that happens to be called "mutation" only costs a question.
 */
export function isReadCall(method: string, graphql?: OperationExtension['graphql']): boolean {
  if (/^(get|head|options)$/i.test(method)) return !graphql || isQuery(graphql.query);
  return /^post$/i.test(method) && !!graphql && isQuery(graphql.query);
}
const isQuery = (query?: string) =>
  !!query && !/\b(mutation|subscription)\b/i.test(graphqlCode(query)) && !/["]/.test(graphqlCode(query));

const isReadGroup = (g: Group) => isReadCall(g.calls[0]!.exchange.method, g.calls[0]!.graphql);

const withoutQuery = (url: string) => {
  const u = new URL(url);
  return u.origin + u.pathname;
};

function summarise(call: Call, path: string): string {
  if (call.graphql) return `GraphQL ${call.graphql.operationName}`;
  if (call.extract) return `Data embedded in the page ${path}`;
  return `${call.exchange.method} ${path}`;
}

export function parseCookies(header: string | undefined): [string, string][] {
  if (!header) return [];
  return header.split(/;\s*/).flatMap((pair): [string, string][] => {
    const at = pair.indexOf('=');
    return at > 0 ? [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()]] : [];
  });
}

function withoutSecrets(
  body: unknown,
  found: (pointer: string, value: string) => void,
  pointer = '',
): unknown {
  if (Array.isArray(body)) return body.map((item, i) => withoutSecrets(item, found, `${pointer}/${i}`));
  if (!body || typeof body !== 'object') return body;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    const at = `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (typeof value === 'string' && value && (isSecretName(key) || isSecretValue(value))) found(at, value);
    else out[key] = withoutSecrets(value, found, at);
  }
  return out;
}

export type { Schema };

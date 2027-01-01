/** Desktop programs, described in a short YAML file, and existing OpenAPI documents. Both become a Spec. */
import { parse } from 'yaml';
import * as z from 'zod';
import { isReadCall } from './compile.ts';
import { ApiglassError, type Args, type Operation, type Parameter, type Schema, type Spec } from './types.ts';

const selector = z
  .strictObject({
    role: z.string().optional(),
    name: z.string().optional(),
    id: z.string().optional(),
    index: z.number().int().min(0).optional(),
  })
  .refine((s) => s.role || s.name || s.id, 'needs a role, a name or an id');

const step = z.union([
  z.strictObject({ launch: z.literal(true) }),
  z.strictObject({ menu: z.array(z.string()).min(1) }),
  z.strictObject({ click: selector }),
  z.strictObject({ set: selector, value: z.coerce.string() }),
  z.strictObject({ keys: z.string() }),
  z.strictObject({ wait: selector, timeoutMs: z.number().optional() }),
  z.strictObject({ read: selector, as: z.string() }),
  z.strictObject({ readTable: selector, as: z.string() }),
]);

const plain = z.enum(['json', 'text', 'lines', 'csv']);
const output = z.union([
  plain,
  z.strictObject({ regex: z.string() }),
  z.strictObject({
    fixed: z.record(z.string(), z.tuple([z.number(), z.number()])),
    skip: z.number().optional(),
  }),
  z.strictObject({ file: z.string(), as: plain.optional() }),
]);

const operation = z
  .strictObject({
    summary: z.string(),
    description: z.string().optional(),
    effect: z.enum(['read', 'write']).default('write'),
    params: z.record(z.string(), z.looseObject({ optional: z.boolean().optional() })).default({}),
    /** Arguments that `apiglass check` may use. */
    probe: z.record(z.string(), z.unknown()).optional(),
    returns: z.looseObject({}).optional(),
    exec: z
      .strictObject({
        command: z.string(),
        args: z.array(z.coerce.string()).optional(),
        cwd: z.string().optional(),
        env: z.record(z.string(), z.coerce.string()).optional(),
        stdin: z.string().optional(),
        timeoutMs: z.number().optional(),
        encoding: z.string().optional(),
        output: output.optional(),
      })
      .optional(),
    ui: z.strictObject({ steps: z.array(step).min(1), timeoutMs: z.number().optional() }).optional(),
  })
  .refine((o) => !!o.exec !== !!o.ui, 'needs either exec or ui');

/** `x-apiglass` in a document from somewhere else. Anything unexpected is refused, not ignored. */
const extension = z.strictObject({
  // Commands and window steps are shared as recipes, which are shown in full before they run.
  transport: z.literal(
    'http',
    'an imported document may only describe a website. Share the recipe file instead',
  ),
  effect: z.enum(['read', 'write']),
  seenOn: z.url({ protocol: /^https?$/ }).optional(),
  samples: z.number().optional(),
  path: z.string().startsWith('/').optional(),
  headers: z.record(z.string(), z.string()).optional(),
  binds: z
    .array(
      z.strictObject({
        in: z.enum(['header', 'query', 'body']),
        name: z.string(),
        from: z.union([
          z.strictObject({ operationId: z.string(), pointer: z.string().startsWith('/') }),
          z.strictObject({ cookie: z.string(), decode: z.boolean().optional() }),
          z.strictObject({ secret: z.string() }),
        ]),
      }),
    )
    .optional(),
  sources: z.record(z.string(), z.strictObject({ operationId: z.string(), pointer: z.string() })).optional(),
  graphql: z
    .strictObject({
      operationName: z.string(),
      query: z.string().optional(),
      extensions: z.unknown().optional(),
    })
    .optional(),
  extract: z
    .union([z.strictObject({ scriptId: z.string() }), z.strictObject({ ldJson: z.literal(true) })])
    .optional(),
});

const appRef = z.strictObject({
  mac: z.string().optional(),
  windows: z
    .strictObject({ title: z.string(), exe: z.string().optional(), args: z.array(z.string()).optional() })
    .optional(),
});

const recipe = z.strictObject({
  apiglass: z.literal(1),
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  app: appRef.optional(),
  operations: z.record(z.string().regex(/^[a-zA-Z]\w*$/, 'must be a plain identifier'), operation),
});

export interface Imported {
  spec: Spec;
  name?: string;
  probes: Record<string, Args>;
}

export function parseDocument(text: string, origin?: string): Imported {
  let data: any;
  try {
    data = parse(text);
  } catch (error) {
    throw new ApiglassError('invalid_args', `The file could not be read: ${(error as Error).message}`);
  }
  if (data?.apiglass) return fromRecipe(data);
  if (typeof data?.openapi === 'string') return fromOpenApi(data, origin);
  if (data?.swagger) {
    throw new ApiglassError(
      'invalid_args',
      'This is a Swagger 2.0 file. apiglass reads OpenAPI 3.0 and 3.1.',
      {
        hint: 'Convert it first with: npx swagger2openapi <file>',
      },
    );
  }
  throw new ApiglassError('invalid_args', 'This is not a HAR file, a recipe or an OpenAPI document.', {
    hint: 'A recipe starts with "apiglass: 1". An OpenAPI document starts with "openapi: 3.x".',
  });
}

function fromRecipe(data: unknown): Imported {
  const parsed = recipe.safeParse(data);
  if (!parsed.success) {
    throw new ApiglassError('invalid_args', `The recipe has a mistake.\n${z.prettifyError(parsed.error)}`);
  }
  const { name, title, description, app, operations } = parsed.data;
  const paths: Spec['paths'] = {};
  const probes: Record<string, Args> = {};
  for (const [id, op] of Object.entries(operations)) {
    if (op.ui && !app)
      throw new ApiglassError('invalid_args', `${id} drives a window, so the recipe needs an "app".`);
    const parameters = Object.entries(op.params).map(
      ([param, { optional, ...schema }]): Parameter => ({
        name: param,
        in: 'query',
        ...(!optional && { required: true }),
        schema: { type: 'string', ...schema } as Schema,
      }),
    );
    const transport = op.exec ? 'exec' : 'ui';
    paths[`/${id}`] = {
      [op.effect === 'read' ? 'get' : 'post']: {
        operationId: id,
        summary: op.summary,
        ...(op.description && { description: op.description }),
        ...(parameters.length && { parameters }),
        responses: {
          200: {
            description: 'Result',
            ...(op.returns && { content: { 'application/json': { schema: op.returns as Schema } } }),
          },
        },
        'x-apiglass': {
          transport,
          effect: op.effect,
          ...(op.exec && { exec: op.exec }),
          ...(op.ui && { ui: op.ui }),
        },
      } as Operation,
    };
    if (op.probe) probes[id] = op.probe;
    else if (!parameters.some((p) => p.required)) probes[id] = {};
  }
  return {
    name,
    probes,
    spec: {
      openapi: '3.1.0',
      info: { title: title ?? name, version: '1.0.0', ...(description && { description }) },
      paths,
      'x-apiglass': {
        version: 1,
        source: 'recipe',
        capturedAt: new Date().toISOString(),
        ...(app && { app }),
      },
    },
  };
}

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'] as const;

function fromOpenApi(doc: any, origin?: string): Imported {
  const deref = (node: any): any => {
    if (!node?.$ref) return node;
    const target = String(node.$ref)
      .split('/')
      .slice(1)
      .reduce((at: any, key: string) => at?.[key.replace(/~1/g, '/')], doc);
    return deref(target);
  };
  const schemes: [string, any][] = Object.entries(doc.components?.securitySchemes ?? {});
  const queryKeys = schemes.map(([, s]) => deref(s)).filter((s) => s?.type === 'apiKey' && s.in === 'query');

  const paths: Spec['paths'] = {};
  const seen = new Set<string>();
  for (const [path, item] of Object.entries<any>(doc.paths ?? {})) {
    for (const method of METHODS) {
      const raw = item?.[method];
      if (!raw) continue;
      const fallback = `${method}${path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))}`;
      const base = String(raw.operationId ?? fallback).replace(/[^A-Za-z0-9]+(.)?/g, (_, c) =>
        c ? c.toUpperCase() : '',
      );
      let id = base;
      for (let n = 2; seen.has(id); n++) id = `${base}${n}`;
      seen.add(id);
      const parameters = [...(item.parameters ?? []), ...(raw.parameters ?? [])]
        .map(deref)
        .filter(
          (p) => p && p.in !== 'cookie' && !queryKeys.some((k) => p.in === 'query' && p.name === k.name),
        )
        .map((p) => ({ ...p, schema: p.schema ?? { type: 'string' } }));
      const binds = queryKeys.map((k) => ({ in: 'query' as const, name: k.name, from: { secret: k.name } }));
      const checked = raw['x-apiglass'] === undefined ? undefined : extension.safeParse(raw['x-apiglass']);
      if (checked && !checked.success) {
        throw new ApiglassError(
          'invalid_args',
          `x-apiglass of ${id} is not valid.\n${z.prettifyError(checked.error)}`,
        );
      }
      const own = checked?.data;
      paths[path] = {
        ...paths[path],
        [method]: {
          ...raw,
          operationId: id,
          ...(parameters.length ? { parameters } : { parameters: undefined }),
          ...(raw.requestBody && { requestBody: deref(raw.requestBody) }),
          responses: Object.fromEntries(Object.entries(raw.responses ?? {}).map(([k, v]) => [k, deref(v)])),
          'x-apiglass': (own && { ...own, imported: true }) ?? {
            transport: 'http',
            effect: isReadCall(method) ? 'read' : 'write',
            ...(binds.length && { binds }),
          },
        },
      };
    }
  }
  const servers = (doc.servers?.length ? doc.servers : [{ url: '/' }]).map((s: any) => {
    const filled = String(s.url).replace(/\{(\w+)\}/g, (_, v) => s.variables?.[v]?.default ?? v);
    return { url: origin ? new URL(filled, origin).href : filled };
  });
  const spec: Spec = {
    ...doc,
    info: {
      title: doc.info?.title ?? 'API',
      version: String(doc.info?.version ?? '1.0.0'),
      ...(doc.info?.description && { description: doc.info.description }),
    },
    servers,
    paths,
    // Where a spec came from is decided here, not by what the document says about itself.
    'x-apiglass': {
      version: 1,
      source: 'openapi',
      capturedAt: new Date().toISOString(),
    },
  };
  return { spec, probes: {} };
}

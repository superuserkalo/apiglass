/** Questions about a spec that need no file, network or process. Also runs in a browser. */
import { isReadCall } from './compile.ts';
import type { Effect, Method, Operation, Schema, Spec } from './types.ts';

export interface OperationRef {
  id: string;
  path: string;
  method: Method;
  operation: Operation;
}

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'] as const;

export function operations(spec: Spec): OperationRef[] {
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      return operation ? [{ id: operation.operationId, path, method, operation }] : [];
    }),
  );
}

/** What the operation may do, worked out from the call itself. A spec cannot label a DELETE as a read. */
export function effectOf(ref: OperationRef): Effect {
  const ext = ref.operation['x-apiglass'];
  if (ext.transport !== 'http') return ext.effect === 'read' ? 'read' : 'write';
  // Some servers let a header or a parameter turn a GET into a DELETE.
  const names = [
    ...Object.keys(ext.headers ?? {}),
    ...(ext.binds ?? []).map((bind) => bind.name),
    ...(ref.operation.parameters ?? []).map((parameter) => parameter.name),
  ];
  if (names.some((name) => /^(x-)?(http-)?_?method(-override)?$/i.test(name))) return 'write';
  // Only a recording proves that an endpoint speaks GraphQL. A document can claim it for any POST.
  if (ext.graphql && ext.imported) return 'write';
  return isReadCall(ref.method, ext.graphql) ? 'read' : 'write';
}

/** One flat object: path and query parameters by name, plus `body`. */
export function inputSchema(ref: OperationRef): Schema {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const p of ref.operation.parameters ?? []) {
    properties[p.name] = p.description ? { description: p.description, ...p.schema } : p.schema;
    if (p.required && p.schema.default === undefined) required.push(p.name);
  }
  const body = Object.values(ref.operation.requestBody?.content ?? {})[0];
  if (body) {
    properties.body = body.schema;
    if (
      ref.operation.requestBody?.required &&
      !ref.operation['x-apiglass'].binds?.some((b) => b.in === 'body')
    ) {
      required.push('body');
    }
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

export function outputSchema(ref: OperationRef): Schema | undefined {
  const ok = Object.entries(ref.operation.responses).find(([status]) => /^2|default/.test(status))?.[1];
  return Object.values(ok?.content ?? {})[0]?.schema;
}

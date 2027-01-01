/** Changes to a spec that keep operation names, and what people wrote, intact. */
import { type OperationRef, operations } from './operation.ts';
import { merge } from './schema.ts';

import type { Spec } from './types.ts';

export function remove(spec: Spec, ref: OperationRef) {
  const item = spec.paths[ref.path];
  delete item?.[ref.method];
  if (item && !Object.keys(item).length) delete spec.paths[ref.path];
}

/** Add `fresh` under the name of `old`. Anything a person wrote about the operation is kept. */
export function insert(
  spec: Spec,
  old: OperationRef,
  fresh: OperationRef,
  names = new Map<string, string>(),
) {
  const wasGenerated = /^(GET|POST|PUT|PATCH|DELETE|HEAD) \//.test(old.operation.summary ?? 'GET /');
  let path = fresh.path;
  for (let n = 2; spec.paths[path]?.[fresh.method]; n++) path = `${fresh.path}~${n}`;
  const operation = structuredClone(fresh.operation);
  const ext = operation['x-apiglass'];
  if (path !== fresh.path) ext.path ??= fresh.path;
  for (const from of [...(ext.binds ?? []).map((b) => b.from), ...Object.values(ext.sources ?? {})]) {
    if ('operationId' in from) from.operationId = names.get(from.operationId) ?? from.operationId;
  }
  spec.paths[path] = {
    ...spec.paths[path],
    [fresh.method]: {
      ...operation,
      operationId: old.id,
      ...(!wasGenerated && { summary: old.operation.summary }),
      ...(old.operation.description && { description: old.operation.description }),
      ...(old.operation.tags && { tags: old.operation.tags }),
    },
  };
}

export const tokenSources = (spec: Spec) =>
  new Set(
    operations(spec).flatMap(({ operation }) =>
      (operation['x-apiglass'].binds ?? []).flatMap((b) =>
        'operationId' in b.from ? [b.from.operationId] : [],
      ),
    ),
  );

/** Add what a second recording found. Operations that were already known learn from the extra samples. */
export function mergeSpecs(
  old: Spec,
  fresh: Spec,
): { spec: Spec; names: Map<string, string>; added: number } {
  const spec = structuredClone(old);
  const taken = new Set(operations(old).map((ref) => ref.id));
  const names = new Map<string, string>();
  const shape = (ref: OperationRef) => `${ref.method} ${ref.path.replace(/\{[^}]+\}/g, '{}')}`;
  const known = new Map(operations(spec).map((ref) => [shape(ref), ref]));
  for (const ref of operations(fresh)) {
    const same = known.get(shape(ref));
    let id = same?.id ?? ref.id;
    for (let n = 2; !same && taken.has(id); n++) id = `${ref.id}${n}`;
    taken.add(id);
    names.set(ref.id, id);
  }
  let added = 0;
  for (const ref of operations(fresh)) {
    const same = known.get(shape(ref));
    if (!same) {
      insert(spec, { ...ref, id: names.get(ref.id)! }, ref, names);
      added++;
      continue;
    }
    for (const [status, response] of Object.entries(ref.operation.responses)) {
      const seen = same.operation.responses[status]?.content?.['application/json'];
      const now = response.content?.['application/json'];
      if (seen && now) seen.schema = merge(seen.schema, now.schema);
      else same.operation.responses[status] ??= response;
    }
    const ext = same.operation['x-apiglass'];
    ext.samples = (ext.samples ?? 0) + (ref.operation['x-apiglass'].samples ?? 0);
  }
  return { spec, names, added };
}

import type { Schema } from './types.ts';

const FORMATS: [string, RegExp][] = [
  ['uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ['date-time', /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/],
  ['date', /^\d{4}-\d{2}-\d{2}$/],
  ['uri', /^https?:\/\/\S+$/],
];

/** Keys that are data rather than field names: 1042, a UUID, 2026-01-31. */
const DATA_KEY = /^(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}|\d{4}-\d{2}(-\d{2})?)$/i;

/** Infer a schema from one sample. Records shape only, never the values. */
export function infer(value: unknown): Schema {
  if (value === null || value === undefined) return { type: 'null' };
  if (Array.isArray(value)) {
    const items = value.slice(0, 200).map(infer);
    return items.length ? { type: 'array', items: items.reduce(merge) } : { type: 'array' };
  }
  switch (typeof value) {
    case 'boolean':
      return { type: 'boolean' };
    case 'number':
      return { type: Number.isInteger(value) ? 'integer' : 'number' };
    case 'string': {
      const format = FORMATS.find(([, re]) => re.test(value))?.[0];
      return format ? { type: 'string', format } : { type: 'string' };
    }
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 0 && entries.every(([key]) => DATA_KEY.test(key))) {
    return { type: 'object', additionalProperties: entries.map(([, v]) => infer(v)).reduce(merge) };
  }
  return {
    type: 'object',
    properties: Object.fromEntries(entries.map(([key, v]) => [key, infer(v)])),
    required: entries.map(([key]) => key),
  };
}

export const typesOf = (schema: Schema): string[] =>
  schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];

/** Combine two observations. A field is required only if every sample had it. */
export function merge(a: Schema, b: Schema): Schema {
  const ta = typesOf(a);
  const tb = typesOf(b);
  if (!ta.length) return b;
  if (!tb.length) return a;
  const types = [...new Set([...ta, ...tb])];
  if (types.includes('number') && types.includes('integer')) types.splice(types.indexOf('integer'), 1);
  types.sort((x, y) => Number(x === 'null') - Number(y === 'null') || x.localeCompare(y));

  const out: Schema = { type: types.length === 1 ? types[0] : types };
  const has = (t: string) => types.includes(t);

  if (has('string')) {
    const fa = ta.includes('string') ? a.format : b.format;
    const fb = tb.includes('string') ? b.format : a.format;
    if (fa && fa === fb) out.format = fa;
  }
  if (has('array')) {
    const items = a.items && b.items ? merge(a.items, b.items) : (a.items ?? b.items);
    if (items) out.items = items;
  }
  if (has('object')) {
    const ao = ta.includes('object');
    const bo = tb.includes('object');
    if (ao && bo) {
      const mapA = typeof a.additionalProperties === 'object' ? a.additionalProperties : undefined;
      const mapB = typeof b.additionalProperties === 'object' ? b.additionalProperties : undefined;
      if (mapA || mapB) {
        const rest = [...Object.values(a.properties ?? {}), ...Object.values(b.properties ?? {})];
        out.additionalProperties = [mapA, mapB, ...rest].filter((s): s is Schema => !!s).reduce(merge);
      } else {
        const pa = a.properties ?? {};
        const pb = b.properties ?? {};
        out.properties = {};
        for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
          const left = pa[key];
          const right = pb[key];
          out.properties[key] = left && right ? merge(left, right) : (left ?? right)!;
        }
        const rb = new Set(b.required ?? []);
        out.required = (a.required ?? []).filter((key) => rb.has(key));
      }
    } else {
      const from = ao ? a : b;
      if (from.properties) out.properties = from.properties;
      if (from.required) out.required = from.required;
      if (from.additionalProperties !== undefined) out.additionalProperties = from.additionalProperties;
    }
  }
  return out;
}

export interface Change {
  path: string;
  kind: 'removed' | 'type' | 'added';
  breaking: boolean;
  detail: string;
}

/** Compare the recorded shape with a live one. Only reports what the live sample can prove. */
export function diff(golden: Schema, live: Schema, path = '$'): Change[] {
  const before = typesOf(golden);
  const now = typesOf(live);
  if (!before.length || !now.length) return [];

  const accepts = (t: string) =>
    before.includes(t) ||
    (t === 'integer' && before.includes('number')) ||
    (t === 'number' && before.includes('integer'));
  const unexpected = now.filter((t) => t !== 'null' && !accepts(t));
  if (unexpected.length && !(before.length === 1 && before[0] === 'null')) {
    return [
      {
        path,
        kind: 'type',
        breaking: true,
        detail: `was ${before.join(' | ')}, now ${now.join(' | ')}`,
      },
    ];
  }

  const changes: Change[] = [];
  if (before.includes('array') && now.includes('array') && golden.items && live.items) {
    changes.push(...diff(golden.items, live.items, `${path}[]`));
  }
  if (before.includes('object') && now.includes('object')) {
    if (typeof golden.additionalProperties === 'object') {
      if (typeof live.additionalProperties === 'object') {
        changes.push(...diff(golden.additionalProperties, live.additionalProperties, `${path}.*`));
      }
      return changes;
    }
    const old = golden.properties ?? {};
    const fresh = live.properties ?? {};
    for (const key of golden.required ?? []) {
      if (!(key in fresh)) {
        changes.push({ path: `${path}.${key}`, kind: 'removed', breaking: true, detail: 'field is gone' });
      }
    }
    for (const [key, schema] of Object.entries(fresh)) {
      const known = old[key];
      if (known) changes.push(...diff(known, schema, `${path}.${key}`));
      else changes.push({ path: `${path}.${key}`, kind: 'added', breaking: false, detail: 'new field' });
    }
  }
  return changes;
}

/** Flatten to `path:type` pairs, for comparing shapes. */
export function fingerprint(schema: Schema, path = '$', out = new Set<string>(), depth = 0): Set<string> {
  if (depth > 8) return out;
  for (const type of typesOf(schema)) {
    if (type !== 'null') out.add(`${path}:${type === 'integer' ? 'number' : type}`);
  }
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    fingerprint(child, `${path}.${key}`, out, depth + 1);
  }
  if (schema.items) fingerprint(schema.items, `${path}[]`, out, depth + 1);
  if (typeof schema.additionalProperties === 'object') {
    fingerprint(schema.additionalProperties, `${path}.*`, out, depth + 1);
  }
  return out;
}

/** Jaccard similarity of two shapes, 0 to 1. */
export function similarity(a: Schema, b: Schema): number {
  const fa = fingerprint(a);
  const fb = fingerprint(b);
  if (!fa.size && !fb.size) return 1;
  let shared = 0;
  for (const key of fa) if (fb.has(key)) shared++;
  return shared / (fa.size + fb.size - shared);
}

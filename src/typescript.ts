/** Render operations as TypeScript, which is what models read and write best. */

import { effectOf, inputSchema, type OperationRef, operations, outputSchema } from './operation.ts';
import type { Schema, Spec } from './types.ts';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const key = (name: string) => (IDENTIFIER.test(name) ? name : JSON.stringify(name));
const comment = (text: string) => text.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim();

export interface RenderOptions {
  /** Levels of nested objects to write out before falling back to `object`. */
  depth?: number;
  /** Properties to list per object. */
  width?: number;
  components?: Spec['components'];
}

export function toType(schema: Schema | undefined, options: RenderOptions = {}, level = 0): string {
  const { depth = 6, width = 60 } = options;
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = schema.$ref.split('/').at(-1)!;
    return level > depth ? 'unknown' : toType(options.components?.schemas?.[name], options, level + 1);
  }
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const variants = schema.anyOf ?? (schema.oneOf as Schema[] | undefined);
  if (variants) return [...new Set(variants.map((s) => toType(s, options, level + 1)))].join(' | ');
  if (Array.isArray(schema.allOf))
    return (schema.allOf as Schema[]).map((s) => toType(s, options, level + 1)).join(' & ');

  const types = Array.isArray(schema.type)
    ? schema.type
    : [schema.type ?? (schema.properties ? 'object' : 'unknown')];
  const rendered = types.map((type) => {
    if (type === 'integer' || type === 'number') return 'number';
    if (type === 'string' || type === 'boolean' || type === 'null') return type;
    if (type === 'array') {
      const item = toType(schema.items, options, level);
      return /[|&]/.test(item) && !item.startsWith('{') ? `(${item})[]` : `${item}[]`;
    }
    if (type !== 'object') return 'unknown';
    if (typeof schema.additionalProperties === 'object') {
      return `Record<string, ${toType(schema.additionalProperties, options, level + 1)}>`;
    }
    const entries = Object.entries(schema.properties ?? {});
    if (!entries.length) return 'Record<string, unknown>';
    if (level >= depth) return 'object';
    const pad = '  '.repeat(level + 1);
    const required = new Set(schema.required ?? []);
    const lines = entries.slice(0, width).map(([name, child]) => {
      const note = child.description ? `${pad}/** ${comment(child.description)} */\n` : '';
      return `${note}${pad}${key(name)}${required.has(name) ? '' : '?'}: ${toType(child, options, level + 1)};`;
    });
    if (entries.length > width) lines.push(`${pad}// and ${entries.length - width} more fields`);
    return `{\n${lines.join('\n')}\n${'  '.repeat(level)}}`;
  });
  return [...new Set(rendered)].join(' | ') + (schema.nullable === true ? ' | null' : '');
}

// A star next to a slash would end the comment this is printed in. `stores[].id` reads better anyway.
const fieldPath = (pointer: string) => pointer.split('/').slice(1).join('.').replace(/\.\*/g, '[]');

const indent = (text: string, by = '  ') => text.replace(/^(?=.)/gm, by);

export function signature(ref: OperationRef, options: RenderOptions = {}): string {
  const input = inputSchema(ref);
  const names = Object.keys(input.properties ?? {});
  const ext = ref.operation['x-apiglass'];
  const notes = [ref.operation.summary, ref.operation.description]
    .filter((t): t is string => !!t)
    .map(comment);
  for (const [name, from] of Object.entries(ext.sources ?? {})) {
    notes.push(comment(`${name}: seen in ${from.operationId}() at ${fieldPath(from.pointer)}`));
  }
  if (effectOf(ref) === 'write') notes.push('Changes data. Needs approval from the user.');
  const args = names.length
    ? `args${input.required?.length ? '' : '?'}: ${toType(input, { ...options, depth: 8 })}`
    : '';
  const doc =
    notes.length > 1 ? `/**\n${notes.map((n) => ` * ${n}`).join('\n')}\n */` : `/** ${notes[0] ?? ref.id} */`;
  return `${doc}\n${ref.id}(${args}): Promise<${toType(outputSchema(ref), options)}>;`;
}

export function declarations(api: string, spec: Spec, options: RenderOptions = {}): string {
  const body = operations(spec).map((ref) =>
    indent(signature(ref, { components: spec.components, ...options })),
  );
  return `/** ${comment(spec.info.title)} */\ndeclare const ${api}: {\n${body.join('\n\n')}\n};\n`;
}

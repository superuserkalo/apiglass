/** Find operations by what they are called, what they take and what they return. */

import { inputSchema, type OperationRef, operations, outputSchema } from './operation.ts';
import { listApis, loadSpec } from './store.ts';
import type { Schema, Spec } from './types.ts';

export interface Hit {
  api: string;
  spec: Spec;
  ref: OperationRef;
  score: number;
}

const stem = (word: string) => word.replace(/(ies)$/, 'y').replace(/(?<=\w{3})(es|s|ing|ed)$/, '');
const tokens = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1)
    .map(stem);

function fieldNames(schema: Schema | undefined, out: string[] = [], depth = 0): string[] {
  if (!schema || depth > 6) return out;
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    out.push(name);
    fieldNames(child, out, depth + 1);
  }
  fieldNames(schema.items, out, depth + 1);
  return out;
}

export async function search(query: string, only?: string): Promise<Hit[]> {
  const apis = only ? [only] : await listApis();
  const docs = (
    await Promise.all(
      apis.map(async (api) => {
        const spec = await loadSpec(api);
        return operations(spec).map((ref) => ({
          api,
          spec,
          ref,
          fields: [
            { weight: 4, words: tokens(`${ref.id} ${api} ${spec.info.title}`) },
            {
              weight: 3,
              words: tokens(
                `${ref.operation.summary ?? ''} ${ref.operation.description ?? ''} ${(ref.operation.tags ?? []).join(' ')}`,
              ),
            },
            {
              weight: 2,
              words: tokens(`${ref.path} ${Object.keys(inputSchema(ref).properties ?? {}).join(' ')}`),
            },
            { weight: 1, words: tokens(fieldNames(outputSchema(ref)).join(' ')) },
          ],
        }));
      }),
    )
  ).flat();

  const wanted = [...new Set(tokens(query))];
  if (!wanted.length) return docs.map(({ api, spec, ref }) => ({ api, spec, ref, score: 0 }));
  const contains = (words: string[], term: string) =>
    words.includes(term)
      ? 1
      : words.some((w) => w.startsWith(term) || (w.length > 3 && term.startsWith(w)))
        ? 0.5
        : 0;
  const rarity = new Map(
    wanted.map((term) => {
      const hits = docs.filter((d) => d.fields.some((f) => contains(f.words, term) > 0)).length;
      return [term, Math.log(1 + docs.length / (hits || 1))];
    }),
  );
  return docs
    .map(({ api, spec, ref, fields }) => ({
      api,
      spec,
      ref,
      score: wanted.reduce(
        (sum, term) =>
          sum + rarity.get(term)! * Math.max(...fields.map((f) => f.weight * contains(f.words, term))),
        0,
      ),
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
}

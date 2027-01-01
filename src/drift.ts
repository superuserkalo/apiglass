/** Notice when a site or a program has changed, and repair the spec when the new version can be found. */

import { credentialsFrom, pageFor, recordTraffic } from './browser.ts';
import { type CompileResult, compile } from './compile.ts';
import { insert, remove, tokenSources } from './edit.ts';
import { serverOf } from './http.ts';
import { effectOf, inputSchema, type OperationRef, operations, outputSchema } from './operation.ts';
import { call } from './runtime.ts';
import { type Change, diff, similarity } from './schema.ts';
import { loadPolicy, loadSpec, loadState, savePolicy, saveSpec, saveState } from './store.ts';
import { ApiglassError, type Exchange, type Spec } from './types.ts';
import { loadSecrets, mergeSecrets, saveSecrets } from './vault.ts';

export interface CheckRow {
  operationId: string;
  status: 'ok' | 'changed' | 'broken' | 'needs_login' | 'skipped';
  reason?: string;
  changes?: Change[];
}

/** Run every read operation with the arguments from the recording, and compare shapes. */
export async function check(api: string, only?: string[]): Promise<CheckRow[]> {
  const spec = await loadSpec(api);
  const { probes } = await loadState(api);
  const rows: CheckRow[] = [];
  for (const ref of operations(spec)) {
    if (only?.length && !only.includes(ref.id)) continue;
    const operationId = ref.id;
    if (effectOf(ref) === 'write') {
      rows.push({ operationId, status: 'skipped', reason: 'changes data, so it is never run as a test' });
      continue;
    }
    const args = probes[operationId];
    if (!args) {
      rows.push({ operationId, status: 'skipped', reason: 'no sample arguments were recorded' });
      continue;
    }
    try {
      const { drift } = await call(api, operationId, args);
      rows.push(drift ? { operationId, status: 'changed', changes: drift } : { operationId, status: 'ok' });
    } catch (error) {
      if (!(error instanceof ApiglassError)) throw error;
      const needsPerson = error.kind === 'auth_expired' || error.kind === 'human_needed';
      rows.push({ operationId, status: needsPerson ? 'needs_login' : 'broken', reason: error.message });
    }
  }
  return rows;
}

export interface HealRow {
  operationId: string;
  result: 'moved' | 'reshaped' | 'unverified' | 'not_found';
  from?: string;
  to?: string;
  /** Arguments that are new, or that no longer exist. Code calling this operation needs to follow. */
  arguments?: { added: string[]; removed: string[] };
  fields?: Change[];
  reason?: string;
}

export interface HealOptions {
  /** A fresh recording. Without one, the pages where the operations were first seen are opened again. */
  exchanges?: Exchange[];
  operations?: string[];
}

const MATCH = 0.55;

export async function heal(api: string, options: HealOptions = {}): Promise<HealRow[]> {
  const before = await check(api, options.operations);
  const state = await loadState(api);
  const failing = new Set(
    before.filter((r) => r.status === 'broken' || r.status === 'changed').map((r) => r.operationId),
  );
  for (const id of Object.keys(state.drift))
    if (!options.operations || options.operations.includes(id)) failing.add(id);
  if (!failing.size) return [];

  const spec = await loadSpec(api);
  const old = operations(spec).filter((ref) => failing.has(ref.id));
  if (old.some((ref) => ref.operation['x-apiglass'].transport !== 'http')) {
    const ids = old.filter((ref) => ref.operation['x-apiglass'].transport !== 'http').map((ref) => ref.id);
    if (ids.length === old.length) {
      return ids.map((operationId) => ({
        operationId,
        result: 'not_found',
        reason: 'This drives a program on your computer. Compare the recipe with: apiglass inspect "<app>"',
      }));
    }
  }

  const fresh = await observe(api, spec, old, options.exchanges);
  const candidates = operations(fresh.spec);
  const claimed = new Map<OperationRef, OperationRef>();
  const rows: HealRow[] = [];

  for (const ref of old) {
    const best = candidates
      .filter((c) => !claimed.has(c) && effectOf(c) === effectOf(ref))
      .map((c) => ({ ref: c, score: resemblance(ref, c) }))
      .sort((a, b) => b.score - a.score)[0];
    if (!best || best.score < MATCH) {
      rows.push({
        operationId: ref.id,
        result: 'not_found',
        reason: 'Nothing similar was requested by the page. Record it again with: apiglass add <url>',
      });
      continue;
    }
    claimed.set(best.ref, ref);
    rows.push(describe(ref, best.ref));
    const probe = fresh.probes[best.ref.id];
    if (probe) state.probes[ref.id] = probe;
  }

  const next = structuredClone(spec);
  // A healed operation keeps its old name, so references between fresh operations have to follow.
  const names = new Map([...claimed].map(([now, was]) => [now.id, was.id]));
  for (const was of claimed.values()) remove(next, was);
  for (const [now, was] of claimed) insert(next, was, now, names);
  for (const id of tokenSources(next)) {
    const source = candidates.find((c) => c.id === id);
    if (source && !operations(next).some((ref) => ref.id === id)) {
      insert(next, source, source, names);
      state.probes[id] = fresh.probes[id] ?? {};
    }
  }
  await saveSecrets(api, mergeSecrets(await loadSecrets(api), fresh.secrets));
  const movedWrites = [...claimed.values()].filter((ref) => effectOf(ref) === 'write').map((ref) => ref.id);
  await withdraw(api, next, movedWrites);
  await saveSpec(api, next);
  await saveState(api, {
    ...state,
    drift: Object.fromEntries(Object.entries(state.drift).filter(([id]) => !failing.has(id))),
  });

  // Believe a repair only after it has worked. Anything that still fails goes back to what it was.
  const repaired = rows.filter((r) => r.result !== 'not_found').map((r) => r.operationId);
  const after = repaired.length ? await check(api, repaired) : [];
  const final = await loadSpec(api);
  let reverted = false;
  for (const { operationId, status, reason } of after) {
    const row = rows.find((r) => r.operationId === operationId)!;
    if (status === 'skipped') {
      row.result = 'unverified';
      row.reason =
        'It changes data, so it was not run. Compare it with openapi.previous.json before you use it.';
    } else if (status !== 'ok') {
      const original = old.find((ref) => ref.id === operationId)!;
      const current = operations(final).find((ref) => ref.id === operationId)!;
      remove(final, current);
      insert(final, original, original);
      reverted = true;
      Object.assign(row, {
        result: 'not_found',
        reason: `A candidate was found, but it failed: ${reason ?? 'its shape differs'}`,
      });
    }
  }
  if (reverted) await saveSpec(api, final);
  return rows;
}

/** You allowed a particular endpoint. If the repair points somewhere else, you are asked again. */
async function withdraw(api: string, spec: Spec, ids: string[]) {
  const policy = await loadPolicy(api);
  if (!ids.length || !policy.allow.length) return;
  const writes = operations(spec).filter((ref) => effectOf(ref) === 'write');
  const granted = policy.allow.includes('*') ? writes.map((ref) => ref.id) : policy.allow;
  await savePolicy(api, { ...policy, allow: granted.filter((id) => !ids.includes(id)) });
}

async function observe(
  api: string,
  spec: Spec,
  broken: OperationRef[],
  exchanges?: Exchange[],
): Promise<CompileResult> {
  const { start } = spec['x-apiglass'];
  const compileOptions = { name: api, ...(start && { start }) };
  if (exchanges) return compile(exchanges, compileOptions);
  const pages = new Set(
    broken
      .filter((ref) => ref.operation['x-apiglass'].seenOn ?? start)
      .map((ref) => pageFor(spec, new URL(serverOf(spec, ref)).origin, ref.operation['x-apiglass'].seenOn)),
  );
  if (!pages.size) {
    throw new ApiglassError('unavailable', `${api} does not record which page it came from.`, {
      hint: `Record the page again and run: apiglass heal ${api} --har <file>`,
    });
  }
  const recording = {
    exchanges: [] as Exchange[],
    cookies: [] as Awaited<ReturnType<typeof recordTraffic>>['cookies'],
  };
  for (const url of pages) {
    const part = await recordTraffic(api, { url, headless: true });
    recording.exchanges.push(...part.exchanges);
    recording.cookies = part.cookies;
  }
  const result = compile(recording.exchanges, compileOptions);
  result.secrets = mergeSecrets(result.secrets, credentialsFrom(result.spec, recording));
  return result;
}

/** 0 to 1: same shape of answer, similar words in the path, similar inputs. */
function resemblance(a: OperationRef, b: OperationRef): number {
  const shape = similarity(outputSchema(a) ?? {}, outputSchema(b) ?? {});
  const words = (ref: OperationRef) =>
    new Set(
      (ref.operation['x-apiglass'].graphql?.operationName ?? ref.path)
        .toLowerCase()
        .split(/[^a-z]+|v\d+/)
        .filter((w) => w.length > 2),
    );
  const inputs = (ref: OperationRef) =>
    new Set(Object.keys(inputSchema(ref).properties ?? {}).map((n) => n.toLowerCase()));
  return (
    0.55 * shape +
    0.25 * overlap(words(a), words(b)) +
    0.1 * overlap(inputs(a), inputs(b)) +
    (a.method === b.method ? 0.1 : 0)
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  const shared = [...a].filter((x) => b.has(x)).length;
  return shared / (a.size + b.size - shared);
}

const label = (ref: OperationRef) => `${ref.method.toUpperCase()} ${ref.path}`;

function describe(old: OperationRef, fresh: OperationRef): HealRow {
  const before = Object.keys(inputSchema(old).properties ?? {});
  const after = Object.keys(inputSchema(fresh).properties ?? {});
  const added = after.filter((n) => !before.includes(n));
  const removed = before.filter((n) => !after.includes(n));
  const fields = diff(outputSchema(old) ?? {}, outputSchema(fresh) ?? {});
  return {
    operationId: old.id,
    result: label(old) === label(fresh) ? 'reshaped' : 'moved',
    from: label(old),
    to: label(fresh),
    ...((added.length || removed.length) && { arguments: { added, removed } }),
    ...(fields.length && { fields }),
  };
}

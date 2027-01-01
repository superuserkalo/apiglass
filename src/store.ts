import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { type OperationRef, operations } from './operation.ts';
import type { Change } from './schema.ts';
import { ApiglassError, type Args, type Spec } from './types.ts';

/**
 * ~/.apiglass/
 *   apis/<name>/openapi.json   the spec: safe to read, edit, commit and share
 *   apis/<name>/policy.json    what you have allowed; never part of the spec
 *   apis/<name>/state.json     sample arguments and drift seen so far
 *   vault/<name>               encrypted credentials
 *   profiles/<name>/           browser profile that keeps you signed in
 */
export const home = () => process.env.APIGLASS_HOME ?? join(homedir(), '.apiglass');

export interface Policy {
  /** Write operations that may run without asking. `*` allows all. */
  allow: string[];
  /** Hash of the local commands and UI steps you reviewed. */
  trusted?: string;
}

export interface State {
  probes: Record<string, Args>;
  drift: Record<string, { at: string; changes: Change[]; error?: string }>;
}

const NAME = /^[a-z][a-z0-9_]{0,40}$/i;

export function assertName(name: string): string {
  if (!NAME.test(name)) {
    throw new ApiglassError('invalid_args', `"${name}" cannot be used as a name.`, {
      hint: 'Use letters, digits and underscores, starting with a letter. Agents call it as a variable.',
    });
  }
  return name;
}

const apiDir = (name: string) => join(home(), 'apis', assertName(name));
export const specPath = (name: string) => join(apiDir(name), 'openapi.json');
export const profileDir = (name: string) => join(home(), 'profiles', assertName(name));

export async function writePrivate(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, path);
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ApiglassError('unavailable', `Could not read ${path}: ${(error as Error).message}`);
  }
}

export async function listApis(): Promise<string[]> {
  try {
    const entries = await readdir(join(home(), 'apis'), { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && existsSync(join(home(), 'apis', e.name, 'openapi.json')))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The name as it is stored. macOS and Windows see "Shop" and "shop" as one folder, so to us they are one
 * API too. Otherwise a second spelling would inherit the permissions of the first.
 */
export async function storedName(name: string): Promise<string> {
  return (await listApis()).find((known) => known.toLowerCase() === name.toLowerCase()) ?? name;
}

/** Only under its exact name. macOS would also open "shop" as "Shop", but the login is bound to "shop". */
export async function loadSpec(name: string): Promise<Spec> {
  const spec = await readJson<Spec>(join(apiDir(name), 'openapi.json'));
  const known = await listApis();
  if (spec && known.includes(name)) return spec;
  throw new ApiglassError('unknown_operation', `There is no API called "${name}".`, {
    hint: known.length
      ? `Known APIs: ${known.join(', ')}.`
      : 'Add one with: apiglass add <url, .har, recipe or OpenAPI file>',
  });
}

export async function saveSpec(name: string, spec: Spec): Promise<string> {
  const path = specPath(name);
  if (existsSync(path)) await writePrivate(join(apiDir(name), 'openapi.previous.json'), await readFile(path));
  await writePrivate(path, `${JSON.stringify(spec, null, 2)}\n`);
  return path;
}

export const loadPolicy = async (name: string): Promise<Policy> =>
  (await readJson<Policy>(join(apiDir(name), 'policy.json'))) ?? { allow: [] };
export const savePolicy = (name: string, policy: Policy) =>
  writePrivate(join(apiDir(name), 'policy.json'), `${JSON.stringify(policy, null, 2)}\n`);

export const loadState = async (name: string): Promise<State> => ({
  probes: {},
  drift: {},
  ...(await readJson<Partial<State>>(join(apiDir(name), 'state.json'))),
});
export const saveState = (name: string, state: State) =>
  writePrivate(join(apiDir(name), 'state.json'), `${JSON.stringify(state, null, 2)}\n`);

export async function removeApi(name: string): Promise<void> {
  await loadSpec(name);
  await forget(name, { profile: true });
  await rm(apiDir(name), { recursive: true, force: true });
}

/** Drop everything that was saved about an API, except the spec itself. */
export async function forget(name: string, { profile = false } = {}): Promise<void> {
  await rm(join(apiDir(name), 'policy.json'), { force: true });
  await rm(join(apiDir(name), 'state.json'), { force: true });
  await rm(join(home(), 'vault', name), { force: true });
  if (profile) await rm(profileDir(name), { recursive: true, force: true });
}

export function findOperation(spec: Spec, api: string, id: string): OperationRef {
  const all = operations(spec);
  const found = all.find((ref) => ref.id === id);
  if (found) return found;
  const close = all.filter((ref) => ref.id.toLowerCase().includes(id.toLowerCase().slice(0, 5))).slice(0, 5);
  throw new ApiglassError('unknown_operation', `${api} has no operation called "${id}".`, {
    hint: `Try: ${(close.length ? close : all.slice(0, 5)).map((ref) => ref.id).join(', ')}.`,
  });
}

/** Fingerprint of everything in a spec that would run on this computer. */
export function localCodeHash(spec: Spec): string | undefined {
  const local = operations(spec)
    .filter((ref) => ref.operation['x-apiglass'].transport !== 'http')
    .map((ref) => [ref.id, ref.method, ref.operation.parameters, ref.operation['x-apiglass']]);
  if (!local.length) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([spec['x-apiglass'].app, local]))
    .digest('hex');
}

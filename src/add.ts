/** `apiglass add`: work out what the source is, compile it, and store the parts where they belong. */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { credentialsFrom, type RecordOptions, recordTraffic } from './browser.ts';
import { type CompileResult, compile, site } from './compile.ts';
import { mergeSpecs } from './edit.ts';
import { parseHar } from './har.ts';
import { operations } from './operation.ts';
import { parseDocument } from './recipe.ts';
import {
  assertName,
  forget,
  listApis,
  loadSpec,
  loadState,
  localCodeHash,
  saveSpec,
  saveState,
  specPath,
  storedName,
} from './store.ts';
import { ApiglassError, type Args, type Secrets, type Spec } from './types.ts';
import { empty, loadSecrets, mergeSecrets, saveSecrets } from './vault.ts';

export interface AddOptions extends Pick<RecordOptions, 'headless' | 'done' | 'onProgress'> {
  name?: string;
  includeHosts?: string[];
  /** Overwrite an API of the same name that came from somewhere else. */
  replace?: boolean;
}

export interface Added {
  name: string;
  spec: Spec;
  path: string;
  added: number;
  secrets: Secrets;
  stats?: CompileResult['stats'];
  /** Set when the spec would run commands or drive windows on this computer. */
  localCode: boolean;
}

export async function add(source: string, options: AddOptions = {}): Promise<Added> {
  const isUrl = /^https?:\/\//i.test(source);
  if (isUrl && /\.(json|ya?ml)$/i.test(new URL(source).pathname)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new ApiglassError('network', `${source} answered HTTP ${response.status}.`);
    return store(
      nameFrom(options.name, new URL(source).hostname),
      parseDocument(await response.text(), source),
      options.replace,
    );
  }
  if (isUrl) {
    const name = await storedName(nameFrom(options.name, new URL(source).hostname));
    const existing = (await listApis()).includes(name) ? await loadSpec(name) : undefined;
    // Say so before somebody spends ten minutes on a recording that cannot be saved.
    if (existing && isSameSite(existing, siteSpec(source))) await loadSecrets(name);
    else if (existing && !options.replace) throw alreadyThere(name);
    const recording = await recordTraffic(name, { url: source, ...options });
    const result = compile(recording.exchanges, {
      name,
      source: 'browser',
      start: source,
      includeHosts: options.includeHosts,
    });
    // The browser's own cookie jar is complete. Recorded headers only show names and values.
    const fromBrowser = credentialsFrom(result.spec, recording);
    result.secrets = { ...mergeSecrets(result.secrets, fromBrowser), cookies: fromBrowser.cookies };
    return store(name, result, options.replace);
  }
  if (!existsSync(source)) {
    throw new ApiglassError('invalid_args', `${source} does not exist.`, {
      hint: 'Give a URL starting with https://, a .har file, a recipe or an OpenAPI file.',
    });
  }
  const text = await readFile(source, 'utf8');
  if (extname(source).toLowerCase() === '.har') {
    const exchanges = parseHar(text);
    const host = exchanges
      .map((e) => e.page ?? e.url)
      .filter((u) => /^https?:/.test(u))
      .map((u) => new URL(u).hostname)[0];
    const name = nameFrom(options.name, host ?? basename(source, '.har'));
    return store(
      name,
      compile(exchanges, { name, source: 'har', includeHosts: options.includeHosts }),
      options.replace,
    );
  }
  const imported = parseDocument(text);
  return store(
    nameFrom(options.name ?? imported.name, basename(source, extname(source))),
    imported,
    options.replace,
  );
}

function nameFrom(given: string | undefined, fallback: string): string {
  if (given) return assertName(given);
  const label =
    fallback.includes('.') && !/^[\d.]+$/.test(fallback) ? site(fallback).split('.')[0]! : fallback;
  const clean = label.replace(/[^A-Za-z0-9]+/g, '_').replace(/^[^A-Za-z]+/, '');
  return assertName(clean || 'site');
}

async function store(
  wanted: string,
  result: { spec: Spec; probes: Record<string, Args>; secrets?: Secrets; stats?: CompileResult['stats'] },
  replace = false,
): Promise<Added> {
  const name = await storedName(wanted);
  if (!operations(result.spec).length) {
    const skipped = Object.keys(result.stats?.skippedHosts ?? {});
    throw new ApiglassError('unavailable', 'No API calls were found in this recording.', {
      hint: skipped.length
        ? `Data came from other hosts. Add them with: ${skipped
            .slice(0, 3)
            .map((h) => `--include-host ${h}`)
            .join(' ')}`
        : 'Open the pages that show the data you want while recording. If the site builds its pages on the server, there is no API to find.',
    });
  }
  let { spec } = result;
  let added = operations(spec).length;
  let names = new Map<string, string>();
  const existing = (await listApis()).includes(name) ? await loadSpec(name) : undefined;
  let saved = empty();
  if (!existing || isSameSite(existing, spec)) {
    // Read before anything is written. If it fails, everything stays as it was.
    saved = await loadSecrets(name);
  }
  if (existing && isSameSite(existing, spec)) {
    ({ spec, names, added } = mergeSpecs(existing, spec));
  } else if (existing && !replace) {
    throw alreadyThere(name);
  } else if (existing) {
    // Permissions, logins and samples of the old one say nothing about this one. A browser recording was
    // just made in the profile, so that is kept.
    await forget(name, { profile: spec['x-apiglass'].source !== 'browser' });
  }
  const secrets = result.secrets ?? empty();
  const path = await saveSpec(name, spec);
  await saveSecrets(name, mergeSecrets(saved, secrets));
  const state = await loadState(name);
  const probes = Object.fromEntries(
    Object.entries(result.probes).map(([id, args]) => [names.get(id) ?? id, args]),
  );
  await saveState(name, { ...state, probes: { ...state.probes, ...probes } });
  return { name, spec, path, added, secrets, stats: result.stats, localCode: !!localCodeHash(spec) };
}

/** Two recordings of one site belong together. Anything else replaces what was there. */
function isSameSite(a: Spec, b: Spec): boolean {
  const recorded = (spec: Spec) => ['browser', 'har'].includes(spec['x-apiglass'].source);
  const host = (spec: Spec) => spec.servers?.[0] && site(new URL(spec.servers[0].url).hostname);
  return recorded(a) && recorded(b) && host(a) === host(b);
}

const siteSpec = (url: string) =>
  ({ servers: [{ url }], 'x-apiglass': { source: 'browser' } }) as unknown as Spec;

/** Replacing deletes a login that only the user can bring back, so it never happens by accident. */
const alreadyThere = (name: string) =>
  new ApiglassError('invalid_args', `There is already an API called "${name}", from another source.`, {
    hint: `To change or add an operation, edit ${specPath(name)}. To keep both, choose another --name. To replace it, with its saved login and permissions, add --replace.`,
  });

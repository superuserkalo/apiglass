#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { add } from './add.ts';
import { credentialsFrom, recordTraffic } from './browser.ts';
import { check, heal } from './drift.ts';
import { parseHar } from './har.ts';
import { effectOf, inputSchema, type OperationRef, operations } from './operation.ts';
import { call, isAllowed, type WriteRequest } from './runtime.ts';
import { runScript } from './sandbox.ts';
import {
  findOperation,
  home,
  listApis,
  loadPolicy,
  loadSpec,
  loadState,
  localCodeHash,
  removeApi,
  savePolicy,
} from './store.ts';
import { ApiglassError, type Args, type ErrorKind, type Spec, type UiStep } from './types.ts';
import { declarations } from './typescript.ts';
import { inspectApp, type UiNode } from './ui.ts';
import { keyLocation, loadSecrets, mergeSecrets, saveSecrets } from './vault.ts';
import { version } from './version.ts';

const HELP = `apiglass ${version()}
Turn websites and desktop software into typed APIs your agents can call.

Add an API
  add <url>                   Open a browser, record while you use the site, compile the traffic
  add <file>                  Compile a .har recording, a desktop recipe or an OpenAPI file
      --name <name>           Name to use in code. Taken from the source if left out
      --headless              Load the page once without a window instead of browsing by hand
      --include-host <host>   Also keep calls to this host. Can be repeated
  inspect <app>               Show the controls in an open desktop window, for writing a recipe
      --values                Include what the controls contain

Use it
  ls [api]                    List APIs, or the operations of one
  types <api>                 Print TypeScript declarations
  spec <api>                  Print the OpenAPI document
  call <api> <operation>      Make one call and print JSON. Arguments: --name value, or --data '{...}'
      --allow-write           Let this one call change something
  run <file | ->              Run a script that can use every API. The same sandbox agents get
  mcp                         Start the MCP gateway on stdio
  serve                       Start the local proxy and the MCP gateway on HTTP
      --port <n> --host <ip>

Keep it working
  check [api]                 Run the read operations again and compare shapes
  heal <api>                  Find operations that moved, and repair the spec
      --har <file>            Use this recording instead of opening the site
  login <api>                 Open a browser to sign in again
  secret <api> <name>         Save a header, key or password. Read from a prompt or stdin

Decide what is allowed
  allow <api> <operation...>  Let write operations run without asking. '*' allows all
  deny <api> <operation...>   Ask again
  trust <api>                 Review and approve the local commands in a recipe
  rm <api>                    Delete an API with its credentials and browser profile
  doctor                      Check this computer's setup

Add --json to ls, check, heal and doctor for machine-readable output.
Files are in ${home()}. Docs: https://apiglass.vercel.app/docs
`;

const EXIT: Partial<Record<ErrorKind, number>> = {
  invalid_args: 2,
  unknown_operation: 2,
  write_blocked: 3,
  untrusted: 3,
  auth_expired: 3,
  human_needed: 3,
  drift: 4,
};

const print = (text: string) => process.stdout.write(`${text}\n`);
const note = (text: string) => process.stderr.write(`${text}\n`);
const printJson = (value: unknown) => print(JSON.stringify(value, null, process.stdout.isTTY ? 2 : 0));
const usage = (message: string) => new ApiglassError('invalid_args', message, { hint: 'Run: apiglass help' });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function readSecret(prompt: string): Promise<string> {
  const { stdin } = process;
  if (!stdin.isTTY) return (await text(stdin)).replace(/\r?\n$/, '');
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  let value = '';
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return value;
        if (char === '\u0003') throw new ApiglassError('invalid_args', 'Cancelled.');
        value = char === '\u007f' ? value.slice(0, -1) : value + char;
      }
    }
    return value;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write('\n');
  }
}

async function text(stream: AsyncIterable<unknown>): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk;
  return out;
}

/** Print rows with aligned columns. */
function table(rows: string[][]) {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => r[i]?.length ?? 0))) ?? [];
  for (const row of rows)
    print(
      `  ${row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]!) : cell)).join('  ')}`.trimEnd(),
    );
}

const where = (ref: OperationRef) => {
  const { transport } = ref.operation['x-apiglass'];
  return transport === 'http'
    ? `${ref.method.toUpperCase().padEnd(6)} ${ref.path}`
    : transport === 'exec'
      ? 'command'
      : 'window';
};

function operationRows(spec: Spec, allow: string[]) {
  return operations(spec).map((ref) => [
    ref.id,
    where(ref),
    effectOf(ref) === 'read' ? '' : isAllowed(allow, ref.id) ? 'write, allowed' : 'write, asks first',
  ]);
}

/** Everything a recipe would do on this computer, in words. */
function describeLocal(spec: Spec): string {
  const step = (s: UiStep) =>
    Object.entries(s)
      .map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' ');
  return operations(spec)
    .filter((ref) => ref.operation['x-apiglass'].transport !== 'http')
    .map((ref) => {
      const { exec, ui } = ref.operation['x-apiglass'];
      if (exec) return `  ${ref.id}\n    runs: ${[exec.command, ...(exec.args ?? [])].join(' ')}`;
      const app = spec['x-apiglass'].app;
      return `  ${ref.id}\n    in ${app?.mac ?? app?.windows?.exe ?? app?.windows?.title}:\n${(ui?.steps ?? []).map((s) => `      ${step(s)}`).join('\n')}`;
    })
    .join('\n');
}

async function trust(api: string, yes: boolean) {
  const spec = await loadSpec(api);
  const hash = localCodeHash(spec);
  if (!hash) return note(`${api} does not run anything on this computer.`);
  note(`${api} will do this on your computer:\n\n${describeLocal(spec)}\n`);
  if (!yes && !(await confirm('Allow it?'))) {
    throw new ApiglassError('untrusted', 'Not approved, so nothing will run.', {
      hint: `Review it later with: apiglass trust ${api}`,
    });
  }
  await savePolicy(api, { ...(await loadPolicy(api)), trusted: hash });
  note(`Approved. If the recipe changes, you will be asked again.`);
}

const approve = async (request: WriteRequest) =>
  confirm(
    `${request.api}.${request.operationId} can change something.\n${JSON.stringify(request.args, null, 2)}\nRun it?`,
  );

const commands: Record<string, (argv: string[]) => Promise<unknown>> = {
  async add(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        headless: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        'include-host': { type: 'string', multiple: true },
      },
    });
    const [source] = positionals;
    if (!source) throw usage('Say what to add: a URL, a .har file, a recipe or an OpenAPI file.');
    const interactive = /^https?:/.test(source) && !values.headless && !/\.(json|ya?ml)$/i.test(source);
    let done: Promise<void> | undefined;
    let rl: ReturnType<typeof createInterface> | undefined;
    if (interactive) {
      note(
        'A browser window is opening. Sign in if you need to, then use the pages that show the data you want.',
      );
      note(
        process.stdin.isTTY
          ? 'When you are finished, close the window or press Enter here.'
          : 'Close the window when you are finished.',
      );
      if (process.stdin.isTTY) {
        rl = createInterface({ input: process.stdin });
        done = new Promise((resolve) => rl!.once('line', () => resolve()));
      }
    }
    const result = await add(source, {
      name: values.name,
      headless: values.headless,
      includeHosts: values['include-host'],
      done,
      onProgress: (n) => process.stderr.isTTY && process.stderr.write(`\r${plural(n, 'request')} recorded`),
    }).finally(() => rl?.close());
    if (interactive && process.stderr.isTTY) note('');

    const all = operations(result.spec);
    print(
      `${result.name}: ${plural(all.length, 'operation')}${result.added < all.length ? `, ${result.added} new` : ''}\n`,
    );
    const { allow } = await loadPolicy(result.name);
    table(operationRows(result.spec, allow).slice(0, 40));
    if (all.length > 40) print(`  and ${all.length - 40} more: apiglass ls ${result.name}`);
    const headers = Object.values(result.secrets.headers).flatMap((h) => Object.keys(h)).length;
    const saved =
      result.secrets.cookies.length +
      headers +
      Object.values(result.secrets.values).flatMap((v) => Object.keys(v)).length;
    print('');
    if (saved) print(`${plural(saved, 'credential')} encrypted in your vault. None are in the spec.`);
    const skipped = Object.entries(result.stats?.skippedHosts ?? {});
    if (skipped.length)
      print(
        `Left out calls to other hosts: ${skipped.map(([h, n]) => `${h} (${n})`).join(', ')}. Keep one with --include-host.`,
      );
    print(`Spec: ${result.path}`);
    if (result.localCode) {
      print('');
      await trust(result.name, !!values.yes);
    }
  },

  async ls(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: 'boolean' } },
    });
    const [api] = positionals;
    if (api) {
      const spec = await loadSpec(api);
      const { allow } = await loadPolicy(api);
      if (values.json) {
        return printJson(
          operations(spec).map((ref) => ({
            operationId: ref.id,
            summary: ref.operation.summary,
            method: ref.method,
            path: ref.path,
            transport: ref.operation['x-apiglass'].transport,
            effect: effectOf(ref),
            allowed: effectOf(ref) === 'read' || isAllowed(allow, ref.id),
          })),
        );
      }
      return table(operationRows(spec, allow));
    }
    const rows = await Promise.all(
      (await listApis()).map(async (name) => {
        const spec = await loadSpec(name);
        const { drift } = await loadState(name);
        return {
          name,
          title: spec.info.title,
          operations: operations(spec).length,
          drifted: Object.keys(drift).length,
        };
      }),
    );
    if (values.json) return printJson(rows);
    if (!rows.length) return print('Nothing here yet. Start with: apiglass add <url>');
    table(
      rows.map((r) => [
        r.name,
        plural(r.operations, 'operation'),
        r.drifted ? `${r.drifted} changed, run: apiglass heal ${r.name}` : '',
      ]),
    );
  },

  async types([api]) {
    const names = api ? [api] : await listApis();
    for (const name of names) print(declarations(name, await loadSpec(name)));
  },

  async spec([api]) {
    if (!api) throw usage('Say which API.');
    print(JSON.stringify(await loadSpec(api), null, 2));
  },

  async call([api, operationId, ...rest]) {
    if (!api || !operationId) throw usage('Use: apiglass call <api> <operation> [--name value]');
    const spec = await loadSpec(api);
    const ref = findOperation(spec, api, operationId);
    const args: Args = {};
    let allowWrite = false;
    for (let i = 0; i < rest.length; i++) {
      const [, flag, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(rest[i]!) ?? [];
      if (!flag) throw usage(`Did not expect "${rest[i]}". Arguments look like --name value.`);
      if (flag === 'allow-write') {
        allowWrite = true;
        continue;
      }
      const value = inline ?? rest[++i];
      if (value === undefined) throw usage(`--${flag} needs a value.`);
      if (flag === 'data')
        Object.assign(args, parseJson(value === '-' ? await text(process.stdin) : value, '--data'));
      else args[flag] = /^[[{]/.test(value) && !isString(ref, flag) ? parseJson(value, `--${flag}`) : value;
    }
    const result = await call(api, operationId, args, { approve: allowWrite ? () => true : approve });
    printJson(result.data);
    for (const change of result.drift ?? [])
      note(`changed since it was recorded: ${change.path} ${change.detail}`);
  },

  async run([file]) {
    if (!file) throw usage('Say which script to run, or - for stdin.');
    const code = file === '-' ? await text(process.stdin) : await readFile(file, 'utf8');
    const { result, logs } = await runScript(code, {
      apis: await listApis(),
      maxOutput: 10_000_000,
      call: async (api, operationId, args) => (await call(api, operationId, args, { approve })).data,
    });
    logs.forEach(note);
    printJson(result ?? null);
  },

  async mcp() {
    const { serveMcpStdio } = await import('./mcp.ts');
    const handle = serveMcpStdio();
    process.on('SIGINT', () => void handle.close().then(() => process.exit(0)));
  },

  async serve(argv) {
    const { values } = parseArgs({
      args: argv,
      options: { port: { type: 'string' }, host: { type: 'string' } },
    });
    const { serve } = await import('./serve.ts');
    const { url, token } = await serve({
      host: values.host,
      token: process.env.APIGLASS_TOKEN,
      ...(values.port && { port: Number(values.port) }),
    });
    note(`Proxy  ${url}/<api>/...\nSpecs  ${url}/<api>/openapi.json\nMCP    ${url}/mcp`);
    if (!process.env.APIGLASS_TOKEN)
      note(`Token  ${token}\n\nSet APIGLASS_TOKEN to keep the same token next time.`);
  },

  async check(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: 'boolean' } },
    });
    const names = positionals.length ? positionals : await listApis();
    const report = Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await check(name)] as const)),
    );
    if (values.json) printJson(report);
    else {
      for (const [name, rows] of Object.entries(report)) {
        print(name);
        table(
          rows.map((r) => [
            r.operationId,
            r.status.replace('_', ' '),
            r.changes?.map((c) => `${c.path} ${c.detail}`).join('; ') ?? r.reason ?? '',
          ]),
        );
      }
    }
    const statuses = Object.values(report)
      .flat()
      .map((r) => r.status);
    if (statuses.some((s) => s === 'broken' || s === 'changed')) process.exitCode = 4;
    else if (statuses.includes('needs_login')) process.exitCode = 3;
  },

  async heal(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: 'boolean' }, har: { type: 'string' } },
    });
    const [api, ...only] = positionals;
    if (!api) throw usage('Say which API to repair.');
    const rows = await heal(api, {
      ...(values.har && { exchanges: parseHar(await readFile(values.har, 'utf8')) }),
      ...(only.length && { operations: only }),
    });
    if (rows.some((r) => r.result === 'not_found')) process.exitCode = 4;
    if (values.json) return printJson(rows);
    if (!rows.length) return print('Everything still matches. Nothing to repair.');
    for (const row of rows) {
      print(`${row.operationId}: ${row.result.replace('_', ' ')}`);
      if (row.result === 'moved') print(`  ${row.from}\n  ${row.to}`);
      if (row.arguments?.added.length) print(`  new arguments: ${row.arguments.added.join(', ')}`);
      if (row.arguments?.removed.length) print(`  arguments gone: ${row.arguments.removed.join(', ')}`);
      for (const field of row.fields ?? []) print(`  ${field.path}: ${field.detail}`);
      if (row.reason) print(`  ${row.reason}`);
    }
  },

  async login([api]) {
    if (!api) throw usage('Say which API to sign in to.');
    const spec = await loadSpec(api);
    const url = spec['x-apiglass'].start ?? spec.servers?.[0]?.url;
    if (!url)
      throw new ApiglassError('unavailable', `${api} is not a website, so there is nothing to sign in to.`);
    note('Sign in, open a page that shows your data, then close the window.');
    const recording = await recordTraffic(api, { url });
    const fresh = credentialsFrom(spec, recording);
    await saveSecrets(api, mergeSecrets(await loadSecrets(api), fresh));
    note(
      `Saved. ${plural(fresh.cookies.length, 'cookie')} and ${plural(Object.values(fresh.headers).flatMap(Object.keys).length, 'header')} encrypted.`,
    );
  },

  async secret([api, name]) {
    if (!api || !name) throw usage('Use: apiglass secret <api> <name>');
    const spec = await loadSpec(api);
    const value = await readSecret(`Value for ${name} (hidden): `);
    if (!value) throw new ApiglassError('invalid_args', 'The value is empty, so nothing was saved.');
    const secrets = await loadSecrets(api);
    const http = operations(spec).filter((ref) => ref.operation['x-apiglass'].transport === 'http');
    if (!http.length) {
      secrets.values.local = { ...secrets.values.local, [name]: value };
    } else {
      const bound = http.some((ref) =>
        ref.operation['x-apiglass'].binds?.some((b) => 'secret' in b.from && b.from.secret === name),
      );
      const target = bound ? secrets.values : secrets.headers;
      for (const url of new Set(
        [...(spec.servers ?? []), ...http.flatMap((ref) => ref.operation.servers ?? [])].map((s) => s.url),
      )) {
        const { origin } = new URL(url);
        target[origin] = { ...target[origin], [bound ? name : name.toLowerCase()]: value };
      }
    }
    await saveSecrets(api, secrets);
    note(`Saved ${name} for ${api}.`);
  },

  async allow([api, ...ids]) {
    if (!api || !ids.length) throw usage('Use: apiglass allow <api> <operation...>');
    const spec = await loadSpec(api);
    for (const id of ids) if (id !== '*') findOperation(spec, api, id);
    const policy = await loadPolicy(api);
    await savePolicy(api, { ...policy, allow: [...new Set([...policy.allow, ...ids])] });
    note(
      `${api} may now run ${ids.includes('*') ? 'every write operation' : ids.join(', ')} without asking.`,
    );
  },

  async deny([api, ...ids]) {
    if (!api || !ids.length) throw usage('Use: apiglass deny <api> <operation...>');
    const policy = await loadPolicy(api);
    await savePolicy(api, {
      ...policy,
      allow: ids.includes('*') ? [] : policy.allow.filter((id) => !ids.includes(id)),
    });
    note(`${api} will ask first again.`);
  },

  async trust(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { yes: { type: 'boolean', short: 'y' } },
    });
    if (!positionals[0]) throw usage('Say which API to review.');
    await trust(positionals[0], !!values.yes);
  },

  async inspect(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: 'boolean' }, values: { type: 'boolean' }, depth: { type: 'string' } },
    });
    const [app] = positionals;
    if (!app) throw usage('Say which program, by the name of its app (macOS) or its window title (Windows).');
    const nodes = await inspectApp(
      { mac: app, windows: { title: app } },
      { values: values.values, ...(values.depth && { depth: Number(values.depth) }) },
    );
    if (values.json) return printJson(nodes);
    const walk = (node: UiNode, level: number) => {
      const parts = [
        node.role,
        node.name && `name="${node.name}"`,
        node.id && `id="${node.id}"`,
        node.value !== undefined && `value="${node.value.slice(0, 80)}"`,
      ];
      if (node.name || node.id || node.value !== undefined || !node.children)
        print('  '.repeat(level) + parts.filter(Boolean).join(' '));
      for (const child of node.children ?? []) walk(child, level + 1);
    };
    for (const node of nodes) walk(node, 0);
  },

  async rm(argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { yes: { type: 'boolean', short: 'y' } },
    });
    const [api] = positionals;
    if (!api) throw usage('Say which API to delete.');
    await loadSpec(api);
    if (!values.yes && !(await confirm(`Delete ${api}, its saved login and its browser profile?`)))
      return note('Kept.');
    await removeApi(api);
    note(`Deleted ${api}.`);
  },

  async doctor(argv) {
    const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } });
    const rows: { check: string; ok: boolean; detail: string }[] = [];
    rows.push({ check: 'Node.js', ok: true, detail: process.version });
    const where = await keyLocation();
    rows.push({
      check: 'Vault key',
      ok: where === 'keychain',
      detail: where === 'keychain' ? 'in the system keychain' : 'in a private file, not in a keychain',
    });
    rows.push(
      await import('playwright-core').then(
        () => ({ check: 'Browser control', ok: true, detail: 'playwright-core is installed' }),
        () => ({
          check: 'Browser control',
          ok: false,
          detail: 'missing. Run: npm install -g playwright-core',
        }),
      ),
    );
    if (process.platform === 'darwin') {
      rows.push(
        await inspectApp({ mac: 'Finder' }, { depth: 0 }).then(
          () => ({ check: 'Desktop control', ok: true, detail: 'Accessibility permission is granted' }),
          (e: ApiglassError) => ({ check: 'Desktop control', ok: false, detail: e.hint ?? e.message }),
        ),
      );
    } else {
      const ok = process.platform === 'win32';
      rows.push({
        check: 'Desktop control',
        ok,
        detail: ok ? 'UI Automation is built in' : 'command-line programs only on this system',
      });
    }
    if (values.json) return printJson(rows);
    table(rows.map((r) => [r.ok ? 'ok' : 'note', r.check, r.detail]));
  },

  async help() {
    print(HELP.trimEnd());
  },
};

const isString = (ref: OperationRef, name: string) => inputSchema(ref).properties?.[name]?.type === 'string';

function parseJson(value: string, label: string) {
  try {
    return JSON.parse(value);
  } catch {
    throw usage(`${label} is not valid JSON.`);
  }
}

async function main() {
  const [name = 'help', ...argv] = process.argv.slice(2);
  if (name === '--version' || name === '-v') return print(version());
  if (name === '--help' || name === '-h' || argv.includes('--help')) return print(HELP.trimEnd());
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) throw usage(`There is no command "${name}".`);
  await command(argv);
}

main().catch((error) => {
  const known =
    error instanceof ApiglassError
      ? error
      : String(error?.code).startsWith('ERR_PARSE_ARGS')
        ? usage(error.message)
        : undefined;
  if (!known) {
    console.error(error);
    process.exit(1);
  }
  // People get sentences. Scripts and agents get JSON.
  if (process.stderr.isTTY)
    note(
      `${known.message}${known.hint ? `\n${known.hint}` : ''}${known.details ? `\n${typeof known.details === 'string' ? known.details : JSON.stringify(known.details)}` : ''}`,
    );
  else note(JSON.stringify(known));
  process.exitCode = EXIT[known.kind] ?? 1;
});

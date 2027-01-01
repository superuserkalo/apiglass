/** Run programs that have a command line, and turn what they print into data. No shell is involved. */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OperationRef } from './operation.ts';
import { ApiglassError, type Args, type OutputSpec, type Secrets } from './types.ts';

/** Replace `{name}` with an argument, `{$secret.NAME}` with a saved credential, `{$tmp}` with a scratch folder. */
export function fill(template: string, args: Args, secrets: Secrets, tmp = ''): string {
  return template.replace(/\{(\$?[\w.]+)\}/g, (whole, key: string) => {
    if (key === '$tmp') return tmp;
    if (key.startsWith('$secret.')) {
      const name = key.slice('$secret.'.length);
      const value = secrets.values.local?.[name];
      if (value === undefined) {
        throw new ApiglassError('human_needed', `The credential ${name} has not been saved.`, {
          hint: `Ask the user to run: apiglass secret <api> ${name}`,
        });
      }
      return value;
    }
    if (key.startsWith('$')) return whole;
    const value = args[key];
    return value === undefined ? '' : String(value);
  });
}

/** `--year={year}` with no year is dropped, and so is the flag before a lone `{year}`. */
export function buildArgv(templates: string[], args: Args, secrets: Secrets, tmp: string): string[] {
  const argv: string[] = [];
  for (const template of templates) {
    const names = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    if (names.length && names.every((n) => args[n] === undefined)) {
      if (template === `{${names[0]}}` && argv.at(-1)?.startsWith('-')) argv.pop();
      continue;
    }
    const value = fill(template, args, secrets, tmp);
    // A value must not be able to turn itself into an option.
    if (names.length && /^\{/.test(template) && /^-./.test(value) && !/^-\d/.test(value)) {
      throw new ApiglassError('invalid_args', `The value for ${names[0]} may not start with a dash.`);
    }
    argv.push(value);
  }
  return argv;
}

export async function runExec(
  ref: OperationRef,
  args: Args,
  secrets: Secrets,
  timeoutMs?: number,
): Promise<unknown> {
  const recipe = ref.operation['x-apiglass'].exec;
  if (!recipe) throw new ApiglassError('unavailable', `${ref.id} has no command in its spec.`);
  const tmp = await mkdtemp(join(tmpdir(), 'apiglass-'));
  try {
    const argv = buildArgv(recipe.args ?? [], args, secrets, tmp);
    const env = { ...process.env };
    for (const [name, value] of Object.entries(recipe.env ?? {})) env[name] = fill(value, args, secrets, tmp);
    const limit = timeoutMs ?? recipe.timeoutMs ?? 60_000;
    const { code, stdout, stderr } = await run(recipe.command, argv, {
      cwd: recipe.cwd,
      env,
      stdin: recipe.stdin === undefined ? undefined : fill(recipe.stdin, args, secrets, tmp),
      limit,
    });
    const text = (bytes: Uint8Array) => new TextDecoder(recipe.encoding ?? 'utf-8').decode(bytes);
    if (code !== 0) {
      throw new ApiglassError('upstream', `${recipe.command} exited with code ${code}.`, {
        details: (text(stderr) || text(stdout)).slice(0, 500),
      });
    }
    return await parseOutput(recipe.output ?? 'text', text(stdout), async (path) =>
      text(await readFile(fill(path, args, secrets, tmp))),
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  limit: number;
}

export function run(command: string, argv: string[], options: RunOptions) {
  return new Promise<{ code: number | null; stdout: Buffer; stderr: Buffer }>((resolve, reject) => {
    const child = spawn(command, argv, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new ApiglassError(
          'timeout',
          `${command} did not finish within ${Math.round(options.limit / 1000)} seconds.`,
        ),
      );
    }, options.limit);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      reject(
        new ApiglassError(
          'unavailable',
          missing ? `${command} is not installed, or not on PATH.` : error.message,
        ),
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.stdin ?? '');
  });
}

export async function parseOutput(
  spec: OutputSpec,
  text: string,
  readOutput: (path: string) => Promise<string> = async () => '',
): Promise<unknown> {
  if (typeof spec === 'object' && 'file' in spec) {
    return parseOutput(spec.as ?? 'text', await readOutput(spec.file));
  }
  const rows = () => text.split(/\r?\n/).filter((line) => line.trim());
  if (spec === 'text') return text.trimEnd();
  if (spec === 'lines') return rows();
  if (spec === 'json') {
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiglassError('drift', 'The program did not print valid JSON.', {
        details: text.slice(0, 300),
      });
    }
  }
  if (spec === 'csv') return parseCsv(text);
  if ('regex' in spec) {
    const re = new RegExp(spec.regex, 'gm');
    return [...text.matchAll(re)].map((m) => (m.groups ? { ...m.groups } : (m[1] ?? m[0])));
  }
  const columns = Object.entries(spec.fixed);
  return rows()
    .slice(spec.skip ?? 0)
    .map((line) =>
      Object.fromEntries(columns.map(([name, [from, to]]) => [name, line.slice(from, to).trim()])),
    );
}

/** RFC 4180, with the delimiter worked out from the header line. */
export function parseCsv(text: string): Record<string, string>[] {
  const input = text.replace(/^\uFEFF/, '');
  const header = input.split(/\r?\n/, 1)[0] ?? '';
  const count = (d: string) => header.split(d).length;
  const delimiter = [',', ';', '\t', '|'].sort((a, b) => count(b) - count(a))[0]!;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field || row.length) rows.push([...row, field.replace(/\r$/, '')]);
  const [names = [], ...data] = rows.filter((r) => r.some((cell) => cell.trim()));
  return data.map((cells) => Object.fromEntries(names.map((name, i) => [name.trim(), cells[i] ?? ''])));
}

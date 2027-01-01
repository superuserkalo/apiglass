/**
 * Code Mode. The model writes one script; it runs in QuickJS compiled to WebAssembly.
 *
 * The script can see the APIs it was given and nothing else: no filesystem, network, process,
 * environment or credentials. Calls leave the sandbox as (api, operation, JSON) and come back as JSON.
 */
import * as nodeModule from 'node:module';
import { newQuickJSWASMModule, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten';
import { ApiglassError, type Args } from './types.ts';

export interface SandboxOptions {
  apis: string[];
  call: (api: string, operationId: string, args: Args) => Promise<unknown>;
  timeoutMs?: number;
  maxCalls?: number;
  maxOutput?: number;
  memoryBytes?: number;
}

export interface SandboxResult {
  result: unknown;
  logs: string[];
  calls: number;
}

const CONCURRENCY = 6;

const PRELUDE = `
(() => {
  const send = globalThis.__call;
  const log = globalThis.__log;
  delete globalThis.__call;
  delete globalThis.__log;
  const show = (v) => typeof v === 'string' ? v : v instanceof Error ? String(v) : JSON.stringify(v);
  const write = (...args) => log(args.map(show).join(' '));
  globalThis.console = { log: write, info: write, warn: write, error: write, debug: write };
  for (const api of JSON.parse(globalThis.__apis)) {
    globalThis[api] = new Proxy(Object.freeze({}), {
      get: (_, operation) => typeof operation !== 'string' || operation === 'then' ? undefined
        : async (args = {}) => {
            const reply = JSON.parse(await send(api, operation, JSON.stringify(args)));
            if ('ok' in reply) return reply.ok;
            throw Object.assign(new Error(reply.error.message), { kind: reply.error.error, hint: reply.error.hint });
          },
    });
  }
  delete globalThis.__apis;
})();`;

/** Accept plain JavaScript, TypeScript annotations, a function body, or a whole arrow function. */
export function prepare(code: string): string {
  const source = code
    .trim()
    .replace(/^```\w*\n?|```$/g, '')
    .trim();
  const isFunction = /^(async\s*)?(\([^)]*\)|\w+)\s*=>/.test(source) || /^async\s+function\b/.test(source);
  const wrapped = isFunction ? `(${source.replace(/;$/, '')})()` : `(async () => {\n${source}\n})()`;
  const strip = (nodeModule as { stripTypeScriptTypes?: (code: string) => string }).stripTypeScriptTypes;
  if (!strip) return wrapped;
  const emit = process.emitWarning;
  try {
    process.emitWarning = () => {};
    return strip(wrapped);
  } catch {
    return wrapped;
  } finally {
    process.emitWarning = emit;
  }
}

export async function runScript(code: string, options: SandboxOptions): Promise<SandboxResult> {
  const { timeoutMs = 60_000, maxCalls = 200, maxOutput = 40_000, memoryBytes = 64 * 1024 * 1024 } = options;
  const deadline = Date.now() + timeoutMs;
  // A fresh WebAssembly instance per script: nothing carries over, and a script stopped halfway
  // cannot damage the next one.
  const quickjs = await newQuickJSWASMModule();
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(memoryBytes);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();

  const logs: string[] = [];
  let calls = 0;
  let active = 0;
  let open = true;
  /** Set when the host must stop the script, whatever the script's own try/catch would do. */
  let halt: ((error: Error) => void) | undefined;
  const waiting: (() => void)[] = [];
  const slot = async () => {
    if (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
  };

  try {
    const send = vm.newFunction('__call', (apiHandle, operationHandle, argsHandle) => {
      const [api, operation, json] = [apiHandle, operationHandle, argsHandle].map((h) => vm.getString(h)) as [
        string,
        string,
        string,
      ];
      const deferred = vm.newPromise();
      const settle = (reply: unknown) => {
        if (!open) return;
        vm.newString(JSON.stringify(reply)).consume((handle) => deferred.resolve(handle));
        deferred.dispose();
        drain(vm);
      };
      void (async () => {
        // The promise has to reach the script before it can be settled.
        await null;
        try {
          if (++calls > maxCalls)
            throw new ApiglassError('script', `A script may make at most ${maxCalls} calls.`);
          await slot();
          try {
            settle({ ok: (await options.call(api, operation, JSON.parse(json))) ?? null });
          } finally {
            active--;
            waiting.shift()?.();
          }
        } catch (error) {
          if (error instanceof Pause) return halt?.(error);
          const known =
            error instanceof ApiglassError ? error : new ApiglassError('upstream', (error as Error).message);
          settle({ error: known.toJSON() });
        }
      })();
      return deferred.handle;
    });
    const log = vm.newFunction('__log', (text) => {
      if (logs.length < 200) logs.push(vm.getString(text).slice(0, 2000));
    });
    send.consume((h) => vm.setProp(vm.global, '__call', h));
    log.consume((h) => vm.setProp(vm.global, '__log', h));
    vm.newString(JSON.stringify(options.apis)).consume((h) => vm.setProp(vm.global, '__apis', h));
    vm.unwrapResult(vm.evalCode(PRELUDE)).dispose();

    const evaluated = vm.evalCode(prepare(code), 'script.js');
    if (evaluated.error) throw scriptError(vm, evaluated.error, deadline);
    const promise = evaluated.value;
    const settled = vm.resolvePromise(promise);
    promise.dispose();
    drain(vm);

    const outcome = await new Promise<Awaited<typeof settled>>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new ApiglassError(
              'timeout',
              `The script did not finish within ${Math.round(timeoutMs / 1000)} seconds.`,
            ),
          ),
        Math.max(0, deadline - Date.now()) + 50,
      );
      halt = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      settled.then((value) => {
        clearTimeout(timer);
        resolve(value);
      }, reject);
    });
    if (outcome.error) throw scriptError(vm, outcome.error, deadline);
    const result = outcome.value.consume((handle) => vm.dump(handle));
    const size = JSON.stringify(result ?? null).length;
    if (size > maxOutput) {
      throw new ApiglassError('script', `The result is ${size} characters. The limit is ${maxOutput}.`, {
        hint: 'Filter or summarise inside the script, and return only the fields you need.',
      });
    }
    return { result, logs, calls };
  } finally {
    // No dispose: promises may still be pending, and the whole instance is garbage collected anyway.
    open = false;
  }
}

/** Thrown by `call` to stop the script at once, for example to ask the user a question first. */
export class Pause extends Error {}

function drain(vm: QuickJSContext) {
  const jobs = vm.runtime.executePendingJobs();
  if (jobs.error) jobs.error.dispose();
}

function scriptError(vm: QuickJSContext, handle: QuickJSHandle, deadline: number): ApiglassError {
  const error = handle.consume((h) => vm.dump(h));
  const message =
    typeof error === 'object' && error ? `${error.name ?? 'Error'}: ${error.message}` : String(error);
  if (/interrupted/.test(message) && Date.now() >= deadline)
    return new ApiglassError('timeout', 'The script ran too long.');
  const line = /script\.js:(\d+)/.exec(error?.stack ?? '')?.[1];
  return new ApiglassError('script', message, {
    ...(error?.hint && { hint: error.hint }),
    ...(line && { details: { line: Math.max(1, Number(line) - 1) } }),
  });
}

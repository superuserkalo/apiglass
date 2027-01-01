import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runScript, type SandboxOptions } from '../src/sandbox.ts';
import { ApiglassError, type Args } from '../src/types.ts';

const run = (code: string, options: Partial<SandboxOptions> = {}) =>
  runScript(code, { apis: ['shop'], call: async (_api, _op, args) => args, ...options });

describe('scripts', () => {
  it('can loop, run calls in parallel and return plain data', async () => {
    const call = async (_: string, op: string, { page }: Args) => ({ op, rows: [Number(page) * 10] });
    const { result, calls } = await run(
      'const pages = await Promise.all([1, 2, 3].map((page) => shop.list({ page }))); return pages.flatMap((p) => p.rows);',
      { call },
    );
    assert.deepEqual(result, [10, 20, 30]);
    assert.equal(calls, 3);
  });

  it('may use TypeScript, a code fence or an arrow function', async () => {
    assert.equal((await run('const n: number = 2; interface A { b: string } return n * 2;')).result, 4);
    assert.equal((await run('```ts\nreturn 5;\n```')).result, 5);
    assert.equal((await run('async () => { return 6 }')).result, 6);
  });

  it('can catch a failed call and read what to do about it', async () => {
    const call = async () => {
      throw new ApiglassError('auth_expired', 'Signed out.', { hint: 'apiglass login shop' });
    };
    const { result } = await run('try { await shop.x() } catch (e) { return [e.kind, e.hint] }', { call });
    assert.deepEqual(result, ['auth_expired', 'apiglass login shop']);
  });

  it('returns console output separately', async () => {
    const { logs } = await run('console.log("seen", { a: 1 }); return 1');
    assert.deepEqual(logs, ['seen {"a":1}']);
  });
});

describe('the walls', () => {
  it('has no way to the host', async () => {
    const { result } = await run(`
      const names = ['process', 'require', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Deno', 'Bun', 'module', '__call', '__log', '__apis'];
      return names.filter((n) => typeof globalThis[n] !== 'undefined');`);
    assert.deepEqual(result, []);
  });

  it('cannot import', async () => {
    await assert.rejects(run("return await import('node:fs')"), (e: ApiglassError) => e.kind === 'script');
  });

  it('cannot reach host objects through constructors', async () => {
    const { result } = await run(`
      const F = (async () => {}).constructor;
      const host = await new F('return typeof process + typeof require')();
      const viaCall = await shop.list.constructor('return typeof process')();
      return [host, viaCall];`);
    assert.deepEqual(result, ['undefinedundefined', 'undefined']);
  });

  it('stops endless loops, also after an await', async () => {
    await assert.rejects(
      run('while (true) {}', { timeoutMs: 300 }),
      (e: ApiglassError) => e.kind === 'timeout',
    );
    await assert.rejects(
      run('await shop.x(); while (true) {}', { timeoutMs: 300 }),
      (e: ApiglassError) => e.kind === 'timeout',
    );
    await assert.rejects(
      run('await new Promise(() => {})', { timeoutMs: 300 }),
      (e: ApiglassError) => e.kind === 'timeout',
    );
  });

  it('limits memory, calls and output', async () => {
    await assert.rejects(
      run('const a = []; while (true) a.push(new Array(1e4).fill(1));', { memoryBytes: 4 * 1024 * 1024 }),
      /out of memory/,
    );
    await assert.rejects(
      run('for (let i = 0; i < 9; i++) await shop.x(); return 1', { maxCalls: 5 }),
      /at most 5 calls/,
    );
    await assert.rejects(run('return "x".repeat(1000)', { maxOutput: 100 }), (e: ApiglassError) =>
      /Filter/.test(e.hint!),
    );
  });

  it('starts clean every time, even after a crash', async () => {
    await run('globalThis.leak = 1; return 1');
    assert.equal((await run('return typeof leak')).result, 'undefined');
  });
});

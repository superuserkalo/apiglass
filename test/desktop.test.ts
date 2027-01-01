import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { add } from '../src/add.ts';
import { call } from '../src/runtime.ts';
import { loadSpec, localCodeHash, savePolicy, saveSpec } from '../src/store.ts';
import type { ApiglassError } from '../src/types.ts';
import { inspectApp, type UiNode } from '../src/ui.ts';
import { isolate } from './helpers.ts';

isolate();
const trust = async (name: string) =>
  savePolicy(name, { allow: ['*'], trusted: localCodeHash(await loadSpec(name))! });
const flat = (nodes: UiNode[]): UiNode[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);

/** These drive real windows on this computer, so they run only when asked: APIGLASS_DESKTOP_TESTS=1 */
const asked = !!process.env.APIGLASS_DESKTOP_TESTS;

describe('a macOS window', { skip: !(asked && process.platform === 'darwin') }, () => {
  before(async () => {
    await add('examples/calculator/calculator.recipe.yaml');
    await trust('calculator');
  });
  after(() => execFileSync('osascript', ['-e', 'quit app "Calculator"']));

  it('presses buttons and reads the answer', async () => {
    const { data, via } = await call('calculator', 'multiplySevenByEight', {}, { timeoutMs: 30_000 });
    assert.deepEqual(data, { result: '56' });
    assert.equal(via, 'ui');
  });

  it('lists the controls for writing a recipe, without their contents', async () => {
    const nodes = flat(await inspectApp({ mac: 'Calculator' }));
    assert.ok(nodes.some((n) => n.role === 'button' && n.id === 'Seven'));
    assert.ok(nodes.every((n) => n.value === undefined));
  });

  it('reports a missing control as drift', async () => {
    const spec = await loadSpec('calculator');
    spec.paths['/multiplySevenByEight']!.get!['x-apiglass'].ui!.steps = [
      { wait: { role: 'button', name: 'No such button' }, timeoutMs: 300 },
    ];
    await saveSpec('calculator', spec);
    await trust('calculator');
    await assert.rejects(
      call('calculator', 'multiplySevenByEight'),
      (e: ApiglassError) => e.kind === 'drift' && /No such button/.test(e.message),
    );
  });
});

describe('an old Windows program', { skip: !(asked && process.platform === 'win32') }, () => {
  before(async () => {
    await add('examples/stockroom/stockroom.recipe.yaml');
    await trust('stockroom');
  });
  after(async () => {
    await call('stockroom', 'quit').catch(() => {});
  });

  it('fills in a form, presses the button and reads the table', async () => {
    const { data } = await call('stockroom', 'findParts', { name: 'bolt' }, { timeoutMs: 90_000 });
    assert.deepEqual(data, {
      status: '2 parts found',
      rows: [
        { Part: 'B-100', Name: 'Hex bolt', Stock: '420' },
        { Part: 'B-220', Name: 'Carriage bolt', Stock: '75' },
      ],
    });
  });

  it('opens a dialog from the menu', async () => {
    assert.deepEqual((await call('stockroom', 'getVersion', {}, { timeoutMs: 60_000 })).data, {
      version: 'Stockroom 3.1',
    });
  });
});

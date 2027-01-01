import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { add } from '../src/add.ts';
import { buildArgv, parseCsv, parseOutput } from '../src/exec.ts';
import { parseDocument } from '../src/recipe.ts';
import { call } from '../src/runtime.ts';
import { loadSpec, localCodeHash, savePolicy, saveSpec } from '../src/store.ts';
import { ApiglassError } from '../src/types.ts';
import { declarations } from '../src/typescript.ts';
import { empty, loadSecrets, saveSecrets } from '../src/vault.ts';
import { isolate } from './helpers.ts';

const home = isolate();
const kind = (expected: string) => (error: unknown) =>
  error instanceof ApiglassError && error.kind === expected;
const trust = async (name: string) =>
  savePolicy(name, { allow: [], trusted: localCodeHash(await loadSpec(name))! });

describe('a program with a command line', () => {
  it('does not run until someone has reviewed it, or after it changes', async () => {
    await add('examples/ledger/ledger.recipe.yaml', { replace: true });
    await assert.rejects(call('ledger', 'listInvoices'), kind('untrusted'));
    await trust('ledger');
    await call('ledger', 'listInvoices');
    const spec = await loadSpec('ledger');
    spec.paths['/listInvoices']!.get!['x-apiglass'].exec!.command = 'rm';
    await saveSpec('ledger', spec);
    await assert.rejects(call('ledger', 'listInvoices'), kind('untrusted'));
  });

  it('turns a printed report and an exported file into rows', async () => {
    await add('examples/ledger/ledger.recipe.yaml', { replace: true });
    await trust('ledger');
    const { data } = await call('ledger', 'listInvoices', { status: 'OPEN' });
    assert.deepEqual(data, [
      { invoice: '20992', customer: 'Brightwater Ltd', date: '2026-11-09', amount: '88.00', status: 'OPEN' },
      { invoice: '20993', customer: 'Cooper Supply', date: '2026-12-01', amount: '415.25', status: 'OPEN' },
    ]);
    const exported = (await call('ledger', 'exportInvoices')).data as Record<string, string>[];
    assert.deepEqual(exported[0], { invoice: '20991', customer: 'Alder & Sons', amount: '1240.50' });
  });

  it('passes a saved password to the program and hides it in the answer', async () => {
    await add('examples/ledger/ledger.recipe.yaml', { replace: true });
    await trust('ledger');
    await assert.rejects(call('ledger', 'whoAmI'), kind('human_needed'));
    await saveSecrets('ledger', {
      ...(await loadSecrets('ledger')),
      values: { local: { LEDGER_PASSWORD: 'correct horse battery' } },
    });
    assert.deepEqual((await call('ledger', 'whoAmI')).data, { signedIn: true, echoed: '[redacted]' });
  });

  it('hides the password when the program prints it in an error', async () => {
    const spec = await loadSpec('ledger');
    spec.paths['/whoAmI']!.get!['x-apiglass'].exec!.args = ['examples/ledger/ledger.mjs', 'crash'];
    await saveSpec('ledger', spec);
    await trust('ledger');
    await assert.rejects(
      call('ledger', 'whoAmI'),
      (e: ApiglassError) => e.details === 'login failed for password [redacted]\n',
    );
  });

  it('does not let a value become an option or a shell command', () => {
    const argv = (args: object) => buildArgv(['report', '{name}'], args as any, empty(), '');
    assert.throws(() => argv({ name: '--delete-everything' }), kind('invalid_args'));
    assert.deepEqual(argv({ name: '; rm -rf / && $(id)' }), ['report', '; rm -rf / && $(id)']);
    assert.deepEqual(buildArgv(['--year', '{year}', 'x'], {}, empty(), ''), ['x']);
  });
});

describe('reading program output', () => {
  it('handles quoted CSV with other delimiters', () => {
    assert.deepEqual(parseCsv('a;b\r\n"x;1";"say ""hi"""\r\n'), [{ a: 'x;1', b: 'say "hi"' }]);
  });
  it('handles patterns', async () => {
    assert.deepEqual(await parseOutput({ regex: '(?<k>\\w+)=(?<v>\\d+)' }, 'a=1 b=2'), [
      { k: 'a', v: '1' },
      { k: 'b', v: '2' },
    ]);
  });
});

describe('recipes and OpenAPI files', () => {
  it('points at the mistake', () => {
    assert.throws(
      () =>
        parseDocument(
          'apiglass: 1\nname: x\noperations:\n  go:\n    summary: s\n    ui: { steps: [{ clik: {} }] }',
        ),
      (e: ApiglassError) => e.kind === 'invalid_args' && /operations\.go/.test(e.message),
    );
    assert.throws(
      () => parseDocument('swagger: "2.0"'),
      (e: ApiglassError) => /Swagger 2.0/.test(e.message),
    );
  });

  it('accepts an official API description, with references', async () => {
    const file = join(home, 'pets.yaml');
    writeFileSync(
      file,
      `
openapi: 3.0.3
info: { title: Pets, version: 1.0.0 }
servers: [{ url: https://pets.example.com/v1 }]
components:
  parameters: { limit: { name: limit, in: query, schema: { type: integer } } }
  schemas: { Pet: { type: object, required: [name], properties: { name: { type: string } } } }
paths:
  /pets:
    get:
      operationId: list-pets
      parameters: [{ $ref: '#/components/parameters/limit' }]
      responses: { '200': { description: ok, content: { application/json: { schema: { type: array, items: { $ref: '#/components/schemas/Pet' } } } } } }
    delete: { responses: { '204': { description: gone } } }
`,
    );
    await add(file);
    const text = declarations('pets', await loadSpec('pets'));
    assert.match(
      text,
      /listPets\(args\?: \{\n\s+limit\?: number;\n\s+\}\): Promise<\{\n\s+name: string;\n\s+\}\[\]>/,
    );
    await assert.rejects(call('pets', 'deletePets'), kind('write_blocked'));
  });
});

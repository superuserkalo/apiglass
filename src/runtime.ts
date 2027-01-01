/**
 * The one place where operations run. The CLI, the proxy and the MCP gateway all call through here,
 * so validation, write approval, credential handling and drift detection cannot be skipped.
 */
import { existsSync } from 'node:fs';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import * as browser from './browser.ts';
import { isReadCall, readPointer, site } from './compile.ts';
import { runExec } from './exec.ts';
import {
  buildRequest,
  classify,
  type HttpResponse,
  readEmbedded,
  send,
  serverOf,
  type Verdict,
} from './http.ts';
import { safeDecode, scrub, secretValues } from './redact.ts';
import { type Change, diff, infer } from './schema.ts';
import {
  findOperation,
  loadPolicy,
  loadSpec,
  loadState,
  localCodeHash,
  type OperationRef,
  profileDir,
  saveState,
} from './store.ts';
import { ApiglassError, type Args, type Effect, type Schema, type Secrets, type Spec } from './types.ts';
import { runUi } from './ui.ts';
import { loadSecrets, mergeSecrets, saveSecrets } from './vault.ts';

export interface WriteRequest {
  api: string;
  operationId: string;
  summary: string;
  args: Args;
}

export interface CallOptions {
  /** Asked before a write that the policy does not already allow. */
  approve?: (request: WriteRequest) => boolean | Promise<boolean>;
  timeoutMs?: number;
  /** Set to false to fail instead of opening a browser when plain HTTP is refused. */
  browser?: boolean;
}

export interface CallResult {
  data: unknown;
  status?: number;
  via: 'http' | 'browser' | 'exec' | 'ui';
  /** Breaking differences from the recorded shape. */
  drift?: Change[];
}

/** What the operation may do, worked out from the call itself. A spec cannot label a DELETE as a read. */
export function effectOf(ref: OperationRef): Effect {
  const ext = ref.operation['x-apiglass'];
  if (ext.transport !== 'http') return ext.effect === 'read' ? 'read' : 'write';
  return isReadCall(ref.method, ext.graphql) ? 'read' : 'write';
}

export const isAllowed = (allow: string[], id: string) => allow.includes('*') || allow.includes(id);

/** One flat object: path and query parameters by name, plus `body`. */
export function inputSchema(ref: OperationRef): Schema {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const p of ref.operation.parameters ?? []) {
    properties[p.name] = p.description ? { description: p.description, ...p.schema } : p.schema;
    if (p.required && p.schema.default === undefined) required.push(p.name);
  }
  const body = Object.values(ref.operation.requestBody?.content ?? {})[0];
  if (body) {
    properties.body = body.schema;
    if (
      ref.operation.requestBody?.required &&
      !ref.operation['x-apiglass'].binds?.some((b) => b.in === 'body')
    ) {
      required.push('body');
    }
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

export function outputSchema(ref: OperationRef): Schema | undefined {
  const ok = Object.entries(ref.operation.responses).find(([status]) => /^2|default/.test(status))?.[1];
  return Object.values(ok?.content ?? {})[0]?.schema;
}

const ajv = new Ajv2020({
  strict: false,
  coerceTypes: true,
  validateFormats: false,
  allErrors: true,
  useDefaults: true,
});
const validators = new WeakMap<object, ValidateFunction>();

function validate(api: string, spec: Spec, ref: OperationRef, input: Args): Args {
  let check = validators.get(ref.operation);
  if (!check) {
    check = ajv.compile({ ...inputSchema(ref), components: spec.components });
    validators.set(ref.operation, check);
  }
  const args = structuredClone(input);
  if (check(args)) return args;
  const problems = (check.errors ?? []).slice(0, 5).map((e) => {
    const extra = e.params.additionalProperty ? ` (${e.params.additionalProperty})` : '';
    return `${e.instancePath.slice(1).replaceAll('/', '.') || 'arguments'} ${e.message}${extra}`;
  });
  const names = Object.keys(inputSchema(ref).properties ?? {});
  throw new ApiglassError('invalid_args', `${api}.${ref.id}: ${problems.join('; ')}.`, {
    hint: names.length ? `It takes: ${names.join(', ')}.` : 'It takes no arguments.',
  });
}

/** Serialise work per key, so that two calls never write one vault or drive one window at once. */
const queues = new Map<string, Promise<unknown>>();
export function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

export async function call(
  api: string,
  operationId: string,
  input: Args = {},
  options: CallOptions = {},
): Promise<CallResult> {
  const spec = await loadSpec(api);
  const ref = findOperation(spec, api, operationId);
  const args = validate(api, spec, ref, input);
  await authorise(api, spec, ref, args, options);

  const secrets = await loadSecrets(api);
  try {
    const result = await dispatch(api, spec, ref, args, secrets, options);
    const drift = await noteDrift(api, ref, result.data);
    return { ...result, data: scrub(result.data, secretValues(secrets)), ...(drift.length && { drift }) };
  } catch (error) {
    throw error instanceof ApiglassError ? withoutSecrets(error, secrets) : error;
  }
}

async function dispatch(
  api: string,
  spec: Spec,
  ref: OperationRef,
  args: Args,
  secrets: Secrets,
  options: CallOptions,
): Promise<CallResult> {
  const { transport } = ref.operation['x-apiglass'];
  if (transport === 'exec')
    return { data: await runExec(ref, args, secrets, options.timeoutMs), via: 'exec' };
  if (transport === 'ui') {
    // There is one screen and one keyboard focus.
    return { data: await inTurn('ui', () => runUi(spec, ref, args, secrets, options.timeoutMs)), via: 'ui' };
  }
  return callHttp(api, spec, ref, args, secrets, options);
}

/** Programs and sites put all sorts of things in error messages, including the password they were given. */
function withoutSecrets(error: ApiglassError, secrets: Secrets): ApiglassError {
  const { message, hint, status, details } = error;
  const clean = scrub({ text: message, details }, secretValues(secrets));
  return new ApiglassError(error.kind, clean.text, { hint, status, details: clean.details });
}

async function authorise(api: string, spec: Spec, ref: OperationRef, args: Args, options: CallOptions) {
  const policy = await loadPolicy(api);
  const hash = localCodeHash(spec);
  if (hash && ref.operation['x-apiglass'].transport !== 'http' && policy.trusted !== hash) {
    throw new ApiglassError(
      'untrusted',
      `${api} runs commands on this computer that have not been reviewed.`,
      {
        hint: `Ask the user to run: apiglass trust ${api}`,
      },
    );
  }
  if (effectOf(ref) === 'read' || isAllowed(policy.allow, ref.id)) return;
  const request = { api, operationId: ref.id, summary: ref.operation.summary ?? ref.id, args };
  if (await options.approve?.(request)) return;
  throw new ApiglassError('write_blocked', `${api}.${ref.id} can change something, so it needs approval.`, {
    hint: `Ask the user to run: apiglass allow ${api} ${ref.id}`,
  });
}

async function callHttp(
  api: string,
  spec: Spec,
  ref: OperationRef,
  args: Args,
  secrets: Secrets,
  options: CallOptions,
  depth = 0,
): Promise<CallResult> {
  const ext = ref.operation['x-apiglass'];
  const signal = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const expectsJson = outputSchema(ref) !== undefined;
  // Only with a profile the user has already signed in to: `add <url>` or `login` creates one.
  const mayUseBrowser = options.browser !== false && existsSync(profileDir(api));

  const attempt = async () => {
    const bound = await resolveBinds(api, spec, ref, secrets, options, depth);
    const request = buildRequest(spec, ref, args, bound);
    const { response, cookiesChanged } = await send(request, secrets, signal);
    if (cookiesChanged) await persist(api, secrets);
    return { request, response, ...judge(ref, response, expectsJson) };
  };

  let result = await attempt();

  // The site signed us out. Let its own page renew the session in the saved browser profile, then retry once.
  if (result.verdict === 'auth_expired' && mayUseBrowser) {
    const fresh = await inTurn(`browser:${api}`, () => browser.renew(api, spec, ext.seenOn));
    if (fresh) {
      Object.assign(secrets, mergeSecrets(secrets, fresh));
      await persist(api, secrets);
      result = await attempt();
    }
  }

  // Plain HTTP was refused. Send the same request from a real page on the site instead.
  if (result.verdict === 'challenge' && mayUseBrowser) {
    const response = await inTurn(`browser:${api}`, () =>
      browser.fetchInPage(api, spec, result.request, ext.seenOn),
    );
    const judged = judge(ref, response, expectsJson);
    if (judged.verdict === 'ok') return { data: judged.data, status: response.status, via: 'browser' };
    result = { ...result, response, ...judged };
  }

  if (result.verdict === 'ok') return { data: result.data, status: result.response.status, via: 'http' };
  throw await explain(api, ref, result.verdict, result.response, secrets);
}

function judge(
  ref: OperationRef,
  response: HttpResponse,
  expectsJson: boolean,
): { verdict: Verdict; data?: unknown } {
  const { extract } = ref.operation['x-apiglass'];
  const judged = classify(response, expectsJson, !!extract);
  if (judged.verdict !== 'ok' || !extract) return judged;
  const embedded = readEmbedded(response.text, extract);
  return embedded ? { verdict: 'ok', data: embedded.data } : { verdict: 'drift' };
}

async function resolveBinds(
  api: string,
  spec: Spec,
  ref: OperationRef,
  secrets: Secrets,
  options: CallOptions,
  depth: number,
) {
  const origin = new URL(serverOf(spec, ref)).origin;
  const bound = [];
  for (const bind of ref.operation['x-apiglass'].binds ?? []) {
    let value: unknown;
    if ('secret' in bind.from) {
      value = secrets.values[origin]?.[bind.from.secret];
    } else if ('cookie' in bind.from) {
      const { cookie, decode } = bind.from;
      const found = secrets.cookies.findLast(
        (c) => c.name === cookie && site(c.domain.replace(/^\./, '')) === site(new URL(origin).hostname),
      );
      value = found && decode ? safeDecode(found.value) : found?.value;
    } else {
      if (depth > 3) throw new ApiglassError('drift', `${ref.id} depends on itself through its tokens.`);
      const source = findOperation(spec, api, bind.from.operationId);
      if (effectOf(source) !== 'read')
        throw new ApiglassError('drift', `${ref.id} takes a token from a write operation.`);
      if (site(new URL(serverOf(spec, source)).hostname) !== site(new URL(origin).hostname)) {
        throw new ApiglassError(
          'untrusted',
          `${ref.id} would send a token from ${serverOf(spec, source)} to ${origin}.`,
        );
      }
      const { probes } = await loadState(api);
      const result = await callHttp(api, spec, source, probes[source.id] ?? {}, secrets, options, depth + 1);
      value = readPointer(result.data, bind.from.pointer);
      // Remember it for this call, so that it is hidden if the response echoes it.
      if (typeof value === 'string')
        secrets.values[`${origin}#bound`] = { ...secrets.values[`${origin}#bound`], [bind.name]: value };
    }
    if (value === undefined || value === null) {
      throw new ApiglassError(
        'auth_expired',
        `${ref.id} needs a saved value for ${bind.name}, and there is none.`,
        {
          hint: `Ask the user to run: apiglass login ${api}`,
        },
      );
    }
    bound.push({ in: bind.in, name: bind.name, value: String(value) });
  }
  return bound;
}

const persist = (api: string, secrets: Secrets) =>
  inTurn(`vault:${api}`, async () => {
    const values = Object.fromEntries(
      Object.entries(secrets.values).filter(([scope]) => !scope.endsWith('#bound')),
    );
    await saveSecrets(api, { ...secrets, values });
  });

async function explain(
  api: string,
  ref: OperationRef,
  verdict: Verdict,
  response: HttpResponse,
  secrets: Secrets,
) {
  const { status } = response;
  const name = `${api}.${ref.id}`;
  const excerpt = scrub(response.text.slice(0, 500), secretValues(secrets));
  switch (verdict) {
    case 'auth_expired':
      return new ApiglassError(
        'auth_expired',
        `${name}: the site says you are not signed in (HTTP ${status}).`,
        {
          status,
          hint: `Ask the user to run: apiglass login ${api}`,
        },
      );
    case 'challenge':
      return new ApiglassError(
        'human_needed',
        `${name}: the site is asking for proof that a person is there.`,
        {
          status,
          hint: `apiglass does not solve CAPTCHAs. Ask the user to run: apiglass login ${api}`,
        },
      );
    case 'rate_limited': {
      const after = response.headers.get('retry-after');
      return new ApiglassError('rate_limited', `${name}: the site asked for fewer requests.`, {
        status,
        hint: after ? `Wait ${after} seconds.` : 'Wait a minute, then make fewer calls.',
      });
    }
    case 'drift': {
      await recordDrift(api, ref.id, [], `HTTP ${status} at ${new URL(response.url).pathname}`);
      return new ApiglassError('drift', `${name}: the endpoint moved or changed (HTTP ${status}).`, {
        status,
        hint: `If the arguments are right, run: apiglass heal ${api}`,
      });
    }
    default:
      return new ApiglassError('upstream', `${name}: the site answered HTTP ${status}.`, {
        status,
        details: excerpt,
      });
  }
}

async function noteDrift(api: string, ref: OperationRef, data: unknown): Promise<Change[]> {
  const golden = outputSchema(ref);
  if (!golden || data === null) return [];
  const breaking = diff(golden, infer(data)).filter((c) => c.breaking);
  await recordDrift(api, ref.id, breaking);
  return breaking;
}

function recordDrift(api: string, id: string, changes: Change[], error?: string) {
  return inTurn(`state:${api}`, async () => {
    const state = await loadState(api);
    if (!changes.length && !error) {
      if (!state.drift[id]) return;
      delete state.drift[id];
    } else {
      state.drift[id] = { at: new Date().toISOString(), changes, ...(error && { error }) };
    }
    await saveState(api, state);
  });
}

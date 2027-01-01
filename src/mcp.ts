/**
 * The Code Mode gateway: two tools, however many APIs there are.
 *
 *   search   find operations and read their TypeScript signatures
 *   execute  run one script that calls them, and return only what the script returns
 */

import { randomUUID } from 'node:crypto';
import {
  acceptedContent,
  type CallToolResult,
  type InputRequiredResult,
  inputRequired,
  inputResponse,
  McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { operations } from './operation.ts';
import { visible } from './review.ts';
import { type CallResult, call, type WriteRequest } from './runtime.ts';
import { Pause, runScript } from './sandbox.ts';
import { search } from './search.ts';
import { listApis, loadPolicy, loadSpec, savePolicy } from './store.ts';
import { ApiglassError, type Args } from './types.ts';
import { signature } from './typescript.ts';
import { version } from './version.ts';

const SHOWN = 8;

class NeedsApproval extends Pause {
  readonly request: WriteRequest;
  readonly key: string;
  constructor(request: WriteRequest, key: string) {
    super('approval needed');
    this.request = request;
    this.key = key;
  }
}

/**
 * A script that reaches an unapproved write is stopped, and runs again from the top once the user
 * agrees. Calls that already finished are replayed from here, so nothing is ever sent twice.
 */
interface Run {
  code: string;
  done: Map<string, CallResult[]>;
  approved: Set<string>;
  pending?: { key: string; request: WriteRequest };
  expires: number;
}
const runs = new Map<string, Run>();
const RUN_TTL = 15 * 60_000;

const callKey = (api: string, id: string, args: Args) => `${api}.${id} ${JSON.stringify(args)}`;

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const failure = (error: unknown): CallToolResult => {
  const known =
    error instanceof ApiglassError ? error : new ApiglassError('script', (error as Error).message);
  return { ...text(JSON.stringify(known.toJSON(), null, 2)), isError: true };
};

function canAsk(server: McpServer, ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const declared = envelope?.['io.modelcontextprotocol/clientCapabilities'] as
    | { elicitation?: object }
    | undefined;
  return !!(declared ?? server.server.getClientCapabilities())?.elicitation;
}

/** Every key and every value is shown. Only the middle of a very long text is left out, and that is said. */
export function describeArgs(args: Args): string {
  const short = (value: unknown): unknown => {
    if (typeof value === 'string' && value.length > 400) {
      return `${value.slice(0, 200)} [... ${value.length - 400} characters not shown ...] ${value.slice(-200)}`;
    }
    if (Array.isArray(value)) return value.map(short);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, short(child)]));
    }
    return value;
  };
  return visible(short(args), 2);
}

export async function createGateway(): Promise<McpServer> {
  const apis = await Promise.all(
    (await listApis()).map(async (name) => {
      const spec = await loadSpec(name);
      return `${name} (${spec.info.title}, ${operations(spec).length} operations)`;
    }),
  );
  const available = apis.length
    ? `Available: ${apis.join('; ')}.`
    : 'No APIs yet. The user adds one with: apiglass add <url>';
  const server = new McpServer({ name: 'apiglass', version: version() });

  server.registerTool(
    'search',
    {
      title: 'Find API operations',
      description: `Find operations on websites and desktop programs the user has connected, with TypeScript signatures. ${available}`,
      inputSchema: z.object({
        query: z.string().describe('What you want to do, in a few words. Leave empty to list everything.'),
        api: z.string().optional().describe('Search one API only.'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, api }) => {
      try {
        const hits = await search(query, api);
        if (!hits.length) return text(`Nothing matches "${query}". ${available}`);
        if (!query.trim()) {
          return text(
            hits.map((h) => `${h.api}.${h.ref.id}: ${h.ref.operation.summary ?? h.ref.path}`).join('\n'),
          );
        }
        const shown = hits
          .slice(0, SHOWN)
          .map(
            (h) => `// ${h.api}\n${signature(h.ref, { depth: 4, width: 25, components: h.spec.components })}`,
          );
        const more = hits.length - shown.length;
        return text(
          shown.join('\n\n') + (more > 0 ? `\n\n// ${more} more. Narrow the query, or set "api".` : ''),
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'execute',
    {
      title: 'Run a script against the APIs',
      description: [
        'Run JavaScript or TypeScript that calls the operations found with search. Each API is a global: `const r = await shop.getOrders({ page: 1 })`.',
        'Use loops and Promise.all. Filter inside the script, and `return` only the fields you need: responses are often large.',
        'There is no network, filesystem or import. The user is already signed in, so never ask for or handle credentials.',
        'Failed calls throw an error with `kind` and `hint`.',
      ].join(' '),
      inputSchema: z.object({ code: z.string().describe('The body of an async function.') }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ code }, ctx): Promise<CallToolResult | InputRequiredResult> => {
      for (const [id, old] of runs) if (old.expires < Date.now()) runs.delete(id);
      const resumed = ctx.mcpReq.requestState?.() as string | undefined;
      let run = resumed ? runs.get(resumed) : undefined;
      if (resumed && (!run || run.code !== code)) {
        return failure(new ApiglassError('script', 'This approval has expired. Run the script again.'));
      }
      const id = resumed ?? randomUUID();
      run ??= { code, done: new Map(), approved: new Set(), expires: Date.now() + RUN_TTL };

      if (run.pending) {
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'approval');
        if (answer.kind !== 'elicit' || answer.action !== 'accept') {
          runs.delete(id);
          return failure(
            new ApiglassError(
              'write_blocked',
              'The user declined. Do not try this again unless they ask for it.',
            ),
          );
        }
        const { api, operationId } = run.pending.request;
        run.approved.add(run.pending.key);
        if (acceptedContent<{ always?: boolean }>(ctx.mcpReq.inputResponses, 'approval')?.always === true) {
          const policy = await loadPolicy(api);
          await savePolicy(api, { ...policy, allow: [...new Set([...policy.allow, operationId])] });
        }
        run.pending = undefined;
      }

      const mayAsk = canAsk(server, ctx);
      const seen = new Map<string, number>();
      const current = run;
      try {
        const outcome = await runScript(code, {
          apis: await listApis(),
          call: async (api, operationId, args) => {
            const key = callKey(api, operationId, args);
            const nth = seen.get(key) ?? 0;
            seen.set(key, nth + 1);
            const finished = current.done.get(key)?.[nth];
            if (finished) return finished.data;
            const result = await call(api, operationId, args, {
              approve: (request) => {
                // One approval covers one call, not a loop of identical ones.
                if (current.approved.delete(key)) return true;
                if (mayAsk) throw new NeedsApproval(request, key);
                return false;
              },
            });
            current.done.set(key, [...(current.done.get(key) ?? []), result]);
            return result.data;
          },
        });
        runs.delete(id);
        const changed = [...current.done].flatMap(([key, results]) =>
          results.some((r) => r.drift)
            ? [
                `${key.split(' ')[0]}: ${results
                  .flatMap((r) => r.drift ?? [])
                  .map((d) => `${d.path} ${d.detail}`)
                  .join(', ')}`,
              ]
            : [],
        );
        return text(
          [
            typeof outcome.result === 'string'
              ? outcome.result
              : (JSON.stringify(outcome.result, null, 2) ?? 'The script returned nothing. Use `return`.'),
            outcome.logs.length ? `\n--- console ---\n${outcome.logs.join('\n')}` : '',
            changed.length
              ? `\n--- the site changed since it was recorded ---\n${[...new Set(changed)].join('\n')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
      } catch (error) {
        if (!(error instanceof NeedsApproval)) {
          runs.delete(id);
          return failure(error);
        }
        const { request, key } = error;
        current.pending = { key, request };
        runs.set(id, current);
        return inputRequired({
          inputRequests: {
            approval: inputRequired.elicit({
              message: `Allow ${request.api}.${request.operationId}?\n${request.summary}\n\n${describeArgs(request.args)}`,
              requestedSchema: z.object({
                always: z.boolean().optional().meta({ title: 'Always allow this operation', default: false }),
              }),
            }),
          },
          requestState: id,
        });
      }
    },
  );
  return server;
}

export function serveMcpStdio() {
  return serveStdio(() => createGateway(), {
    onerror: (error) => console.error(`apiglass: ${error.message}`),
  });
}

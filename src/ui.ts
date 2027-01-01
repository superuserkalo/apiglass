/**
 * Programs with no command line and no API: drive the window through the accessibility tree, the same
 * interface a screen reader uses. Controls are found by role, name and id, never by pixel position.
 */
import { fileURLToPath } from 'node:url';
import { fill, run } from './exec.ts';
import type { OperationRef } from './operation.ts';
import { ApiglassError, type AppRef, type Args, type Secrets, type Spec, type UiStep } from './types.ts';

const driver = (file: string) => fileURLToPath(new URL(`../drivers/${file}`, import.meta.url));

export interface UiNode {
  role: string;
  name?: string;
  id?: string;
  value?: string;
  children?: UiNode[];
}

type DriverReply =
  | { ok: true; outputs?: Record<string, unknown>; tree?: UiNode[] }
  | { ok: false; kind: 'not_found' | 'not_running' | 'no_permission' | 'failed'; message: string };

async function drive(input: object, limit: number): Promise<Extract<DriverReply, { ok: true }>> {
  const [command, argv] =
    process.platform === 'darwin'
      ? ['osascript', ['-l', 'JavaScript', driver('macos.js')]]
      : process.platform === 'win32'
        ? [
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', driver('windows.ps1')],
          ]
        : [];
  if (!command || !argv) {
    throw new ApiglassError('unavailable', 'Driving a window works on macOS and Windows only.', {
      hint: 'On Linux, use an exec operation if the program has a command line.',
    });
  }
  // Input goes over stdin, so typed values and passwords never show up in the process list.
  const { stdout, stderr } = await run(command, argv, { stdin: JSON.stringify(input), limit });
  let reply: DriverReply;
  try {
    reply = JSON.parse(stdout.toString('utf8').trim());
  } catch {
    throw new ApiglassError('unavailable', 'The desktop driver failed.', {
      details: stderr.toString('utf8').slice(0, 500),
    });
  }
  if (reply.ok) return reply;
  switch (reply.kind) {
    case 'not_found':
      throw new ApiglassError('drift', reply.message, {
        hint: 'The window may have changed. Compare it with: apiglass inspect "<app>"',
      });
    case 'no_permission':
      throw new ApiglassError('human_needed', reply.message, {
        hint: 'Ask the user to allow this terminal in System Settings > Privacy & Security > Accessibility.',
      });
    default:
      throw new ApiglassError('unavailable', reply.message);
  }
}

export async function inspectApp(
  app: AppRef,
  options: { depth?: number; values?: boolean } = {},
): Promise<UiNode[]> {
  const reply = await drive(
    { action: 'tree', app, depth: options.depth ?? 12, values: !!options.values },
    30_000,
  );
  return reply.tree ?? [];
}

export async function runUi(
  spec: Spec,
  ref: OperationRef,
  args: Args,
  secrets: Secrets,
  timeoutMs?: number,
): Promise<unknown> {
  const recipe = ref.operation['x-apiglass'].ui;
  const app = spec['x-apiglass'].app;
  if (!recipe || !app) throw new ApiglassError('unavailable', `${ref.id} has no window steps in its spec.`);
  const steps = recipe.steps.map((step) => fillStep(step, args, secrets));
  const limit = timeoutMs ?? recipe.timeoutMs ?? 60_000;
  const reply = await drive({ action: 'run', app, steps, timeoutMs: limit }, limit + 5_000);
  return reply.outputs ?? {};
}

function fillStep(step: UiStep, args: Args, secrets: Secrets): UiStep {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return fill(value, args, secrets);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    }
    return value;
  };
  return walk(step) as UiStep;
}

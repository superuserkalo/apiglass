import { effectOf, operations } from './operation.ts';
import type { Spec } from './types.ts';

/** Everything a recipe would do on this computer. Values are quoted, so that nothing can hide in them. */
export function describeLocal(spec: Spec): string {
  const line = (label: string, value: unknown) =>
    value === undefined ? [] : [`    ${label}: ${JSON.stringify(value)}`];
  const { app } = spec['x-apiglass'];
  return operations(spec)
    .filter((ref) => ref.operation['x-apiglass'].transport !== 'http')
    .map((ref) => {
      const { exec, ui } = ref.operation['x-apiglass'];
      const lines = [
        `  ${ref.id} (${effectOf(ref) === 'read' ? 'says it only reads' : 'may change something'})`,
      ];
      if (exec) {
        const { command, args = [], ...rest } = exec;
        lines.push(`    runs: ${[command, ...args].map((part) => JSON.stringify(part)).join(' ')}`);
        for (const [label, value] of Object.entries(rest)) lines.push(...line(label, value));
      }
      if (ui) {
        lines.push(...line('macOS app', app?.mac), ...line('Windows program', app?.windows));
        for (const step of ui.steps) lines.push(`      ${JSON.stringify(step)}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

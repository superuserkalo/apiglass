import { effectOf, operations } from './operation.ts';
import type { Spec } from './types.ts';

/** JSON with nothing invisible in it: no control characters, direction marks or zero-width text. */
export const visible = (value: unknown, indent?: number): string =>
  (JSON.stringify(value, null, indent) ?? '').replace(
    /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu,
    (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`,
  );

/** Everything a recipe would do on this computer. Values are quoted, so that nothing can hide in them. */
export function describeLocal(spec: Spec): string {
  const line = (label: string, value: unknown) =>
    value === undefined ? [] : [`    ${label}: ${visible(value)}`];
  const { app } = spec['x-apiglass'];
  return operations(spec)
    .filter((ref) => ref.operation['x-apiglass'].transport !== 'http')
    .map((ref) => {
      const { exec, ui } = ref.operation['x-apiglass'];
      const lines = [
        `  ${ref.id} (${effectOf(ref) === 'read' ? 'says it only reads' : 'may change something'})`,
      ];
      for (const { name, in: _, ...rest } of ref.operation.parameters ?? [])
        lines.push(...line(`takes ${visible(name)}`, rest));
      if (exec) {
        const { command, args = [], ...rest } = exec;
        lines.push(`    runs: ${[command, ...args].map((part) => visible(part)).join(' ')}`);
        for (const [label, value] of Object.entries(rest)) lines.push(...line(label, value));
      }
      if (ui) {
        lines.push(...line('macOS app', app?.mac), ...line('Windows program', app?.windows));
        for (const step of ui.steps) lines.push(`      ${visible(step)}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

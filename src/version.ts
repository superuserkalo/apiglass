import { readFileSync } from 'node:fs';

let cached: string | undefined;
export const version = (): string =>
  (cached ??= JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    .version as string);

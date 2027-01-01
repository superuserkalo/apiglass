import { codeToHtml } from 'shiki';

const KNOWN = new Set(['bash', 'ts', 'js', 'json', 'yaml']);

/** Coloured at build time, with a theme that keeps enough contrast. Nothing is sent to the browser. */
export async function highlight(code: string, language: string): Promise<string> {
  return codeToHtml(code, {
    lang: KNOWN.has(language) ? language : 'text',
    theme: 'github-light-high-contrast',
    transformers: [
      {
        pre(node) {
          node.properties.style = '';
          node.properties.class = 'code';
          node.properties.tabindex = '0';
        },
      },
    ],
  });
}

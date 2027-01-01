import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { Marked } from 'marked';
import { highlight } from './highlight';
import { REPO } from './links';

const FOLDER = path.join(process.cwd(), '..', 'docs');

export interface Doc {
  slug: string;
  title: string;
  description: string;
  order: number;
  body: string;
}

export async function allDocs(): Promise<Doc[]> {
  const files = (await readdir(FOLDER)).filter((file) => file.endsWith('.md'));
  const docs = await Promise.all(
    files.map(async (file) => {
      const { data, content } = matter(await readFile(path.join(FOLDER, file), 'utf8'));
      return {
        slug: file.replace(/\.md$/, ''),
        title: String(data.title),
        description: String(data.description),
        order: Number(data.order),
        // The page prints the title itself.
        body: content.replace(/^\s*# .+\n/, ''),
      };
    }),
  );
  return docs.sort((a, b) => a.order - b.order);
}

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>|`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Links between the Markdown files work on GitHub. Here they have to become pages. */
const rewrite = (href: string) => {
  const match = /^([\w-]+)\.md(#.*)?$/.exec(href);
  return match ? `/docs/${match[1]}${match[2] ?? ''}` : href.replace(/^\.\.\//, `${REPO}/blob/main/`);
};

export async function render(body: string) {
  const headings: { id: string; text: string }[] = [];
  let tables = 0;
  const marked = new Marked({
    async: true,
    async walkTokens(token) {
      if (token.type === 'code') {
        Object.assign(token, { html: await highlight(token.text, token.lang ?? 'text') });
      }
    },
    renderer: {
      code(token) {
        return (token as unknown as { html: string }).html;
      },
      heading({ tokens, depth, text }) {
        const id = slugify(text);
        if (depth === 2) headings.push({ id, text: text.replace(/`/g, '') });
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>`;
      },
      link({ href, tokens }) {
        return `<a href="${rewrite(href)}">${this.parser.parseInline(tokens)}</a>`;
      },
      table(token) {
        const cells = (row: typeof token.header, tag: 'th' | 'td') =>
          row
            .map(
              (cell) =>
                `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${this.parser.parseInline(cell.tokens)}</${tag}>`,
            )
            .join('');
        const rows = token.rows.map((row) => `<tr>${cells(row, 'td')}</tr>`).join('');
        return `<div class="table" role="region" aria-label="Table ${++tables}: ${headings.at(-1)?.text ?? 'overview'}" tabindex="0"><table><thead><tr>${cells(token.header, 'th')}</tr></thead><tbody>${rows}</tbody></table></div>`;
      },
    },
  });
  return { html: await marked.parse(body), headings };
}

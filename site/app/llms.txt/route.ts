import { allDocs } from '../../lib/docs';
import { REPO } from '../../lib/links';

export const dynamic = 'force-static';

/** A plain index for agents. The links lead to Markdown, not to HTML. */
export async function GET() {
  const raw = REPO.replace('github.com', 'raw.githubusercontent.com');
  const docs = await allDocs();
  const lines = [
    '# apiglass',
    '',
    '> Turns websites and desktop software into typed APIs that agents can call, without handing over logins.',
    '',
    '## Docs',
    '',
    ...docs.map((d) => `- [${d.title}](${raw}/main/docs/${d.slug}.md): ${d.description}`),
    '',
    '## For agents',
    '',
    `- [Skill](${raw}/main/skills/apiglass/SKILL.md): how to use apiglass from an agent`,
  ];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

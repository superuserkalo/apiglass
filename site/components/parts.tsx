import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { INSTALL } from '../lib/links';
import { Copy } from './Copy';
import { Reveal } from './Reveal';

const read = (file: string) => readFile(path.join(process.cwd(), 'lib', file), 'utf8');

export async function sizes() {
  const [payload, answer] = await Promise.all([read('payload.txt'), read('answer.txt')]);
  const [all, part] = [Buffer.byteLength(payload), Buffer.byteLength(answer)];
  return { all: all.toLocaleString('en'), part: part.toLocaleString('en'), side: Math.sqrt(part / all) };
}

/** Two squares whose areas have the proportion of the two answers. */
export async function Scale() {
  const { all, part, side } = await sizes();
  return (
    <Reveal>
      <figure className="scale">
        <div>
          <i className="whole" />
          <p>
            <b>{all} bytes</b> What the site sends
          </p>
        </div>
        <div>
          <i className="part" style={{ '--side': side } as React.CSSProperties} />
          <p>
            <b>{part} bytes</b> What the agent reads
          </p>
        </div>
        <figcaption>One real call to USAspending.gov, drawn to scale.</figcaption>
      </figure>
    </Reveal>
  );
}

const HEALED = [
  ['plain', 'getStoresMenu: moved'],
  ['del', 'GET /api/v1/stores/{storeId}/menu'],
  ['ins', 'GET /api/v2/locations/{locationId}/menu'],
  ['plain', '  new arguments: locationId'],
  ['plain', '  arguments gone: storeId'],
  ['plain', '  $.items[].name: field is gone'],
  ['plain', '  $.items[].title: new field'],
] as const;

/** What `apiglass heal` prints after a site was redeployed. */
export function Heal() {
  return (
    <Reveal className="heal-wrap">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls on a phone, so it has to be reachable by keyboard */}
      <pre className="heal" tabIndex={0}>
        <code>
          <span className="typed">$ apiglass heal shop</span>
          {'\n\n'}
          {HEALED.map(([Tag, line], n) => {
            const style = { '--n': n } as React.CSSProperties;
            return (
              <span key={line} style={style}>
                {Tag === 'plain' ? (
                  line
                ) : (
                  <>
                    {'  '}
                    <Tag>{line}</Tag>
                  </>
                )}
                {'\n'}
              </span>
            );
          })}
        </code>
      </pre>
    </Reveal>
  );
}

export function Install() {
  return (
    <div className="install">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls on a phone, so it has to be reachable by keyboard */}
      <pre tabIndex={0}>
        <code>{INSTALL}</code>
      </pre>
      <Copy text={INSTALL} label="Copy the commands" />
    </div>
  );
}

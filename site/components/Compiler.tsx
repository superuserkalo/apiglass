'use client';

import { Fragment, useId, useMemo, useRef, useState } from 'react';
import { compile } from '../../src/compile.ts';
import { operations } from '../../src/operation.ts';
import { declarations } from '../../src/typescript.ts';
import { SAMPLES, START } from '../lib/samples';

const path = (url: string) => new URL(url).pathname;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function run(on: boolean[], bodies: string[]) {
  const exchanges = SAMPLES.map((e, i) => ({ ...e, responseBody: bodies[i] })).filter((_, i) => on[i]);
  const { spec, secrets } = compile(exchanges, { name: 'shop', start: START });
  const count = operations(spec).length;
  const hidden = secrets.cookies.length + Object.values(secrets.headers).flatMap(Object.keys).length;
  return {
    types: count ? declarations('shop', spec) : '',
    status: `${plural(count, 'operation')}. ${plural(hidden, 'credential')} kept out of the spec.`,
  };
}

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Comments are the only thing worth setting apart in a type declaration this short. */
function Types({ text }: { text: string }) {
  return text.split(/(\/\*\*[\s\S]*?\*\/)/).map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts have no identity of their own
    <Fragment key={i}>{part.startsWith('/**') ? <span className="comment">{part}</span> : part}</Fragment>
  ));
}

export function Compiler() {
  const [on, setOn] = useState(SAMPLES.map(() => true));
  const [bodies, setBodies] = useState(SAMPLES.map((e) => e.responseBody!));
  const [open, setOpen] = useState(2);
  const id = useId();
  const valid = bodies.every(isJson);
  const last = useRef<ReturnType<typeof run>>(undefined);
  const result = useMemo(() => (bodies.every(isJson) ? run(on, bodies) : undefined), [on, bodies]);
  if (result) last.current = result;
  const shown = result ?? last.current!;

  return (
    <div className="compiler">
      <section className="requests" aria-labelledby={`${id}-in`}>
        <h2 id={`${id}-in`}>What the site's own page requests</h2>
        <p>Leave requests out, or edit an answer. The types follow.</p>
        <ul>
          {SAMPLES.map((e, i) => (
            <li key={e.url} data-open={open === i}>
              <label>
                <input
                  type="checkbox"
                  checked={on[i]}
                  onChange={() => setOn(on.map((v, n) => (n === i ? !v : v)))}
                />
                <span className="visually-hidden">Include </span>
                <code>
                  <b>{e.method}</b> {path(e.url)}
                </code>
              </label>
              <button
                type="button"
                aria-expanded={open === i}
                aria-controls={`${id}-${i}`}
                onClick={() => setOpen(open === i ? -1 : i)}
              >
                {open === i ? 'Close' : 'Edit'}
                <span className="visually-hidden">
                  {' '}
                  the answer to {e.method} {path(e.url)}
                </span>
              </button>
              <div id={`${id}-${i}`} hidden={open !== i}>
                <textarea
                  aria-label={`Answer to ${e.method} ${path(e.url)}`}
                  aria-invalid={!isJson(bodies[i]!)}
                  spellCheck={false}
                  rows={Math.min(12, bodies[i]!.split('\n').length)}
                  value={bodies[i]}
                  onChange={(event) => setBodies(bodies.map((v, n) => (n === i ? event.target.value : v)))}
                />
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="types" aria-labelledby={`${id}-out`}>
        <h2 id={`${id}-out`}>What your agent can call</h2>
        <p role="status">{valid ? shown.status : 'That is not valid JSON yet. Showing the last result.'}</p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
        <pre tabIndex={0}>
          <code>{shown.types ? <Types text={shown.types.trim()} /> : 'Choose at least one request.'}</code>
        </pre>
      </section>
    </div>
  );
}

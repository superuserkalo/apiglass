'use client';

import { useState } from 'react';
import { SOURCES } from '../lib/content';

/** Three real programs, and what an agent gets from each. */
export function Ask() {
  const [index, setIndex] = useState(0);
  const source = SOURCES[index]!;
  return (
    <div className="ask">
      <section className="recorded" aria-label="What was recorded" key={source.name}>
        <h2>{source.name}</h2>
        <p>{source.kind}</p>
        <ul>
          {source.operations.map(([name, writes]) => (
            <li key={name} data-used={(source.used as readonly string[]).includes(name)}>
              <code>{name}</code>
              <span>{writes ? 'asks you first' : 'reads'}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="talk" aria-label="What an agent answers">
        <div className="exchange" aria-live="polite" key={source.name}>
          <p className="question">{source.question}</p>
          <p className="ran">
            <b>Ran one script</b> {source.calls} {source.calls === 1 ? 'call' : 'calls'} to {source.name}
          </p>
          <p>{source.answer}</p>
          <table>
            <tbody>
              {source.rows.map((row, i) => (
                <tr key={row[0]} style={{ '--n': i } as React.CSSProperties}>
                  {row.map((cell) => (
                    <td key={cell}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <fieldset className="more">
          <legend>Ask something else</legend>
          {SOURCES.map((s, i) => (
            <button key={s.name} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
              {s.question}
            </button>
          ))}
        </fieldset>
      </section>
    </div>
  );
}

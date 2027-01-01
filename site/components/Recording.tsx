'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import requests from '../lib/requests.json';

interface Row {
  kind: string;
  bytes: number;
  operation?: string;
}
const ROWS = requests as Row[];
const KEPT = ROWS.map((row, index) => ({ ...row, index })).filter((r) => r.operation);
const COLUMNS = 9;
const CELL = 100;
const LINES = Math.ceil(ROWS.length / COLUMNS);
const largest = Math.sqrt(Math.max(...ROWS.map((r) => r.bytes)));
/** Area grows with size. The smallest stay large enough to see. */
const side = (bytes: number) => 13 + 79 * (Math.sqrt(bytes || 1) / largest) ** 0.62;

const USED = 'getReferencesToptierAgencies';
const ANSWER = [
  ['Health and Human Services', '3,179'],
  ['Treasury', '2,114'],
  ['Social Security Administration', '1,822'],
  ['Defense', '1,722'],
  ['Veterans Affairs', '452'],
] as const;

const vars = (values: Record<string, string | number>) => values as React.CSSProperties;

/**
 * One true recording from beginning to end. 43 requests arrive in their real order, the 9 that carry data
 * light up, two windows open over them, the 9 become operations, and an agent uses one to answer.
 * The timing is in home.css. Without motion, the last frame is simply there.
 */
export function Recording() {
  const [run, setRun] = useState(0);
  const stage = useRef<HTMLDivElement>(null);

  // Each marker in the list starts on its square, wherever that is at this screen size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new run draws new elements
  useLayoutEffect(() => {
    for (const marker of stage.current?.querySelectorAll<HTMLElement>('[data-from]') ?? []) {
      const square = stage.current!.querySelector(`[data-cell="${marker.dataset.from}"]`)!;
      const [to, from] = [marker.getBoundingClientRect(), square.getBoundingClientRect()];
      const width = (side(ROWS[Number(marker.dataset.from)]!.bytes) / CELL) * from.width;
      marker.style.setProperty('--x', `${from.left + from.width / 2 - to.left - to.width / 2}px`);
      marker.style.setProperty('--y', `${from.top + from.height / 2 - to.top - to.height / 2}px`);
      marker.style.setProperty('--s', String(width / to.width));
    }
  }, [run]);

  return (
    <div key={run}>
      <div className="stage" ref={stage}>
        <svg
          viewBox={`0 0 ${COLUMNS * CELL} ${LINES * CELL}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
        >
          {ROWS.map((row, i) => {
            const s = side(row.bytes);
            const x = (i % COLUMNS) * CELL;
            const y = Math.floor(i / COLUMNS) * CELL;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the order never changes
              <g key={i}>
                <rect data-cell={i} x={x} y={y} width={CELL} height={CELL} fill="none" />
                <rect
                  className={row.operation ? 'kept' : 'left'}
                  style={vars({ '--i': i })}
                  x={x + (CELL - s) / 2}
                  y={y + (CELL - s) / 2}
                  width={s}
                  height={s}
                />
              </g>
            );
          })}
        </svg>
        <div className="windows">
          <section className="recorded" aria-label="What was recorded on USAspending.gov">
            <h2>usaspending</h2>
            <p>One visit, {ROWS.length} requests</p>
            <ul>
              {KEPT.map((row, n) => (
                <li key={row.operation} data-used={row.operation === USED} style={vars({ '--n': n })}>
                  <i data-from={row.index} />
                  <code>{row.operation}</code>
                </li>
              ))}
            </ul>
          </section>
          <section className="talk" aria-label="What an agent answers about USAspending.gov">
            <div className="exchange">
              <p className="question">Which agencies committed the most money in 2026?</p>
              <p className="ran">
                <b>Ran one script</b> and read 342 of 53,091 bytes
              </p>
              <p>These five, in billions of dollars:</p>
              <table>
                <tbody>
                  {ANSWER.map(([agency, amount], n) => (
                    <tr key={agency} style={vars({ '--n': n })}>
                      <td>{agency}</td>
                      <td>{amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
      <div className="caption">
        <p>A real recording of USAspending.gov, from the first request to the answer.</p>
        <button type="button" onClick={() => setRun(run + 1)}>
          Play again
        </button>
      </div>
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { Approval } from '../components/Approval';
import { Ask } from '../components/Ask';
import { Footer, Header } from '../components/Chrome';
import { Compiler } from '../components/Compiler';
import { Heal, Install, Scale } from '../components/parts';
import { Recording } from '../components/Recording';
import { Reveal } from '../components/Reveal';
import { CASES, LIMITS, PROMISE, QUESTIONS, RECIPE, SCRIPT } from '../lib/content';
import { highlight } from '../lib/highlight';
import './home.css';

export const metadata: Metadata = { alternates: { canonical: '/' } };

/**
 * Each case acted out with the squares from the recording: x, y, size, tone, and where the square
 * comes from. Tone 0 is the background, 1 the one that matters, 2 the place it left.
 */
type Square = [number, number, number, 0 | 1 | 2, [number, number]?];
const SIGNS: Record<string, Square[]> = {
  'The session expires': [
    [0, 0, 20, 0],
    [24, 0, 20, 0],
    [48, 0, 20, 0],
    [72, 0, 20, 0],
    [0, 24, 20, 0],
    [24, 24, 20, 0],
    [48, 24, 20, 1, [48, 0]],
  ],
  'A token changes every time': [
    [0, 36, 8, 0],
    [14, 30, 14, 0],
    [34, 22, 22, 0],
    [62, 12, 32, 1, [-62, 24]],
  ],
  'The site refuses plain HTTP': [
    [40, 0, 12, 0],
    [40, 16, 12, 0],
    [40, 32, 12, 0],
    [0, 12, 20, 2],
    [72, 12, 20, 1, [-72, 0]],
  ],
  'A field disappears': [
    [0, 0, 20, 0],
    [24, 0, 20, 0],
    [48, 0, 20, 2],
    [72, 0, 20, 0],
    [0, 24, 20, 0],
    [24, 24, 20, 0],
    [48, 24, 20, 0],
    [72, 24, 20, 0],
  ],
  'The endpoint moves': [
    [0, 0, 20, 0],
    [24, 0, 20, 2],
    [0, 24, 20, 0],
    [24, 24, 20, 0],
    [72, 24, 20, 1, [-48, -24]],
  ],
  'A CAPTCHA appears': [
    [30, 0, 44, 0],
    [0, 14, 16, 1, [-40, 0]],
  ],
};
const TONE = ['rest', 'lit', 'gone'] as const;

export default async function Home() {
  const [script, recipe] = await Promise.all([highlight(SCRIPT, 'ts'), highlight(RECIPE, 'yaml')]);
  return (
    <>
      <div className="dark">
        <Header />
      </div>
      <main id="main">
        <div className="dark">
          <section className="hero w">
            <div className="split opening">
              <h1>An API for software without one</h1>
              <div>
                <p>{PROMISE}</p>
                <div className="actions">
                  <Link className="button" href="/docs/quick-start">
                    Record your first site
                  </Link>
                  <Link className="button quiet" href="/docs/agents">
                    Connect an agent
                  </Link>
                </div>
              </div>
            </div>
            <Recording />
          </section>
        </div>

        <section className="light">
          <div className="w band">
            <Reveal className="split head">
              <h2>Agents read answers, not payloads</h2>
              <p>
                Your agent writes one short script. It runs in a sandbox, picks out what was asked, and leaves
                the rest behind. You pay for the answer, not for everything around it.{' '}
                <Link href="/docs/agents">How that works</Link>
              </p>
            </Reveal>
            <div className="panels">
              <div className="panel" dangerouslySetInnerHTML={{ __html: script }} />
              <div className="panel white">
                <Scale />
              </div>
            </div>
          </div>
        </section>

        <section className="dark">
          <div className="w band">
            <Reveal className="split head">
              <h2>It keeps working after the demo</h2>
              <p>
                Finding an API is the easy part. These six things break it later, and this is what happens
                then. <Link href="/docs/production">Read how</Link>
              </p>
            </Reveal>
            <ul className="signs">
              {CASES.map(([when, then]) => (
                <li key={when}>
                  <Reveal>
                    <svg viewBox="0 0 96 46" aria-hidden="true">
                      {SIGNS[when]!.map(([x, y, s, tone, from = [0, 0]], n) => {
                        const inset = tone === 2 ? 1.5 : 0;
                        return (
                          <rect
                            key={`${x}-${y}`}
                            className={TONE[tone]}
                            x={x + inset}
                            y={y + inset}
                            width={s - 2 * inset}
                            height={s - 2 * inset}
                            style={
                              {
                                '--n': n,
                                '--dx': `${from[0]}px`,
                                '--dy': `${from[1]}px`,
                              } as React.CSSProperties
                            }
                          />
                        );
                      })}
                    </svg>
                  </Reveal>
                  <h3>{when}</h3>
                  <p>{then}</p>
                </li>
              ))}
            </ul>
            <Heal />
          </div>
        </section>

        <section className="light">
          <div className="w band">
            <Reveal className="split head">
              <h2>Websites, windows and command lines</h2>
              <p>
                A site with a login, an old Windows program and a tool made for a printer. Your agent calls
                all three the same way. <Link href="/docs/desktop">How desktop software works</Link>
              </p>
            </Reveal>
            <Ask />
            <div className="panels">
              <div className="panel" dangerouslySetInnerHTML={{ __html: recipe }} />
              <div className="panel beside">
                <h3>Describe an old program once</h3>
                <p>
                  Say which controls to use, by the names a screen reader sees. Moving or resizing the window
                  changes nothing. Before the first run, apiglass shows you every step and asks.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="dark">
          <div className="w band">
            <Reveal className="split head">
              <h2>Your login never leaves you</h2>
              <p>
                An agent with full access to your shell can still read what you can read.{' '}
                <Link href="/docs/security">What this protects, and what not</Link>
              </p>
            </Reveal>
            <div className="panels">
              <figure
                className="nest"
                aria-label="Your computer contains apiglass, which holds your login. The agent's script sits beside it and holds nothing."
              >
                <figcaption>Your computer</figcaption>
                <div className="inner">
                  <span>apiglass</span>
                  <i>Your login</i>
                </div>
                <div className="inner empty">
                  <span>The agent's script</span>
                  <p>Sees your APIs, and nothing else</p>
                </div>
              </figure>
              <Approval />
            </div>
            <ul className="three">
              <li>
                <h3>Encrypted on your computer</h3>
                <p>The key is in your system keychain. The spec holds no credentials, so you can share it.</p>
              </li>
              <li>
                <h3>Added outside the sandbox</h3>
                <p>The agent's script cannot see it. If a site repeats a token, it is hidden.</p>
              </li>
              <li>
                <h3>Changes wait for your yes</h3>
                <p>Orders, edits and deletes show you every detail first. One yes covers one call.</p>
              </li>
            </ul>
          </div>
        </section>

        <section className="light">
          <div className="w band">
            <Reveal className="split head">
              <h2>Compiled, not guessed</h2>
              <p>
                No model is involved. The same recording always gives the same API, so you can review it,
                commit it and trust it.
              </p>
            </Reveal>
            <Compiler />
          </div>
        </section>

        <section className="grey" id="limits">
          <div className="w band">
            <Reveal className="split head">
              <h2>Where it stops</h2>
              <p>
                Better to know now than after an afternoon. <Link href="/docs/limits">The full list</Link>
              </p>
            </Reveal>
            <ul className="three">
              {LIMITS.map(([title, body]) => (
                <li key={title}>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="light">
          <div className="w band split top">
            <h2>Questions</h2>
            <div className="questions">
              {QUESTIONS.map(([question, answer], i) => (
                <details key={question} name="questions" open={i === 0}>
                  <summary>{question}</summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="signal">
          <div className="w band split">
            <div>
              <h2>Record one site and see</h2>
              <p>You need Node.js 22.18 or newer, and Chrome or Edge.</p>
            </div>
            <Install />
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { Footer, Header } from '../components/Chrome';
import { Compiler } from '../components/Compiler';
import { Copy } from '../components/Copy';
import { highlight } from '../lib/highlight';
import { INSTALL, REPO } from '../lib/links';

export const metadata: Metadata = { alternates: { canonical: '/' } };

const SCRIPT = `const { results } = await usaspending.getReferencesToptierAgencies();

return results
  .sort((a, b) => b.obligated_amount - a.obligated_amount)
  .slice(0, 5)
  .map((a) => ({
    agency: a.agency_name,
    obligatedBillions: Math.round(a.obligated_amount / 1e9),
  }));`;

const HARD_PARTS = [
  [
    'The session expires',
    "apiglass lets the site's own page renew it in your saved browser profile, then tries again.",
  ],
  [
    'A token changes on every request',
    'It is fetched fresh from the place where the recording first saw it.',
  ],
  ['The site refuses plain HTTP', 'The same request is sent from a real page in your own Chrome.'],
  [
    'A field quietly disappears',
    'Every answer is compared with the recorded shape. The caller is told, together with the data.',
  ],
  [
    'A redeploy moves the endpoint',
    'One command finds it again by the shape of its answers, and tests it before keeping it.',
  ],
  ['A CAPTCHA or second factor appears', 'apiglass stops and asks you. It does not try to get around it.'],
] as const;

const RECIPE = `apiglass: 1
name: stockroom
app:
  windows: { title: Stockroom }
operations:
  findParts:
    summary: Search the parts list.
    effect: read
    params: { name: { type: string } }
    ui:
      steps:
        - set: { id: txtName }
          value: "{name}"
        - click: { id: btnFind }
        - readTable: { id: lstParts }
          as: rows`;

const CALL = `$ apiglass call stockroom findParts --name bolt

{
  "rows": [
    { "Part": "B-100", "Name": "Hex bolt", "Stock": "420" },
    { "Part": "B-220", "Name": "Carriage bolt", "Stock": "75" }
  ]
}`;

const LIMITS = [
  [
    'Private APIs make no promises',
    'A site can change at any time. Checks and repairs make that shorter, not impossible. If there is an official API, use it.',
  ],
  [
    'People are asked, not imitated',
    'No CAPTCHA solving, no faked fingerprints, no rotating proxies. Some sites will refuse, and that is their answer.',
  ],
  [
    'Some pages have nothing behind them',
    'If the server sends finished HTML, there is no request to record. apiglass reads embedded data, not the rest of the page.',
  ],
  [
    'Pixels cannot be read',
    'Citrix and remote desktop windows are only pictures. Run apiglass inside the remote machine instead.',
  ],
  ['Window control needs macOS or Windows', 'Programs with a command line work everywhere.'],
  [
    'Terms of service still apply',
    'Calling a private API can break them. Use apiglass for your own accounts and your own data.',
  ],
] as const;

const QUESTIONS: [string, React.ReactNode][] = [
  [
    'Do I need an AI model or an API key?',
    'No. Compiling a recording uses no model, and the same recording always gives the same result. You only need an agent if you want one to make the calls.',
  ],
  [
    'Which agents does it work with?',
    <>
      Any MCP client, including Claude Code, Codex and OpenCode. Agents with a shell can use the command line
      instead. <Link href="/docs/agents">How to connect one</Link>.
    </>,
  ],
  [
    'Does it send anything to you?',
    'No. There is no account, no server and no telemetry. Requests go from your computer straight to the site.',
  ],
  [
    'How is it different from similar tools?',
    <>
      reverse-api-engineer uses a coding agent to write you a client, which is the better choice if you want
      code to keep. Unbrowse learns routes as an agent browses, and can share them. apiglass compiles a spec
      without a model, covers desktop software too, and keeps your login outside the sandbox where the agent's
      code runs.
    </>,
  ],
  [
    'Is it finished?',
    <>
      It is a first release. It is tested on Linux, macOS and Windows, and the format may still change before
      1.0. The <a href={`${REPO}/blob/main/CHANGELOG.md`}>changelog</a> will say when it does.
    </>,
  ],
];

export default async function Home() {
  const [script, recipe, call] = await Promise.all([
    highlight(SCRIPT, 'ts'),
    highlight(RECIPE, 'yaml'),
    highlight(CALL, 'text'),
  ]);
  return (
    <>
      <Header />
      <main id="main">
        <section className="hero grid">
          <h1>An API for software without one</h1>
          <div className="lead">
            <p>
              apiglass turns websites and old desktop programs into typed operations your agents can call.
              Your logins stay with you.
            </p>
            <div className="actions">
              <Link className="button" href="/docs/quick-start">
                Record your first site
              </Link>
              <a href={REPO}>View the source</a>
            </div>
          </div>
        </section>

        <div className="wide">
          <Compiler />
          <p className="caption">
            This is the real compiler, running in your browser on requests from the demo shop.
          </p>
        </div>

        <section className="grid band">
          <div className="intro">
            <h2>Agents read answers, not payloads</h2>
            <p>
              Private APIs send everything a page might need. An agent with apiglass gets two tools, writes
              one short script, and sees only what the script returns.
            </p>
            <p>
              The script runs in a WebAssembly sandbox. It can call your APIs, and nothing else.{' '}
              <Link href="/docs/agents">How Code Mode works</Link>.
            </p>
          </div>
          <div className="main">
            <figure className="sizes">
              <dl>
                <div>
                  <dt>What the endpoint sends</dt>
                  <dd>
                    <span className="bar-full" /> 53,091 bytes
                  </dd>
                </div>
                <div>
                  <dt>What the agent reads</dt>
                  <dd>
                    <span className="bar-small" /> 342 bytes
                  </dd>
                </div>
              </dl>
              <figcaption>
                Bars are to scale. Measured on USAspending.gov on 1 January 2027, with the script below.
              </figcaption>
            </figure>
            <div dangerouslySetInnerHTML={{ __html: script }} />
          </div>
        </section>

        <section className="field">
          <div className="grid band">
            <div className="intro">
              <h2>Finding the API is the easy part</h2>
              <p>
                Keeping them working is the rest of the job.{' '}
                <Link href="/docs/production">Read how each case is handled</Link>.
              </p>
            </div>
            <dl className="main cases">
              {HARD_PARTS.map(([when, then]) => (
                <div key={when}>
                  <dt>{when}</dt>
                  <dd>{then}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="grid band">
          <div className="above">
            <h2>Old desktop programs work too</h2>
            <p>
              Most have a command line, or a window that a screen reader can use. Describe either one in a
              short file, and agents call it like any website.{' '}
              <Link href="/docs/desktop">How recipes work</Link>.
            </p>
          </div>
          <div className="half">
            <h3>You describe the steps</h3>
            <div dangerouslySetInnerHTML={{ __html: recipe }} />
          </div>
          <div className="half">
            <h3>Anyone can call it</h3>
            <div dangerouslySetInnerHTML={{ __html: call }} />
            <p>
              Controls are found by id, name and role, never by position. Before the first run, apiglass shows
              you every step and asks. If the file changes, it asks again.
            </p>
          </div>
        </section>

        <section className="grid band">
          <div className="intro">
            <h2>Your agent never holds your login</h2>
            <p>
              Credentials are encrypted on your computer, with the key in your system keychain. They are added
              to a request after it has left the sandbox.
            </p>
            <p>
              An agent with full access to your shell can still read what you can read.{' '}
              <Link href="/docs/security">What this does and does not protect</Link>.
            </p>
          </div>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
          <section className="main table" aria-label="Who can see what" tabIndex={0}>
            <table className="who">
              <thead>
                <tr>
                  <td />
                  <th scope="col">Your login</th>
                  <th scope="col">Full answers</th>
                  <th scope="col">Changing data</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Your agent</th>
                  <td data-label="Your login">Never</td>
                  <td data-label="Full answers">Only what the script returns</td>
                  <td data-label="Changing data">Asks you first</td>
                </tr>
                <tr>
                  <th scope="row">The script it writes</th>
                  <td data-label="Your login">Never</td>
                  <td data-label="Full answers">Yes, with tokens hidden</td>
                  <td data-label="Changing data">Stops until you answer</td>
                </tr>
                <tr>
                  <th scope="row">apiglass on your computer</th>
                  <td data-label="Your login">Yes, encrypted on disk</td>
                  <td data-label="Full answers">Yes</td>
                  <td data-label="Changing data">After you approve</td>
                </tr>
                <tr>
                  <th scope="row">The spec you can share</th>
                  <td data-label="Your login">Never</td>
                  <td data-label="Full answers">Names and types only</td>
                  <td data-label="Changing data">Cannot allow itself</td>
                </tr>
              </tbody>
            </table>
          </section>
        </section>

        <section className="tint" id="limits">
          <div className="grid band">
            <div className="above">
              <h2>Where it stops</h2>
              <p>
                Better to know now than after an afternoon. <Link href="/docs/limits">The full list</Link>.
              </p>
            </div>
            <ul className="limits">
              {LIMITS.map(([title, body]) => (
                <li key={title}>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="grid band">
          <h2 className="intro">Questions</h2>
          <div className="main questions">
            {QUESTIONS.map(([question, answer]) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="field">
          <div className="grid band close">
            <h2>Record one site and see</h2>
            <div className="install">
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so it has to be reachable by keyboard */}
              <pre className="code" tabIndex={0}>
                <code>{INSTALL}</code>
              </pre>
              <Copy text={INSTALL} label="Copy the commands" />
              <p>
                Needs Node.js 22.18 or newer, and Chrome or Edge. Then follow the{' '}
                <Link href="/docs/quick-start">quick start</Link>.
              </p>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

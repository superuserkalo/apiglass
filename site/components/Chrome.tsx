import Link from 'next/link';
import { REPO } from '../lib/links';

export function Header() {
  return (
    <header className="bar w">
      <Link href="/" className="wordmark">
        apiglass
      </Link>
      <nav aria-label="Main">
        <Link href="/docs/quick-start">Docs</Link>
        <Link href="/docs/security">Security</Link>
        <Link href="/docs/limits">Limits</Link>
        <a href={REPO}>GitHub</a>
      </nav>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="w">
        <p className="wordmark">apiglass</p>
        <nav aria-label="Documentation">
          <h2>Learn</h2>
          <Link href="/docs/quick-start">Quick start</Link>
          <Link href="/docs/agents">Connect an agent</Link>
          <Link href="/docs/desktop">Desktop software</Link>
          <Link href="/docs/cli">Commands</Link>
        </nav>
        <nav aria-label="Project">
          <h2>Take part</h2>
          <a href={REPO}>Source code</a>
          <a href={`${REPO}/issues`}>Issues</a>
          <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contributing</a>
          <a href={`${REPO}/blob/main/CHANGELOG.md`}>Changelog</a>
        </nav>
        <p className="legal">
          Open source under the MIT licence. Not affiliated with the OpenAPI Initiative.
        </p>
      </div>
    </footer>
  );
}

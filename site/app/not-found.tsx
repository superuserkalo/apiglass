import Link from 'next/link';
import { Footer, Header } from '../components/Chrome';

export default function NotFound() {
  return (
    <>
      <Header />
      <main id="main" className="hero grid">
        <h1>This page does not exist</h1>
        <div className="lead">
          <p>It may have moved. The documentation is a good place to look.</p>
          <div className="actions">
            <Link className="button" href="/docs/quick-start">
              Open the docs
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}

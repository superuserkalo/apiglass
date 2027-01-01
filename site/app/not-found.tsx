import Link from 'next/link';
import { Footer, Header } from '../components/Chrome';

export default function NotFound() {
  return (
    <>
      <Header />
      <main id="main" className="missing w">
        <h1>This page does not exist</h1>
        <p>It may have moved. The documentation is a good place to look.</p>
        <Link className="button" href="/docs/quick-start">
          Open the docs
        </Link>
      </main>
      <Footer />
    </>
  );
}

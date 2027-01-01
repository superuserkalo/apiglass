import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Footer, Header } from '../../../components/Chrome';
import { allDocs, render } from '../../../lib/docs';
import { REPO } from '../../../lib/links';

export const dynamicParams = false;

export const generateStaticParams = async () => (await allDocs()).map(({ slug }) => ({ slug }));

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const doc = (await allDocs()).find((d) => d.slug === slug);
  return { title: doc?.title, description: doc?.description, alternates: { canonical: `/docs/${slug}` } };
}

export default async function DocPage({ params }: Props) {
  const { slug } = await params;
  const docs = await allDocs();
  const index = docs.findIndex((d) => d.slug === slug);
  const doc = docs[index];
  if (!doc) notFound();
  const { html, headings } = await render(doc.body);
  const next = docs[index + 1];
  const links = docs.map((d) => (
    <li key={d.slug}>
      <Link href={`/docs/${d.slug}`} aria-current={d.slug === slug ? 'page' : undefined}>
        {d.title}
      </Link>
    </li>
  ));
  return (
    <>
      <Header />
      <div className="grid docs">
        <nav className="side" aria-label="Documentation pages">
          <ul>{links}</ul>
        </nav>
        <details className="side-small">
          <summary>All pages</summary>
          <ul>{links}</ul>
        </details>
        <main id="main" className="article">
          <h1>{doc.title}</h1>
          <p className="summary">{doc.description}</p>
          <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />
          <p className="after">
            {next && (
              <Link className="button" href={`/docs/${next.slug}`}>
                Next: {next.title}
              </Link>
            )}
            <a href={`${REPO}/blob/main/docs/${slug}.md`}>Improve this page</a>
          </p>
        </main>
        {headings.length > 2 && (
          <nav className="contents" aria-label="On this page">
            <p>On this page</p>
            <ul>
              {headings.map((h) => (
                <li key={h.id}>
                  <a href={`#${h.id}`}>{h.text}</a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      <Footer />
    </>
  );
}

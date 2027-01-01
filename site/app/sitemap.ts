import type { MetadataRoute } from 'next';
import { allDocs } from '../lib/docs';
import { SITE } from '../lib/links';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [{ url: SITE }, ...(await allDocs()).map(({ slug }) => ({ url: `${SITE}/docs/${slug}` }))];
}

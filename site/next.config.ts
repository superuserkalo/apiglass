import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // The home page runs the real compiler from ../src, and the docs come from ../docs.
  turbopack: {
    root: path.join(import.meta.dirname, '..'),
    // The compiler imports this. Here it has to come from the site's own packages.
    resolveAlias: { tldts: './node_modules/tldts' },
  },
  outputFileTracingRoot: path.join(import.meta.dirname, '..'),
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default config;

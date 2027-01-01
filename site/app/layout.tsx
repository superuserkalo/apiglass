import type { Metadata, Viewport } from 'next';
import { Host_Grotesk, JetBrains_Mono } from 'next/font/google';
import { SITE } from '../lib/links';
import './globals.css';

const text = Host_Grotesk({ subsets: ['latin'], variable: '--font-text' });
const code = JetBrains_Mono({ subsets: ['latin'], variable: '--font-code', weight: ['400', '700'] });

const description =
  'Turn websites and old desktop software into typed APIs your agents can call, without handing over your logins. Open source.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: 'apiglass: an API for software without one', template: '%s | apiglass' },
  description,
  openGraph: { type: 'website', siteName: 'apiglass', description, url: SITE },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = { themeColor: '#ffffff', colorScheme: 'light' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${code.variable}`}>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}

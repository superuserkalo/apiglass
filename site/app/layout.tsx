import type { Metadata, Viewport } from 'next';
import { Geist_Mono, Host_Grotesk } from 'next/font/google';
import { SITE } from '../lib/links';
import './globals.css';

const text = Host_Grotesk({ subsets: ['latin'], variable: '--font-text' });
const code = Geist_Mono({ subsets: ['latin'], variable: '--font-code' });

const description =
  'Turn websites and old desktop software into typed APIs your agents can call, without handing over your logins. Open source.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: 'apiglass: an API for software without one', template: '%s | apiglass' },
  description,
  openGraph: { type: 'website', siteName: 'apiglass', description, url: SITE },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = { themeColor: '#0b0d0e', colorScheme: 'light' };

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

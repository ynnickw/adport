import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import './sign-in.css';
import './phone.css';
import { ToastProvider } from '@/components/ui/toast';

// Same faces as adport.dev, self-hosted so the CSP stays font-src 'self'.
const overpass = localFont({
  src: './fonts/overpass-latin-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-overpass',
  display: 'swap',
});
const overpassMono = localFont({
  src: './fonts/overpass-mono-latin-wght-normal.woff2',
  weight: '300 700',
  variable: '--font-overpass-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'Adport', template: '%s · Adport' },
  description: 'Securely connect, report on, and manage advertising accounts from any AI agent.',
  // Safari on iPhone would turn account numbers into phone links.
  formatDetection: { telephone: false, date: false, address: false, email: false },
};

// The page reaches under the home indicator, so the bar at the bottom can pad itself clear of it.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: [{ media: '(max-width: 880px)', color: '#f7f7f5' }] };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${overpass.variable} ${overpassMono.variable}`}>
      <body><ToastProvider>{children}</ToastProvider></body>
    </html>
  );
}

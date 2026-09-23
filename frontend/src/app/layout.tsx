import type { Metadata } from 'next';
import { Inter, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';

const sans = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const display = Plus_Jakarta_Sans({ subsets: ['latin'], variable: '--font-display', display: 'swap' });

const ORG = process.env.NEXT_PUBLIC_ORG_NAME || 'Graphic Era University';

export const metadata: Metadata = {
  title: `Examination Duty Portal — ${ORG}`,
  description: 'Internal invigilation duty portal. Access is restricted to authorised staff.',
  // This is a closed system for a known roster; there is nothing here for a
  // search engine to index, and the login page should not be a discoverable
  // target.
  robots: { index: false, follow: false, nocache: true },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable}`}>
      <body className="antialiased font-sans">{children}</body>
    </html>
  );
}

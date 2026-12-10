import type { Metadata } from "next";
import Link from "next/link";
import { Barlow, Sofia_Sans_Extra_Condensed } from "next/font/google";
import "./globals.css";

const display = Sofia_Sans_Extra_Condensed({ subsets: ["latin"], weight: ["200", "400"], variable: "--nf-display" });
const body = Barlow({ subsets: ["latin"], weight: ["300", "400", "500"], variable: "--nf-body" });

export const metadata: Metadata = {
  title: "Cut review",
  description: "Timecoded AI notes on microdrama cuts, tracked across versions and checked against strategist notes.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <header className="topbar">
          <Link href="/" className="wordmark" aria-label="Cut review, all episodes">
            Cut review
          </Link>
          <nav aria-label="Main">
            <Link href="/">Episodes</Link>
            <Link href="/method">How it scores</Link>
            <Link href="/runs">Runs</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}

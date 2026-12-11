import type { Metadata } from "next";
import Link from "next/link";
import { Barlow, Sofia_Sans_Extra_Condensed } from "next/font/google";
import "./globals.css";

const display = Sofia_Sans_Extra_Condensed({ subsets: ["latin"], weight: ["200", "400"], variable: "--nf-display" });
const body = Barlow({ subsets: ["latin"], weight: ["300", "400", "500"], variable: "--nf-body" });

export const metadata: Metadata = {
  title: "Cut review",
  description: "Timecoded AI review notes for vertical microdrama episodes.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <a className="skip" href="#content">Skip to content</a>
        <header className="topbar">
          <Link href="/" className="wordmark" aria-label="Cut review, new review">
            Cut review
          </Link>
          <nav aria-label="Main">
            <Link href="/">New review</Link>
            <Link href="/reviews">Reviews</Link>
            <Link href="/method">How it works</Link>
          </nav>
        </header>
        <div id="content">{children}</div>
      </body>
    </html>
  );
}

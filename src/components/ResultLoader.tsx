"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ReviewResult } from "@/review/schema";
import { ResultView } from "./ResultView";

// A review opened from the list or a link: the notes from storage, the video from the playback copy.
export function ResultLoader({ id }: { id: string }) {
  const [r, setR] = useState<ReviewResult | null | undefined>(undefined);
  const [src, setSrc] = useState<string | null>(`/api/media/${id}`);
  const [current, setCurrent] = useState<string | null>(null); // the pipeline version the server runs now
  useEffect(() => { fetch(`/api/review/${id}`).then((x) => { setCurrent(x.headers.get("X-Pipeline-Version")); return x.ok ? x.json() : null; }).then(setR).catch(() => setR(null)); }, [id]);
  if (r === undefined) return <Opening />;
  if (r === null) return <main className="page"><div className="empty"><p className="row-title">This review is not here</p><p>It was deleted, or the link is wrong.</p><p><Link className="btn" href="/reviews">See all reviews</Link></p></div></main>;
  return <ResultView result={r} src={src} current={current} onFile={setSrc} />;
}

// The shape of the review screen while its notes are on the way, so nothing jumps when they land.
export function Opening() {
  return (
    <main className="rv-result rv-opening" aria-busy="true">
      <header className="rv-head"><div className="rv-title"><span className="rv-sk" style={{ width: "min(60vw, 26rem)", height: "2rem" }} /><span className="rv-sk" style={{ width: "16rem", height: "0.9rem" }} /></div></header>
      <div className="rv-tl"><div className="rv-tl-plot rv-sk" /></div>
      <div className="rv-grid">
        <section className="rv-player"><div className="rv-screen" data-wait="true"><p className="rv-wait" role="status">Opening the review</p></div></section>
        <section className="rv-notes">
          <div className="rv-filters"><span className="rv-sk" style={{ width: "9rem", height: "32px" }} /></div>
          <div className="rv-scroll" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="rv-shot">
                <span className="rv-shot-blank rv-sk" />
                <div className="rv-list">{[0, 1].map((k) => <div key={k} className="rv-note"><span className="rv-sk" style={{ height: "28px", marginLeft: "var(--space-xs)" }} /><div className="rv-body"><span className="rv-sk" style={{ width: "8rem", height: "0.8rem" }} /><span className="rv-sk" style={{ width: `${70 - ((i + k) % 3) * 12}%`, height: "1rem" }} /></div></div>)}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

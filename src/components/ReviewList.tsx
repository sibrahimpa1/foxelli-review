"use client";
// The reviews kept in this workspace, as cards: poster frame, name and the numbers that matter.
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ReviewSummary } from "@/review/schema";
import { clock, count, when } from "@/lib/review-ui";

export function ReviewList({ limit, heading }: { limit?: number; heading?: string }) {
  const [rows, setRows] = useState<ReviewSummary[] | null | undefined>(undefined);
  useEffect(() => { fetch("/api/reviews").then((r) => (r.ok ? r.json() : null)).then(setRows).catch(() => setRows(null)); }, []);
  const embedded = limit !== undefined;
  if (rows === undefined) {
    return embedded ? null : (
      <div className="eps" role="status" aria-label="Loading the reviews">
        {[0, 1, 2].map((i) => <div key={i} className="ep-card rv-card" aria-hidden="true"><span className="rv-thumb rv-sk" /><div className="rv-sk-lines"><span className="rv-sk" style={{ width: "70%", height: "1.4rem" }} /><span className="rv-sk" style={{ width: "55%" }} /><span className="rv-sk" style={{ width: "45%" }} /><span className="rv-sk" style={{ width: "50%" }} /></div></div>)}
      </div>
    );
  }
  if (rows === null) return embedded ? null : <p className="rv-error" role="alert">The list of reviews could not be loaded. Reload the page to try again.</p>;
  if (!rows.length) {
    return embedded ? null : (
      <div className="empty">
        <p className="row-title">No reviews yet</p>
        <p>Every episode reviewed here is kept with its notes and a playback copy, so nobody has to run the same cut twice.</p>
        <p><Link className="btn btn--primary" href="/">Review an episode</Link></p>
      </div>
    );
  }
  const shown = embedded ? rows.slice(0, limit) : rows;
  return (
    <section className="rv-history" aria-labelledby={heading ? "rv-history-h" : undefined}>
      {heading && (
        <div className="rv-history-head">
          <h2 id="rv-history-h">{heading}</h2>
          {rows.length > shown.length && <Link href="/reviews">All {rows.length} reviews</Link>}
        </div>
      )}
      <div className="eps">{shown.map((r) => <Card key={r.id} r={r} />)}</div>
    </section>
  );
}

function Card({ r }: { r: ReviewSummary }) {
  const [thumb, setThumb] = useState(true);
  const top = Object.entries(r.categories).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c, n]) => `${c} ${n}`).join(", ");
  return (
    <Link className="ep-card rv-card" href={`/r/${r.id}`}>
      <span className="rv-thumb">
        {thumb && <img src={`/api/thumb/${r.id}`} width={120} height={213} alt="" loading="lazy" onError={() => setThumb(false)} />}
      </span>
      <div>
        <div className="row-title">{r.name}</div>
        <dl>
          <dt>Reviewed</dt><dd>{when(r.createdAt)}</dd>
          <dt>Length</dt><dd>{clock(r.duration)}, {count(r.shots, "shot")}</dd>
          <dt>Notes</dt><dd>{r.notes}, {r.critical} critical{r.partial ? ", incomplete" : ""}</dd>
          {top && <><dt>Most notes</dt><dd>{top}</dd></>}
        </dl>
        <p className="open">Open the review</p>
      </div>
    </Link>
  );
}

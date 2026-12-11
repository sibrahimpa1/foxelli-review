"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ReviewResult } from "@/review/schema";
import { ResultView } from "./ResultView";

// A review opened from the list or a link: the notes from storage, the video from the playback copy.
export function ResultLoader({ id }: { id: string }) {
  const [r, setR] = useState<ReviewResult | null | undefined>(undefined);
  const [src, setSrc] = useState<string | null>(`/api/media/${id}`);
  useEffect(() => { fetch(`/api/review/${id}`).then((x) => (x.ok ? x.json() : null)).then(setR).catch(() => setR(null)); }, [id]);
  if (r === undefined) return <main className="page"><p className="muted" role="status">Loading the review</p></main>;
  if (r === null) return <main className="page"><div className="empty"><p className="row-title">This review is not here</p><p>It was deleted, or the link is wrong.</p><p><Link className="btn" href="/reviews">See all reviews</Link></p></div></main>;
  return <ResultView result={r} src={src} onFile={setSrc} />;
}

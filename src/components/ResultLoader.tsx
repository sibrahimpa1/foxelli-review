"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ReviewResult } from "@/review/schema";
import { ReviewApp } from "./ReviewApp";

export function ResultLoader({ id }: { id: string }) {
  const [r, setR] = useState<ReviewResult | null | undefined>(undefined);
  useEffect(() => { fetch(`/api/review/${id}`).then((x) => (x.ok ? x.json() : null)).then(setR).catch(() => setR(null)); }, [id]);
  if (r === undefined) return <main className="page"><p className="muted">Loading the review</p></main>;
  if (r === null) return <main className="page"><p>This review is not stored any more (results are kept for 7 days).</p><p><Link href="/">Review an episode</Link></p></main>;
  return <ReviewApp initial={r} />;
}

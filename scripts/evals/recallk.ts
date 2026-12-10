// Recall@k: how many strategist notes are matched by the AI's top-k notes on each cut.
// Ranking (what the app's Top-N list would show first): severity must > should > nit, then how many review passes
// raised the note (`passes` from merge.ts, or `sources` length), then time. Audio-pass notes carry no pass count and rank as 1.
// Uses the run's best match kind (majority of judge repeats if present, else the default _match2).
// Usage: node scripts/evals/recallk.ts --run r5-audio [--kind maj|single] [--k 10,20] [--split dev|test|all]
import { existsSync } from "node:fs";
import { readJSON } from "../lib.ts";
import { loadRun, realNotes, realFor, matchFile, bestKind, inSplit, cutKey, pct, type Grade, type MatchKind, type SplitName } from "./split.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEV: Record<string, number> = { must: 0, should: 1, nit: 2 };
const passesOf = (n: any) => (Array.isArray(n.sources) ? n.sources.length : Number.isFinite(n.passes) ? n.passes : 1);

export function rankNotes(notes: any[]): number[] {
  return notes.map((n, i) => ({ n, i }))
    .sort((x, y) => (SEV[x.n.sev] ?? 1) - (SEV[y.n.sev] ?? 1) || passesOf(y.n) - passesOf(x.n) || x.n.time - y.n.time || x.i - y.i)
    .map((x) => x.i);
}

export function recallAtK(run: string, kind: MatchKind = bestKind(run), ks = [10, 20], s: SplitName = "all") {
  const all = realNotes();
  let notes = 0, aiTotal = 0;
  const same: Record<number, number> = {}, moment: Record<number, number> = {};
  let sameAll = 0, momentAll = 0;
  const perCut: { cut: string; notes: number; ai: number; [k: string]: number | string }[] = [];
  for (const c of loadRun(run)) {
    const real = realFor(all, c);
    if (!real.length || !inSplit(c.series, s)) continue;
    const mf = matchFile(run, c.file, kind);
    const g: Grade[] = existsSync(mf) ? readJSON<Grade[]>(mf) : [];
    const rank = rankNotes(c.notes), pos = new Map(rank.map((a, r) => [a, r]));
    notes += real.length; aiTotal += c.notes.length;
    const row: any = { cut: cutKey(c), notes: real.length, ai: c.notes.length };
    for (const k of ks) {
      const top = (m: Grade) => (pos.get(m.a) ?? Infinity) < k;
      const sh = new Set(g.filter((m) => m.grade === "same" && top(m)).map((m) => m.h)).size;
      const mh = new Set(g.filter((m) => (m.grade === "same" || m.grade === "related") && top(m)).map((m) => m.h)).size;
      same[k] = (same[k] ?? 0) + sh; moment[k] = (moment[k] ?? 0) + mh;
      row[`same@${k}`] = sh;
    }
    sameAll += new Set(g.filter((m) => m.grade === "same").map((m) => m.h)).size;
    momentAll += new Set(g.filter((m) => m.grade === "same" || m.grade === "related").map((m) => m.h)).size;
    perCut.push(row);
  }
  return {
    run, kind, split: s, notes, aiNotes: aiTotal, ranking: "sev must>should>nit, then passes/sources, then time",
    at: Object.fromEntries(ks.map((k) => [k, { sameNote: { hits: same[k], recall: pct(same[k] / notes) }, sameMoment: { hits: moment[k], recall: pct(moment[k] / notes) } }])),
    allNotes: { sameNote: { hits: sameAll, recall: pct(sameAll / notes) }, sameMoment: { hits: momentAll, recall: pct(momentAll / notes) } },
    perCut,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run")!;
  const r = recallAtK(run, (arg("kind") as MatchKind) ?? bestKind(run), arg("k", "10,20")!.split(",").map(Number), (arg("split", "all") as SplitName));
  for (const p of r.perCut) console.log(String(p.cut).padEnd(44), `real ${String(p.notes).padStart(3)} ai ${String(p.ai).padStart(3)}`, Object.entries(p).filter(([k]) => k.includes("@")).map(([k, v]) => `${k} ${v}`).join("  "));
  console.log(JSON.stringify({ run: r.run, kind: r.kind, split: r.split, notes: r.notes, at: r.at, allNotes: r.allNotes }, null, 1));
}

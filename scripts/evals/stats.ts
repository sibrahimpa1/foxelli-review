// Statistics for the eval, all deterministic and free.
// - Bootstrap over cuts: notes on one cut share a strategist, a cut and a judge call, so they are not independent;
//   resampling whole cuts (12 clusters) gives an honest interval. Recall = sum(hits) / sum(notes) per resample.
// - Paired comparison of two runs on the same 143 notes: exact McNemar on per-note hits, plus a bootstrap of the delta over cuts.
// - Fleiss' kappa for agreement between judge repeats.
// Usage: node scripts/evals/stats.ts --run r5-audio [--kind maj|single] [--split dev|test|all]
//        node scripts/evals/stats.ts --a r4-merge3 --b r5-audio [--kind single]   (paired)
//        node scripts/evals/stats.ts --result   (collects every W1 number into .cache/evals/RESULT.json)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJSON, writeJSON, CACHE } from "../lib.ts";
import { cutHits, bestKind, rng, pct, RESULTS, type CutHits, type MatchKind, type SplitName } from "./split.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const quant = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]; };

export type Interval = { point: number; lo: number; hi: number; level: number; B: number };

export function recallOf(cuts: CutHits[], field: "same" | "moment") {
  return sum(cuts.map((c) => sum(c[field]))) / Math.max(1, sum(cuts.map((c) => c.n)));
}

export function bootstrapRecall(cuts: CutHits[], field: "same" | "moment", B = 10000, level = 0.95, seed = "boot"): Interval {
  const r = rng(seed), pts: number[] = [];
  for (let b = 0; b < B; b++) {
    let h = 0, n = 0;
    for (let i = 0; i < cuts.length; i++) { const c = cuts[Math.floor(r() * cuts.length)]; h += sum(c[field]); n += c.n; }
    pts.push(n ? h / n : 0);
  }
  const a = (1 - level) / 2;
  return { point: pct(recallOf(cuts, field)), lo: pct(quant(pts, a)), hi: pct(quant(pts, 1 - a)), level, B };
}

// Exact two-sided McNemar: under H0 the discordant notes split 50/50.
export function mcnemar(b: number, c: number) {
  const n = b + c, k = Math.min(b, c);
  let p = 0;
  for (let i = 0; i <= k; i++) p += Math.exp(lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) - n * Math.LN2);
  return { onlyA: b, onlyB: c, p: n ? +Math.min(1, 2 * p).toFixed(4) : 1 };
}
function lgamma(x: number): number { // Stirling series; exact enough for n up to a few hundred
  if (x < 7) { let r = 0; while (x < 7) { r -= Math.log(x); x++; } return r + lgamma(x); }
  return (x - 0.5) * Math.log(x) - x + 0.5 * Math.log(2 * Math.PI) + 1 / (12 * x) - 1 / (360 * x ** 3);
}

// Paired: both runs must cover the same cuts and notes. Delta = B - A in recall points.
export function paired(A: CutHits[], Bc: CutHits[], field: "same" | "moment", B = 10000, seed = "paired") {
  const byKey = new Map(Bc.map((c) => [c.key, c]));
  const pairs = A.filter((c) => byKey.has(c.key)).map((a) => ({ a, b: byKey.get(a.key)! }));
  if (pairs.some((p) => p.a.n !== p.b.n)) throw new Error("paired runs disagree on notes per cut");
  let onlyA = 0, onlyB = 0, both = 0, neither = 0;
  for (const { a, b } of pairs) a[field].forEach((x, i) => { const y = b[field][i]; if (x && y) both++; else if (x) onlyA++; else if (y) onlyB++; else neither++; });
  const d = (ps: typeof pairs) => (sum(ps.map((p) => sum(p.b[field]))) - sum(ps.map((p) => sum(p.a[field])))) / Math.max(1, sum(ps.map((p) => p.a.n)));
  const r = rng(seed), pts: number[] = [];
  for (let k = 0; k < B; k++) pts.push(d(pairs.map(() => pairs[Math.floor(r() * pairs.length)])));
  return {
    notes: sum(pairs.map((p) => p.a.n)), cuts: pairs.length,
    recallA: pct(recallOf(pairs.map((p) => p.a), field)), recallB: pct(recallOf(pairs.map((p) => p.b), field)),
    delta: pct(d(pairs)), ci95: [pct(quant(pts, 0.025)), pct(quant(pts, 0.975))], ci90: [pct(quant(pts, 0.05)), pct(quant(pts, 0.95))],
    table: { both, onlyA, onlyB, neither }, mcnemar: mcnemar(onlyA, onlyB),
  };
}

// Fleiss' kappa: items x categories count matrix, same number of raters per item.
export function fleissKappa(counts: number[][]) {
  const N = counts.length, n = sum(counts[0] ?? []);
  if (!N || n < 2) return NaN;
  const k = counts[0].length;
  const pj = Array.from({ length: k }, (_, j) => sum(counts.map((r) => r[j])) / (N * n));
  const Pi = counts.map((r) => (sum(r.map((x) => x * x)) - n) / (n * (n - 1)));
  const Pbar = sum(Pi) / N, Pe = sum(pj.map((p) => p * p));
  return +((Pbar - Pe) / (1 - Pe)).toFixed(3);
}

function show(run: string, kind: MatchKind, s: SplitName) {
  const cuts = cutHits(run, kind, s);
  return {
    run, kind, split: s, cuts: cuts.length, notes: sum(cuts.map((c) => c.n)),
    sameNote: { hits: sum(cuts.map((c) => sum(c.same))), ...bootstrapRecall(cuts, "same") },
    sameMoment: { hits: sum(cuts.map((c) => sum(c.moment))), ...bootstrapRecall(cuts, "moment") },
  };
}

// Collect every W1 number into one file for the UI.
export async function writeResult() {
  const R = (f: string) => (existsSync(f) ? readJSON<any>(f) : null);
  const shipped = "r5-audio";
  const repeats = R(join(CACHE, "runs", shipped, "_repeats.json"));
  const kinds: MatchKind[] = ["single", ...(bestKind(shipped) === "maj" ? (["maj"] as MatchKind[]) : [])];
  const intervals = Object.fromEntries(kinds.map((k) => [k, Object.fromEntries((["all", "dev", "test"] as SplitName[]).map((s) => [s, show(shipped, k, s)]))]));
  const pairedRuns = { a: "r4-merge3", b: shipped, kind: "single" as MatchKind };
  const A = cutHits(pairedRuns.a, "single"), B = cutHits(pairedRuns.b, "single");
  const { recallAtK } = await import("./recallk.ts");
  const result = {
    generatedAt: new Date().toISOString(),
    label: "Judge = anthropic/claude-sonnet-5.5. Human calibration of the judge is pending; nothing here is human-checked yet.",
    split: readJSON<any>(join(CACHE, "..", "evals", "split.json")),
    judgeNoise: repeats,
    intervals,
    paired: { ...pairedRuns, note: "r5-audio single = audio.ts --union grades (each note keeps its own pass's grade); r4-merge3 single = one judge call per cut", sameNote: paired(A, B, "same"), sameMoment: paired(A, B, "moment") },
    recallAtK: { [shipped]: Object.fromEntries(kinds.map((k) => [k, recallAtK(shipped, k)])), "r4-merge3": { single: recallAtK("r4-merge3", "single") } },
    gate: R(join(RESULTS, "gate.json")),
    selfTest: R(join(RESULTS, "gate-selftest.json")),
  };
  writeJSON(join(RESULTS, "RESULT.json"), result);
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = (arg("split", "all") as SplitName);
  if (process.argv.includes("--result")) {
    const r = await writeResult();
    console.log(`wrote ${join(RESULTS, "RESULT.json")}`);
    console.log(JSON.stringify({ intervals: r.intervals, paired: { sameNote: r.paired.sameNote, sameMoment: r.paired.sameMoment } }, null, 1).slice(0, 4000));
  } else if (arg("a")) {
    const kind = (arg("kind", "single") as MatchKind);
    const A = cutHits(arg("a")!, kind, s), B = cutHits(arg("b")!, kind, s);
    for (const f of ["same", "moment"] as const) console.log(f, JSON.stringify(paired(A, B, f)));
  } else {
    const run = arg("run")!;
    console.log(JSON.stringify(show(run, (arg("kind") as MatchKind) ?? bestKind(run), s), null, 1));
  }
}

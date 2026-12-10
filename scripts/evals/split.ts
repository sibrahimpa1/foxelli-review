// Dev/test split and the shared loaders every eval script uses (runs, real notes per cut, match files, hit vectors).
// Usage: node scripts/evals/split.ts            (prints the split and note counts per side)
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readJSON, CACHE, OUT, ROOT } from "../lib.ts";

export type Split = { dev: string[]; test: string[] };
export type SplitName = "dev" | "test" | "all";
export type Real = { id: string; series: string; episode: string; version: number; time: number; text: string; cats: string[]; sev: string; replies?: string[] };
export type Grade = { h: number; a: number; grade: string; why?: string };
export type Cut = { file: string; series: string; episode: string; v: number; notes: any[]; cost?: number; [k: string]: unknown };

export const EVALS = join(ROOT, "evals");
export const RESULTS = join(CACHE, "evals");
export const split = (): Split => readJSON<Split>(join(EVALS, "split.json"));
export const realNotes = (): Real[] => readJSON<Real[]>(join(OUT, "real-notes.json"));
export const inSplit = (series: string, s: SplitName) => s === "all" || split()[s].includes(series);
export const cutKey = (c: { series: string; episode: string; v: number }) => `${c.series}|${c.episode}|v${c.v}`;

// Real notes on one cut, in the same order eval.ts uses (h indices refer to this order).
export function realFor(all: Real[], c: { series: string; episode: string; v: number }) {
  return all.filter((n) => n.series === c.series && n.episode === c.episode && n.version === c.v);
}

export function loadRun(run: string): Cut[] {
  const dir = join(CACHE, "runs", run);
  if (!existsSync(dir)) throw new Error(`no run folder ${dir}`);
  return readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_")).sort()
    .map((f) => ({ file: f, ...readJSON<any>(join(dir, f)) }));
}

// Match kinds: "maj" = majority of judge repeats (_match2maj), "single" = the default _match2 (one judge call or audio.ts --union).
export type MatchKind = "maj" | "single";
export function matchFile(run: string, file: string, kind: MatchKind) {
  return join(CACHE, "runs", run, `${kind === "maj" ? "_match2maj" : "_match2"}|${file}`);
}
export function bestKind(run: string): MatchKind {
  const dir = join(CACHE, "runs", run);
  return readdirSync(dir).some((f) => f.startsWith("_match2maj|")) ? "maj" : "single";
}

// Per noted cut: same-note hits and same-moment hits as 0/1 vectors over that cut's real notes.
export type CutHits = { key: string; series: string; n: number; same: number[]; moment: number[]; ai: number; cost: number };
export function cutHits(run: string, kind: MatchKind, s: SplitName = "all", cuts?: Cut[]): CutHits[] {
  const all = realNotes();
  const out: CutHits[] = [];
  for (const c of cuts ?? loadRun(run)) {
    const real = realFor(all, c);
    if (!real.length || !inSplit(c.series, s)) continue;
    const mf = matchFile(run, c.file, kind);
    const g: Grade[] = existsSync(mf) ? readJSON<Grade[]>(mf) : [];
    out.push(hitsFrom(c, real.length, g));
  }
  return out;
}
export function hitsFrom(c: Cut, n: number, g: Grade[]): CutHits {
  const same = new Array(n).fill(0), moment = new Array(n).fill(0);
  for (const m of g) {
    if (m.h < 0 || m.h >= n) continue;
    if (m.grade === "same") same[m.h] = 1;
    if (m.grade === "same" || m.grade === "related") moment[m.h] = 1;
  }
  return { key: cutKey(c), series: c.series, n, same, moment, ai: c.notes.length, cost: c.cost ?? 0 };
}

// Deterministic PRNG so shuffles and bootstraps reproduce exactly.
export function rng(seed: string) {
  let a = parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffled(n: number, seed: string): number[] {
  const r = rng(seed), p = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}
export const pct = (x: number) => +(x * 100).toFixed(1);

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = split(), all = realNotes();
  for (const side of ["dev", "test"] as const) console.log(side.padEnd(5), s[side].join(", "), "-", all.filter((n) => s[side].includes(n.series)).length, "notes");
}

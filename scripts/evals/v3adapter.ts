// Converts v3 ReviewResults (src/review/schema.ts) into the legacy run-file format that scripts/eval.ts judges and
// scripts/evals/*.ts score. No model calls; it only reads and writes JSON.
//
// What eval.ts reads from a run file .cache/runs/<run>/<Series>|<Episode>|v<N>.json: series, episode, v, cost and
// notes[] with time and text (cats is passed but not shown to the judge). recallk.ts/brief.ts also read sev and
// passes/sources; grade.ts reads end, cats, fix and src; the app reads model, secs and summary.
//
// Mapping, per v3 note in result.notes (result.more is left out unless --with-more):
//   t -> time (and end = t)        kind -> cats [kind]            severity critical -> sev "must", minor -> "should"
//   text, fix -> text, fix         sources -> sources, passes = sources.length, src "audio" when the only source is audio
//   category, id, why -> kept as extra fields (ignored by the legacy scripts)
// Run level: costUsd -> cost, ms -> secs, version -> model "v3:<version>", partial views and counts kept under v3.
//
// Usage:
//   node scripts/evals/v3adapter.ts --run v3-chunked --in <dir>        each <dir>/*.json is one ReviewResult named
//                                                                        "<Series>|<Episode>|v<N>.json"
//   node scripts/evals/v3adapter.ts --run v3-chunked --in result.json --series "The Haunted Crew" --episode "Episode 01" --v 2
//   [--with-more]  also include result.more (lower-confidence notes)   [--force] overwrite an existing run file
//   [--out <dir>]  write somewhere other than .cache/runs/<run> (for a dry run)
//
// Then judge and score the v3 run with the existing (paid, Sonnet) judge; not run by this script:
//   node scripts/eval.ts --run v3-chunked --repeats 3 --shuffle --budget 1     # writes _match2maj|<cut>.json + _summary_maj.json
//   node scripts/evals/brief.ts --run v3-chunked --ceiling 5 --clamp            # brief score from those labels
//   node scripts/evals/ablation.ts                                              # adds it to evals/ablation.json
// A plain `node scripts/eval.ts --run v3-chunked` (one judge call per cut) writes _match2 instead; brief.ts then uses
// --matches single. Only cuts with strategist notes are judged. Compare runs at equal note counts (same --ceiling).
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { readJSON, writeJSON, CACHE } from "../lib.ts";
import { validateNotes } from "../schema.ts";
import type { ReviewResult, Note } from "../../src/review/schema.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEV: Record<string, "must" | "should"> = { critical: "must", minor: "should" };

export type CutId = { series: string; episode: string; v: number };
export type LegacyNote = {
  time: number; end: number; cats: string[]; sev: "must" | "should" | "nit"; text: string; fix?: string;
  passes: number; sources: string[]; src?: "audio"; category: string; id: string; why?: string;
};
export type LegacyCut = CutId & { model: string; run: string; secs: number; cost: number; summary: string; notes: LegacyNote[]; v3: Record<string, unknown> };

export function noteToLegacy(n: Note): LegacyNote {
  const sources = [...new Set(n.sources ?? [])];
  const t = +Number(n.t).toFixed(2);
  return {
    time: t, end: t, cats: [n.kind], sev: SEV[n.severity] ?? "should", text: n.text, ...(n.fix ? { fix: n.fix } : {}),
    passes: Math.max(1, sources.length), sources, ...(sources.length === 1 && sources[0] === "audio" ? { src: "audio" as const } : {}),
    category: n.category, id: n.id, ...(n.why ? { why: n.why } : {}),
  };
}

export function toLegacy(r: ReviewResult, cut: CutId, run: string, o: { withMore?: boolean } = {}): LegacyCut {
  const notes = [...r.notes, ...(o.withMore ? r.more ?? [] : [])].map(noteToLegacy).sort((a, b) => a.time - b.time);
  return {
    model: `v3:${r.version}`, run, series: cut.series, episode: cut.episode, v: cut.v,
    secs: +(r.ms / 1000).toFixed(3), cost: +Number(r.costUsd).toFixed(6), summary: "", notes,
    v3: { id: r.id, version: r.version, createdAt: r.createdAt, duration: r.file?.duration, partial: r.partial ?? [], counts: r.counts, withMore: !!o.withMore, mainNotes: r.notes.length, moreNotes: r.more?.length ?? 0 },
  };
}

// "<Series>|<Episode>|v<N>.json" -> CutId
export function cutFromName(file: string): CutId | null {
  const m = basename(file).match(/^(.+)\|(.+)\|v(\d+)\.json$/);
  return m ? { series: m[1], episode: m[2], v: Number(m[3]) } : null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run"), input = arg("in");
  if (!run || !input) { console.error("usage: node scripts/evals/v3adapter.ts --run <name> --in <ReviewResult.json | dir> [--series S --episode E --v N] [--with-more] [--force] [--out dir]"); process.exit(2); }
  const outDir = arg("out") ?? join(CACHE, "runs", run);
  const withMore = process.argv.includes("--with-more"), force = process.argv.includes("--force");
  const files = statSync(input).isDirectory() ? readdirSync(input).filter((f) => f.endsWith(".json") && !f.startsWith("_")).sort().map((f) => join(input, f)) : [input];
  let wrote = 0, skipped = 0;
  for (const f of files) {
    const cut = arg("series") && files.length === 1 ? { series: arg("series")!, episode: arg("episode")!, v: Number(arg("v")) } : cutFromName(f);
    if (!cut || !cut.series || !cut.episode || !Number.isFinite(cut.v)) { console.log(`skip ${basename(f)}: name it "<Series>|<Episode>|v<N>.json" or pass --series/--episode/--v`); skipped++; continue; }
    const r = readJSON<ReviewResult>(f);
    if (!Array.isArray(r.notes)) { console.log(`skip ${basename(f)}: not a ReviewResult (no notes[])`); skipped++; continue; }
    const name = `${cut.series}|${cut.episode}|v${cut.v}.json`, dest = join(outDir, name);
    if (existsSync(dest) && !force) { console.log(`skip ${name}: exists (use --force to overwrite)`); skipped++; continue; }
    const legacy = toLegacy(r, cut, run, { withMore });
    const { report } = validateNotes(legacy.notes, { duration: r.file?.duration ?? Infinity });
    writeJSON(dest, legacy);
    wrote++;
    const stale = existsSync(join(outDir, `_match2|${name}`)) || existsSync(join(outDir, `_match2maj|${name}`));
    console.log(`${name}: ${legacy.notes.length} notes, $${legacy.cost}, ${legacy.secs}s; legacy schema kept ${report.kept}, repaired ${report.repaired}, dropped ${report.dropped}${stale ? "  WARNING: judge labels for this cut already exist and eval.ts reuses _match2; delete them before re-judging" : ""}`);
  }
  console.log(`wrote ${wrote}, skipped ${skipped} -> ${outDir}`);
}

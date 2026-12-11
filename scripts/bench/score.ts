// Scores a benchmark run against evals/bench.json.
// Usage: node scripts/bench/score.ts --run <dir>      (<dir> holds <id>.json ReviewResult files, one per bench case)
//        node scripts/bench/score.ts --run <dir> --review [--noModels] [--force]
//          first reviews every bench clip with reviewEpisode and writes <dir>/<id>.json (skips existing unless --force)
// A hit = a note in `notes` within +-2 s of t whose category is expectCategory; "any" also accepts any category.
// False alarms = every note on a control, and on defect clips every note outside [t-2, tEnd+2].
// Each figure is also reported counting `more` (the low-confidence notes) as part of the review.
// Prints a table and writes <dir>/_bench.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Note, ReviewResult } from "../../src/review/schema.ts";
import { ROOT, type Truth } from "./make.ts";

const TOL = 2;
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const dir = arg("run");
if (!dir) { console.error("usage: node scripts/bench/score.ts --run <dir>"); process.exit(2); }
const runDir = resolve(dir);
const truth = JSON.parse(readFileSync(join(ROOT, "evals", "bench.json"), "utf8")) as Truth[];

type Scope = "notes" | "all";
type Hit = { strict: boolean; any: boolean; err: number | null };
type Row = { id: string; defect: string; missing: boolean; hit: Record<Scope, Hit>; fa: Record<Scope, number>; cleanMin: number };

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "-");
const f2 = (x: number | null) => (x === null ? "-" : x.toFixed(2));

function scoreOne(tr: Truth, r: ReviewResult | null): Row {
  const empty = { strict: false, any: false, err: null };
  if (!r) return { id: tr.id, defect: tr.defect, missing: true, hit: { notes: empty, all: empty }, fa: { notes: 0, all: 0 }, cleanMin: 0 };
  const duration = r.file?.duration || tr.duration;
  const scopes: Record<Scope, Note[]> = { notes: r.notes ?? [], all: [...(r.notes ?? []), ...(r.more ?? [])] };
  const row: Row = { id: tr.id, defect: tr.defect, missing: false, hit: { notes: empty, all: empty }, fa: { notes: 0, all: 0 }, cleanMin: duration / 60 };
  if (tr.t !== null && tr.tEnd !== null) {
    const t = tr.t, lo = t - TOL, hi = tr.tEnd + TOL;
    row.cleanMin = Math.max(0, duration - Math.min(duration, hi) + Math.max(0, lo)) / 60;
    for (const s of ["notes", "all"] as const) {
      const near = scopes[s].filter((n) => Math.abs(n.t - t) <= TOL);
      const good = near.filter((n) => n.category === tr.expectCategory);
      const best = (good.length ? good : near).map((n) => Math.abs(n.t - t)).sort((a, b) => a - b)[0];
      row.hit[s] = { strict: good.length > 0, any: near.length > 0, err: good.length ? best : null };
      row.fa[s] = scopes[s].filter((n) => n.t < lo || n.t > hi).length;
    }
  } else for (const s of ["notes", "all"] as const) row.fa[s] = scopes[s].length;
  return row;
}

if (process.argv.includes("--review")) {
  const { reviewEpisode } = await import("../../src/review/pipeline.ts"); // dynamic: scoring alone needs no pipeline
  mkdirSync(runDir, { recursive: true });
  for (const tr of truth) {
    const f = join(runDir, `${tr.id}.json`);
    if (existsSync(f) && !process.argv.includes("--force")) continue;
    const t0 = Date.now();
    const r = await reviewEpisode(join(ROOT, tr.file), { noModels: process.argv.includes("--noModels") });
    writeFileSync(f, JSON.stringify(r, null, 2));
    console.log(`reviewed ${tr.id}: ${r.notes.length} notes (+${r.more.length} more), $${r.costUsd.toFixed(3)}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}

const rows = truth.map((tr) => {
  const f = join(runDir, `${tr.id}.json`);
  return scoreOne(tr, existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as ReviewResult) : null);
});

const defects = [...new Set(truth.filter((t) => t.defect !== "none").map((t) => t.defect))];
const perDefect = defects.map((d) => {
  const rs = rows.filter((r) => r.defect === d && !r.missing);
  const agg = (s: Scope) => ({
    hits: rs.filter((r) => r.hit[s].strict).length, anyHits: rs.filter((r) => r.hit[s].any).length,
    medianErr: median(rs.filter((r) => r.hit[s].strict).map((r) => r.hit[s].err!)),
  });
  return { defect: d, n: rs.length, notes: agg("notes"), all: agg("all") };
});
const scored = rows.filter((r) => !r.missing);
const controls = scored.filter((r) => r.defect === "none");
const summary = (s: Scope) => {
  const defectRows = scored.filter((r) => r.defect !== "none");
  const cleanMin = scored.reduce((a, r) => a + r.cleanMin, 0);
  return {
    detection: defectRows.filter((r) => r.hit[s].strict).length / (defectRows.length || 1),
    detectionAnyCategory: defectRows.filter((r) => r.hit[s].any).length / (defectRows.length || 1),
    medianTimeErr: median(defectRows.filter((r) => r.hit[s].strict).map((r) => r.hit[s].err!)),
    falseAlarmsPerControl: controls.length ? controls.reduce((a, r) => a + r.fa[s], 0) / controls.length : null,
    falseAlarmsPerMin: cleanMin ? scored.reduce((a, r) => a + r.fa[s], 0) / cleanMin : null,
  };
};
const out = { run: dir, scoredAt: new Date().toISOString(), tol: TOL, cases: truth.length, missing: rows.filter((r) => r.missing).map((r) => r.id),
  notes: summary("notes"), withMore: summary("all"), perDefect, rows };

// ---------- table ----------
const pad = (s: string | number, n: number) => String(s).padEnd(n);
console.log(`\nbench run ${dir}: ${scored.length}/${truth.length} scored${out.missing.length ? `, missing: ${out.missing.join(", ")}` : ""}\n`);
console.log(`${pad("defect", 14)}${pad("n", 3)}${pad("hit", 6)}${pad("any", 6)}${pad("err s", 7)}| ${pad("hit+more", 9)}${pad("any+more", 9)}err s`);
for (const d of perDefect)
  console.log(`${pad(d.defect, 14)}${pad(d.n, 3)}${pad(pct(d.notes.hits, d.n), 6)}${pad(pct(d.notes.anyHits, d.n), 6)}${pad(f2(d.notes.medianErr), 7)}| ` +
    `${pad(pct(d.all.hits, d.n), 9)}${pad(pct(d.all.anyHits, d.n), 9)}${f2(d.all.medianErr)}`);
for (const [label, s] of [["notes", out.notes], ["notes+more", out.withMore]] as const)
  console.log(`\n${pad(label, 11)} detection ${pct(s.detection, 1)} (any category ${pct(s.detectionAnyCategory, 1)}), median |dt| ${f2(s.medianTimeErr)} s, ` +
    `false alarms ${f2(s.falseAlarmsPerControl)}/control clip, ${f2(s.falseAlarmsPerMin)}/min outside defect windows`);
writeFileSync(join(runDir, "_bench.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`\nwrote ${join(dir, "_bench.json")}`);

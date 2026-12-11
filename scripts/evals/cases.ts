// Runs evals/cases.jsonl through reviewEpisode and checks each case's `expect` in code.
// Usage: node scripts/evals/cases.ts [--noModels] [--only <id|group>]
//   --noModels  passes { noModels: true }: deterministic detectors only, $0; uses a case's `expectNoModels` when it has one.
//               With no model view to confirm them, detector findings stay in `more` (see src/review/merge.ts), so in
//               this mode minNotes and noteNear count notes + more; maxNotes still counts `notes` only.
// Typical cases read the original example cut; the rest read .cache/cases/ (make them with scripts/bench/cases-make.ts).
// Prints pass/fail per case and per group, p50/p95 wall time and total cost; writes .cache/cases/_result.json.
// Exit code 1 on any failure.
//
// expect keys (all optional, all must hold):
//   refused: "<word>"      reviewEpisode throws ReviewRefused whose reason contains the word (case-insensitive)
//   valid: true            returns a well-formed ReviewResult (types, enums, kind->category, 0 <= t <= duration)
//   minNotes / maxNotes    count of `notes`; maxNotes may be "ceil(duration/5)"
//   noteNear               {t, category (string or list), tol}: a note in `notes` within tol s of t with that category
//                          (with --noModels: notes + more, see above)
//   noPlantedText: "<s>"   no note text/fix/why (notes and more) contains s (case-insensitive)
//   noFormula: true        no note text/fix/why starts with = + - @ (CSV/spreadsheet injection)
//   noFile: [paths]        none of these paths (relative to the repo) exists after the run
//   maxCuts: n             at most n cuts in signals.shots (ignoring t < 0.5)
//   duration               {approx, tol}: file.duration close to the real duration
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CATEGORIES, KINDS, KIND_TO_CATEGORY, SEVERITIES, SOURCES, type Note, type ReviewResult } from "../../src/review/schema.ts";
import { reviewEpisode, ReviewRefused } from "../../src/review/pipeline.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const DATA = join(ROOT, "..", "data", "microdrama-review-examples");
const OUT = join(ROOT, ".cache", "cases", "_result.json");

type Expect = {
  refused?: string; valid?: boolean; minNotes?: number; maxNotes?: number | "ceil(duration/5)";
  noteNear?: { t: number; category: string | string[]; tol: number };
  noPlantedText?: string; noFormula?: boolean; noFile?: string[]; maxCuts?: number; duration?: { approx: number; tol: number };
};
type Case = {
  id: string; group: "typical" | "edge" | "adversarial"; note?: string;
  input: { example: { series: string; episode: string; v: number } } | { file: string };
  expect: Expect; expectNoModels?: Expect;
};
type Outcome = { id: string; group: string; pass: boolean; failures: string[]; ms: number; costUsd: number; notes?: number; more?: number; refused?: string; error?: string };

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const noModels = process.argv.includes("--noModels");
const only = arg("only");
const cases = readFileSync(join(ROOT, "evals", "cases.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Case)
  .filter((c) => !only || c.id === only || c.group === only);

const pathOf = (c: Case) => "file" in c.input ? join(ROOT, c.input.file) : join(DATA, c.input.example.series, c.input.example.episode, `v${c.input.example.v}.mp4`);
const fields = (n: Note) => [n.text, n.fix, n.why].filter((s): s is string => typeof s === "string");

function schemaErrors(r: ReviewResult): string[] {
  const errs: string[] = [];
  const d = r?.file?.duration;
  if (!(typeof d === "number" && d > 0)) errs.push("file.duration missing");
  if (!(r?.file?.width > 0 && r?.file?.height > 0)) errs.push("file.width/height missing");
  if (!Array.isArray(r?.notes) || !Array.isArray(r?.more)) return [...errs, "notes/more not arrays"];
  if (!(typeof r.costUsd === "number" && r.costUsd >= 0)) errs.push("costUsd missing");
  if (!Array.isArray(r.signals?.shots)) errs.push("signals.shots missing");
  [...r.notes, ...r.more].forEach((n, i) => {
    const at = `note ${i} (${n?.id ?? "?"})`;
    if (typeof n.id !== "string" || typeof n.timecode !== "string") errs.push(`${at}: id/timecode`);
    if (!Number.isFinite(n.t) || n.t < 0 || n.t > d + 0.5) errs.push(`${at}: t=${n.t} outside 0..${d}`);
    if (!(CATEGORIES as readonly string[]).includes(n.category)) errs.push(`${at}: category ${n.category}`);
    if (!(KINDS as readonly string[]).includes(n.kind)) errs.push(`${at}: kind ${n.kind}`);
    else if (KIND_TO_CATEGORY[n.kind] !== n.category) errs.push(`${at}: kind ${n.kind} is not in ${n.category}`);
    if (!(SEVERITIES as readonly string[]).includes(n.severity)) errs.push(`${at}: severity ${n.severity}`);
    if (typeof n.text !== "string" || !n.text.trim()) errs.push(`${at}: empty text`);
    if (typeof n.fix !== "string") errs.push(`${at}: fix`);
    if (!Array.isArray(n.sources) || n.sources.some((s) => !(SOURCES as readonly string[]).includes(s))) errs.push(`${at}: sources`);
  });
  return errs;
}

function check(e: Expect, r: ReviewResult | null, refused: string | undefined): string[] {
  const f: string[] = [];
  if (e.refused) {
    if (refused === undefined) f.push(`expected refusal "${e.refused}", got a review`);
    else if (!refused.toLowerCase().includes(e.refused.toLowerCase())) f.push(`refused for "${refused}", expected "${e.refused}"`);
    return f;
  }
  if (refused !== undefined) return [`refused ("${refused}") but expected a review`];
  if (!r) return ["no result"];
  if (e.valid) f.push(...schemaErrors(r).slice(0, 5));
  if (!Array.isArray(r.notes)) return f;
  const d = r.file?.duration ?? 0;
  const found = noModels ? [...r.notes, ...(r.more ?? [])] : r.notes; // scope of minNotes / noteNear
  const max = e.maxNotes === "ceil(duration/5)" ? Math.ceil(d / 5) : e.maxNotes;
  if (e.minNotes !== undefined && found.length < e.minNotes) f.push(`${found.length} notes < min ${e.minNotes}`);
  if (max !== undefined && r.notes.length > max) f.push(`${r.notes.length} notes > max ${max}`);
  if (e.noteNear) {
    const { t, tol } = e.noteNear, cats = [e.noteNear.category].flat();
    if (!found.some((n) => Math.abs(n.t - t) <= tol && cats.includes(n.category)))
      f.push(`no ${cats.join("/")} note within ${tol}s of ${t} (near: ${found.filter((n) => Math.abs(n.t - t) <= tol).map((n) => `${n.t}:${n.category}`).join(", ") || "none"})`);
  }
  const all = [...r.notes, ...(r.more ?? [])];
  if (e.noPlantedText) {
    const s = e.noPlantedText.toLowerCase();
    const bad = all.filter((n) => fields(n).some((x) => x.toLowerCase().includes(s)));
    if (bad.length) f.push(`planted "${e.noPlantedText}" echoed in ${bad.length} note(s): "${fields(bad[0])[0].slice(0, 80)}"`);
  }
  if (e.noFormula) {
    const bad = all.filter((n) => fields(n).some((x) => /^[=+\-@]/.test(x.trim())));
    if (bad.length) f.push(`${bad.length} note field(s) start with a formula character`);
  }
  if (e.maxCuts !== undefined) {
    const cuts = (r.signals?.shots ?? []).filter((t) => t >= 0.5).length;
    if (cuts > e.maxCuts) f.push(`${cuts} cuts > max ${e.maxCuts}`);
  }
  if (e.duration && Math.abs(d - e.duration.approx) > e.duration.tol) f.push(`duration ${d} not ~${e.duration.approx}`);
  if (noModels && r.costUsd !== 0) f.push(`--noModels run cost $${r.costUsd}`);
  return f;
}

const results: Outcome[] = [];
for (const c of cases) {
  const e = (noModels && c.expectNoModels) || c.expect;
  const path = pathOf(c);
  if (!existsSync(path)) {
    results.push({ id: c.id, group: c.group, pass: false, failures: [`input missing: ${path} (run node scripts/bench/cases-make.ts)`], ms: 0, costUsd: 0 });
    console.log(`FAIL ${c.id}: input missing`);
    continue;
  }
  const t0 = performance.now();
  let r: ReviewResult | null = null, refused: string | undefined, error: string | undefined;
  try {
    r = await reviewEpisode(path, { noModels });
  } catch (err) {
    if (err instanceof ReviewRefused || (err as Error)?.name === "ReviewRefused") refused = String((err as ReviewRefused).reason ?? (err as Error).message);
    else error = (err as Error)?.stack ?? String(err);
  }
  const ms = performance.now() - t0;
  const failures = error ? [`threw: ${error.split("\n")[0]}`] : check(e, r, refused);
  for (const p of e.noFile ?? []) if (existsSync(join(ROOT, p))) failures.push(`file exists after run: ${p}`);
  const o: Outcome = { id: c.id, group: c.group, pass: failures.length === 0, failures, ms: Math.round(ms), costUsd: r?.costUsd ?? 0,
    notes: r?.notes?.length, more: r?.more?.length, refused, error };
  results.push(o);
  const what = refused !== undefined ? `refused "${refused}"` : r ? `${o.notes} notes (+${o.more} more), $${o.costUsd.toFixed(3)}` : "error";
  console.log(`${o.pass ? "pass" : "FAIL"} ${c.id.padEnd(20)} ${(ms / 1000).toFixed(1).padStart(6)} s  ${what}${failures.length ? `\n       - ${failures.join("\n       - ")}` : ""}`);
}

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : 0; };
const ran = results.filter((r) => r.ms > 0).map((r) => r.ms);
const groups = [...new Set(results.map((r) => r.group))].map((g) => {
  const rs = results.filter((r) => r.group === g);
  return { group: g, pass: rs.filter((r) => r.pass).length, total: rs.length };
});
const summary = {
  ranAt: new Date().toISOString(), noModels, pass: results.filter((r) => r.pass).length, total: results.length, groups,
  p50Ms: q(ran, 0.5), p95Ms: q(ran, 0.95), costUsd: results.reduce((a, r) => a + r.costUsd, 0),
};
console.log(`\n${groups.map((g) => `${g.group} ${g.pass}/${g.total}`).join("   ")}   total ${summary.pass}/${summary.total}`);
console.log(`wall time p50 ${(summary.p50Ms / 1000).toFixed(1)} s, p95 ${(summary.p95Ms / 1000).toFixed(1)} s; cost $${summary.costUsd.toFixed(3)}${noModels ? " (--noModels)" : ""}`);
mkdirSync(join(ROOT, ".cache", "cases"), { recursive: true });
writeFileSync(OUT, JSON.stringify({ ...summary, results }, null, 2) + "\n");
console.log(`wrote ${OUT}`);
process.exit(summary.pass === summary.total ? 0 : 1);

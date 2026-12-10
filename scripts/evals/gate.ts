// Regression gate. Runs on cached artifacts only (no model calls), so it is free and takes seconds.
// Usage: node scripts/evals/gate.ts --run r5-audio [--split dev|test|all] [--kind maj|single] [--accept-drop]
//        node scripts/evals/gate.ts --run r5-audio --seed-regression   (self-test: drops 10 matched notes in memory; must FAIL)
//        node scripts/evals/gate.ts --run r5-audio --update-baseline   (writes evals/baseline.json from this run if the gate passes)
//        node scripts/evals/gate.ts --run X --test                     (scores the test split; at most once a day, logged)
// Default split is dev. Exit code: non-zero when the gate fails (for --seed-regression: non-zero when the gate did NOT fail).
//
// Hard checks: leak tests; schema validity of the run's notes (scripts/schema.ts, nothing dropped after repair);
// no note text in baseline/label/result files; note-count floor (no cut drops >50% of its notes vs baseline);
// budget (mean review cost per cut <= $1.00).
// Noise check: same-note and same-moment recall may not drop by more than the measured judge range unless the
// paired bootstrap 95% interval of the delta includes zero. A gain is called a win only if the 90% interval excludes zero.
import { existsSync, readdirSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readJSON, writeJSON, MEDIA } from "../lib.ts";
import { validateNotes } from "../schema.ts";
import { runLeak } from "./leak.ts";
import { paired, recallOf } from "./stats.ts";
import {
  loadRun, realNotes, realFor, matchFile, bestKind, hitsFrom, inSplit, cutKey, pct, EVALS, RESULTS,
  type Cut, type CutHits, type Grade, type MatchKind, type SplitName,
} from "./split.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const BUDGET_PER_CUT = 1.0;
const FLOOR = 0.5;
const BASELINE = join(EVALS, "baseline.json");

type Baseline = {
  updatedAt: string; run: string; kind: MatchKind;
  noise: { sameNoteRange: number; sameMomentRange: number; source: string };
  cuts: Record<string, { ai: number; real: number; same: number[]; moment: number[] }>;
};
type Row = { check: string; ok: boolean; value: string; level?: "hard" | "noise" | "info" };

const duration = (c: Cut) => {
  const f = join(MEDIA, c.series, c.episode, `v${c.v}.mp4`);
  if (existsSync(f)) try { return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString()); } catch { /* fall through */ }
  return Math.max(...c.notes.map((n: any) => Math.max(Number(n.time) || 0, Number(n.end) || 0))) + 1;
};

// Every string in a JSON value, flattened (keys too: a label file could key by note text).
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
}
// Fails if any 41-character run of any strategist note or reply appears in a numbers-only file.
export function noteTextIn(files: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const texts = realNotes().flatMap((n) => [n.text, ...(n.replies ?? [])]).map(norm).filter((t) => t.length > 40);
  const bad: string[] = [];
  for (const f of files.filter(existsSync)) {
    const raw = readFileSync(f, "utf8");
    const vals = f.endsWith(".jsonl") ? raw.split("\n").filter(Boolean).flatMap((l) => strings(JSON.parse(l))) : strings(JSON.parse(raw));
    const hay = vals.map(norm).join("\n");
    if (texts.some((t) => { for (let i = 0; i + 41 <= t.length; i += 1) if (hay.includes(t.slice(i, i + 41))) return true; return false; })) bad.push(f.replace(/.*\/(evals|\.cache)\//, "$1/"));
  }
  return bad;
}
function guardedFiles() {
  const fs = [join(EVALS, "baseline.json"), join(EVALS, "split.json"), join(EVALS, "test-log.jsonl"), join(RESULTS, "gate.json"), join(RESULTS, "RESULT.json")];
  const labels = join(EVALS, "labels");
  if (existsSync(labels)) fs.push(...readdirSync(labels).filter((f) => /\.jsonl?$/.test(f)).map((f) => join(labels, f)));
  return fs;
}

export function gate(o: { run: string; cuts: Cut[]; grades: Map<string, Grade[]>; kind: MatchKind; split: SplitName; baseline: Baseline | null; acceptDrop?: boolean; repeats?: any }) {
  const rows: Row[] = [];
  const all = realNotes();
  const scoped = o.cuts.filter((c) => inSplit(c.series, o.split));

  // 1. leakage
  const leak = runLeak();
  rows.push({ check: "leak tests", ok: leak.ok, value: `${leak.checks.filter((c) => c.ok).length}/${leak.checks.length} pass`, level: "hard" });

  // 2. schema validity (after repair nothing may be dropped)
  let kept = 0, dropped = 0, repaired = 0;
  for (const c of scoped) { const r = validateNotes(c.notes, { duration: duration(c) }).report; kept += r.kept; dropped += r.dropped; repaired += r.repaired; }
  rows.push({ check: "schema-valid after repair", ok: dropped === 0, value: `${kept}/${kept + dropped} kept, ${repaired} repaired (${pct(1 - repaired / Math.max(1, kept + dropped))}% valid as stored)`, level: "hard" });

  // 3. no note text in numbers-only files
  const bad = noteTextIn(guardedFiles());
  rows.push({ check: "no note text in baseline/labels/results", ok: !bad.length, value: bad.length ? bad.join(", ") : `${guardedFiles().filter(existsSync).length} files clean`, level: "hard" });

  // 4. note-count floor vs baseline
  if (o.baseline) {
    const drops: string[] = [];
    for (const [k, b] of Object.entries(o.baseline.cuts)) {
      const [series] = k.split("|");
      if (!inSplit(series, o.split)) continue;
      const c = scoped.find((x) => cutKey(x) === k);
      const n = c?.notes.length ?? 0;
      if (n < b.ai * (1 - FLOOR)) drops.push(`${k} ${b.ai}->${n}`);
    }
    const ok = !drops.length || !!o.acceptDrop;
    rows.push({ check: `note-count floor (-${FLOOR * 100}% per cut)`, ok, value: drops.length ? `${drops.length} cuts: ${drops.slice(0, 3).join("; ")}${o.acceptDrop ? " (--accept-drop)" : ""}` : `${scoped.length} cuts ok`, level: "hard" });
  } else rows.push({ check: "note-count floor", ok: true, value: "no baseline yet", level: "info" });

  // 5. budget
  const costs = scoped.map((c) => c.cost ?? 0), mean = costs.reduce((a, b) => a + b, 0) / Math.max(1, costs.length), max = Math.max(0, ...costs);
  rows.push({ check: `cost per cut <= $${BUDGET_PER_CUT.toFixed(2)}`, ok: mean <= BUDGET_PER_CUT, value: `mean $${mean.toFixed(3)}, max $${max.toFixed(3)}${max > BUDGET_PER_CUT ? " (one cut over; budget is on the mean)" : ""}`, level: "hard" });

  // 6. recall vs baseline, beyond judge noise
  const hits: CutHits[] = scoped.filter((c) => realFor(all, c).length).map((c) => hitsFrom(c, realFor(all, c).length, o.grades.get(c.file) ?? []));
  const metrics: Record<string, any> = {
    sameNote: { hits: hits.reduce((a, c) => a + c.same.reduce((x, y) => x + y, 0), 0), recall: pct(recallOf(hits, "same")) },
    sameMoment: { hits: hits.reduce((a, c) => a + c.moment.reduce((x, y) => x + y, 0), 0), recall: pct(recallOf(hits, "moment")) },
    notes: hits.reduce((a, c) => a + c.n, 0), cuts: scoped.length, notedCuts: hits.length,
  };
  if (o.baseline) {
    const base: CutHits[] = Object.entries(o.baseline.cuts).filter(([k, b]) => b.real && inSplit(k.split("|")[0], o.split))
      .map(([k, b]) => ({ key: k, series: k.split("|")[0], n: b.real, same: b.same, moment: b.moment, ai: b.ai, cost: 0 }));
    const missing = base.filter((b) => !hits.some((h) => h.key === b.key)).map((b) => b.key);
    if (missing.length) rows.push({ check: "noted cuts present", ok: false, value: `missing ${missing.join(", ")}`, level: "hard" });
    for (const [name, field, range] of [["same-note recall", "same", o.baseline.noise.sameNoteRange], ["same-moment recall", "moment", o.baseline.noise.sameMomentRange]] as const) {
      const p = paired(base, hits, field);
      const drop = -p.delta;
      const fail = drop > range * 100 && p.ci95[1] < 0;
      const verdict = p.ci90[0] > 0 ? "measurable gain" : fail ? "regression beyond noise" : drop > 0 ? "drop within noise" : "no measurable change";
      metrics[field === "same" ? "sameNote" : "sameMoment"].vsBaseline = { ...p, judgeRange: pct(range), verdict };
      rows.push({ check: `${name} vs baseline`, ok: !fail, value: `${p.recallA}% -> ${p.recallB}% (delta ${p.delta >= 0 ? "+" : ""}${p.delta}, 95% CI ${p.ci95[0]}..${p.ci95[1]}, judge range ${pct(range)}): ${verdict}`, level: "noise" });
    }
    if (o.kind !== o.baseline.kind) rows.push({ check: "match kind same as baseline", ok: true, value: `run ${o.kind}, baseline ${o.baseline.kind}: compare with care`, level: "info" });
  }
  const ok = rows.every((r) => r.ok);
  return { ok, run: o.run, split: o.split, kind: o.kind, baselineRun: o.baseline?.run ?? null, at: new Date().toISOString(), rows, metrics, leak: leak.checks };
}

function loadGrades(run: string, cuts: Cut[], kind: MatchKind) {
  const m = new Map<string, Grade[]>();
  for (const c of cuts) { const f = matchFile(run, c.file, kind); if (existsSync(f)) m.set(c.file, readJSON<Grade[]>(f)); }
  return m;
}

// Seeded regression: remove 10 AI notes that the judge matched as "same" (spread over cuts in the split), remap grades.
function seedRegression(cuts: Cut[], grades: Map<string, Grade[]>, split: SplitName, n = 10) {
  const targets: { file: string; a: number }[] = [];
  const pool = cuts.filter((c) => inSplit(c.series, split)).map((c) => ({ c, same: (grades.get(c.file) ?? []).filter((g) => g.grade === "same").map((g) => g.a) }));
  for (let round = 0; targets.length < n && pool.some((p) => p.same.length); round++)
    for (const p of pool) if (targets.length < n && p.same[round] != null) targets.push({ file: p.c.file, a: p.same[round] });
  const outCuts = cuts.map((c) => {
    const drop = new Set(targets.filter((t) => t.file === c.file).map((t) => t.a));
    if (!drop.size) return c;
    const remap = new Map<number, number>(); let j = 0;
    c.notes.forEach((_, i) => { if (!drop.has(i)) remap.set(i, j++); });
    grades.set(c.file, (grades.get(c.file) ?? []).filter((g) => remap.has(g.a)).map((g) => ({ ...g, a: remap.get(g.a)! })));
    return { ...c, notes: c.notes.filter((_, i) => !drop.has(i)) };
  });
  return { cuts: outCuts, dropped: targets.length };
}

export function baselineFrom(run: string, kind: MatchKind, prev: Baseline | null): Baseline {
  const all = realNotes(), cuts = loadRun(run), grades = loadGrades(run, cuts, kind);
  const rep = existsSync(join(RESULTS, "..", "runs", run, "_repeats.json")) ? readJSON<any>(join(RESULTS, "..", "runs", run, "_repeats.json")) : null;
  return {
    updatedAt: new Date().toISOString(), run, kind,
    noise: rep ? { sameNoteRange: rep.sameNote.range, sameMomentRange: rep.sameMoment.range, source: `${rep.repeats} shuffled judge repeats on ${run} (model judge, human check pending)` }
      : prev?.noise ?? { sameNoteRange: 0.05, sameMomentRange: 0.05, source: "default 5 points, not measured" },
    cuts: Object.fromEntries(cuts.map((c) => { const n = realFor(all, c).length; const h = hitsFrom(c, n, grades.get(c.file) ?? []); return [cutKey(c), { ai: c.notes.length, real: n, same: h.same, moment: h.moment }]; })),
  };
}

function table(r: ReturnType<typeof gate>) {
  console.log(`gate ${r.run}  split ${r.split}  matches ${r.kind}  baseline ${r.baselineRun ?? "-"}`);
  for (const x of r.rows) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.check.padEnd(40)} ${x.value}`);
  console.log(`same-note ${r.metrics.sameNote.recall}% (${r.metrics.sameNote.hits}/${r.metrics.notes})  same-moment ${r.metrics.sameMoment.recall}%  ->  ${r.ok ? "GATE PASS" : "GATE FAIL"}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run", "r5-audio")!;
  const isTest = process.argv.includes("--test");
  const split = (isTest ? "test" : arg("split", "dev")) as SplitName;
  const kind = (arg("kind") as MatchKind) ?? bestKind(run);
  const baseline = existsSync(BASELINE) ? readJSON<Baseline>(BASELINE) : null;
  const log = join(EVALS, "test-log.jsonl");
  if (isTest && !process.argv.includes("--force")) {
    const today = new Date().toISOString().slice(0, 10);
    const done = existsSync(log) && readFileSync(log, "utf8").split("\n").filter(Boolean).some((l) => { const j = JSON.parse(l); return j.by === "gate.ts --test" && j.at.startsWith(today); });
    if (done) { console.log("test split already scored by the gate today; it is scored at most once a day (--force to override, and say why)"); process.exit(2); }
  }
  const cuts = loadRun(run), grades = loadGrades(run, cuts, kind);

  if (process.argv.includes("--seed-regression")) {
    const seeded = seedRegression(cuts, grades, split);
    const r = gate({ run: `${run} (seeded: -${seeded.dropped} matched notes)`, cuts: seeded.cuts, grades, kind, split, baseline });
    table(r);
    const self = { at: r.at, run, split, dropped: seeded.dropped, gateFailed: !r.ok, selfTestPass: !r.ok, failedChecks: r.rows.filter((x) => !x.ok).map((x) => x.check) };
    writeJSON(join(RESULTS, "gate-selftest.json"), self);
    console.log(self.selfTestPass ? `self-test PASS: the gate caught the seeded regression (${self.failedChecks.join(", ")})` : "self-test FAIL: the gate let a 10-note regression through");
    process.exitCode = self.selfTestPass ? 0 : 1;
  } else {
    const r = gate({ run, cuts, grades, kind, split, baseline, acceptDrop: process.argv.includes("--accept-drop") });
    table(r);
    writeJSON(join(RESULTS, "gate.json"), r);
    if (isTest) appendFileSync(log, JSON.stringify({ at: r.at, by: "gate.ts --test", run, kind, ok: r.ok, notes: r.metrics.notes, sameNote: r.metrics.sameNote.recall, sameMoment: r.metrics.sameMoment.recall }) + "\n");
    if (process.argv.includes("--update-baseline")) {
      if (!r.ok && baseline) console.log("gate failed: baseline NOT updated");
      else { writeJSON(BASELINE, baselineFrom(run, kind, baseline)); console.log(`baseline written from ${run} (${kind})`); }
    }
    process.exitCode = r.ok ? 0 : 1;
  }
}

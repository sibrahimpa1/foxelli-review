// Brief-format scorer. Scores a cached run the way Foxelli's brief weighs a review, from cached judge labels only:
// no model calls, no re-judging, free and deterministic.
//
// Usage: node scripts/evals/brief.ts [--run r5-audio] [--matches maj|single] [--ceiling 5] [--clamp] [--k 10,15,20,25,30] [--seed brief]
//   --run       run folder under .cache/runs (default r5-audio)
//   --matches   which judge labels: maj = _match2maj (majority of shuffled repeats), single = _match2.
//               Default: maj when the run has it, else single.
//   --ceiling N keep at most ceil(duration / N) AI notes per cut (N seconds per note), then recompute everything
//               from the same labels. A judge shown the shorter list could grade differently; this does not re-judge.
//   --clamp     use the clamped timecode as the headline timecode (raw and clamped are always both computed)
// Output: compact tables on stdout and .cache/evals/brief-<run>[-single][-c<N>][-clamp].json (read by ablation.ts).
//
// Definitions (brief weights: recall 40, false positives 25; approach, timecodes and cost are reported, not scored here):
//   recall R      strategist notes with a "same" grade from a kept AI note / strategist notes on noted cuts.
//   FP strict     share of kept AI notes with no "same" grade (every unmatched note is a false positive).
//   FP lenient    share of kept AI notes with neither a "same" nor a "related" grade.
//   FP judged     share of kept AI notes graded bad: verdict not-in-cut, mislocated, wrong-fact, off-brief, duplicate
//                 ("incorrect") or true-minor ("not worth acting on"), from evals/labels/aionly.model.json (grade.ts,
//                 model raters, keyed by note-text hash). AI notes with a "same" grade count as good. Notes without a
//                 verdict (ungraded, or not AI-only when the labels were made) are left out of the denominator.
//                 The JSON also carries the incorrect-only share (true-minor counted as good). Reported only when the
//                 verdicts cover at least 80% of the run's unmatched notes (today: r5-audio only).
//   S             40·R + 25·(1 − FP), in brief points (max 65), once per FP definition.
//   First cuts    the first noted cut of each episode (the closest thing to what Foxelli will upload).
//   Timecode      |AI time − strategist time| over "same" pairs. Clamped: t + min(1.5, (shotEnd − t) / 2), where shotEnd
//                 is the first shot boundary after t (public/media/<Series>/<Episode>/v<N>.shots.txt) or the cut's end.
//   Position      fifth of the cut the strategist note sits in (time / duration).
//   Category      the strategist note's first category.
//   95% CI        percentile bootstrap that resamples whole cuts (notes on one cut share a strategist and a judge
//                 call), 2000 resamples, seeded PRNG.
//
// Order used by --ceiling and the top-K table (best first): review passes that raised the note (votes; `passes`, or
// `sources` length, audio-pass notes count 1), then severity (must/critical > should/minor > nit), then time, then
// original index. Severity is second because it carries no ranking signal on our labels; passes is the only
// agreement signal the runs record.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readJSON, writeJSON, MEDIA, ROOT } from "../lib.ts";
import { loadRun, realNotes, realFor, matchFile, bestKind, cutKey, rng, RESULTS, type Cut, type Grade, type MatchKind, type Real } from "./split.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const B = 2000;
const LABELS = join(ROOT, "evals", "labels", "aionly.model.json");
const INCORRECT = new Set(["not-in-cut", "not-in-clip", "mislocated", "wrong-fact", "off-brief", "duplicate"]);
const MINOR = new Set(["true-minor"]);
const GOOD = new Set(["real-missed", "caught-elsewhere"]);
const SEV: Record<string, number> = { must: 0, critical: 0, should: 1, minor: 1, nit: 2 };
const CLAMP_MAX = 1.5;
const WITHIN = 2;
const MIN_LABEL_COVERAGE = 0.8;

// ---------- small helpers ----------
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : NaN);
const quant = (xs: number[], q: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))] : NaN; };
const r1 = (x: number) => (Number.isFinite(x) ? +x.toFixed(1) : null);
const r2 = (x: number) => (Number.isFinite(x) ? +x.toFixed(2) : null);
const r3 = (x: number) => (Number.isFinite(x) ? +x.toFixed(3) : null);
const P = (x: number | null) => (x === null ? "  -  " : `${(x * 100).toFixed(1)}%`);
const hash10 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);
const passesOf = (n: any) => (Array.isArray(n.sources) ? n.sources.length : Number.isFinite(n.passes) ? n.passes : 1);

export function rankForCeiling(notes: any[]): number[] {
  return notes.map((n, i) => ({ n, i }))
    .sort((x, y) => passesOf(y.n) - passesOf(x.n) || (SEV[x.n.sev] ?? 1) - (SEV[y.n.sev] ?? 1) || x.n.time - y.n.time || x.i - y.i)
    .map((x) => x.i);
}

// ---------- inputs ----------
function duration(c: Cut): number {
  const f = join(MEDIA, c.series, c.episode, `v${c.v}.mp4`);
  if (existsSync(f)) try { return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString()); } catch { /* fall through */ }
  return Math.max(...c.notes.map((n: any) => Math.max(Number(n.time) || 0, Number(n.end) || 0))) + 1;
}
function shotBounds(c: Cut): number[] {
  const f = join(MEDIA, c.series, c.episode, `v${c.v}.shots.txt`);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
}
export function clampTime(t: number, bounds: number[], dur: number) {
  const end = bounds.find((b) => b > t + 1e-6) ?? dur;
  return t + Math.min(CLAMP_MAX, Math.max(0, (end - t) / 2));
}

type Ctx = {
  key: string; series: string; episode: string; v: number; first: boolean; duration: number; bounds: number[];
  ai: any[]; real: Real[]; grades: Grade[]; verdict: (string | null)[]; rank: number[];
};

function loadCtx(run: string, kind: MatchKind): { cuts: Ctx[]; all: Cut[]; labelsUsed: boolean } {
  const allReal = realNotes();
  const all = loadRun(run);
  const labels = existsSync(LABELS) ? readJSON<any>(LABELS).labels as { id: string; verdict: string }[] : [];
  const byId = new Map(labels.map((l) => [l.id, l.verdict]));
  const noted = all.filter((c) => realFor(allReal, c).length);
  const firstV = new Map<string, number>();
  for (const c of noted) { const e = `${c.series}|${c.episode}`; firstV.set(e, Math.min(firstV.get(e) ?? Infinity, c.v)); }
  let labelHits = 0;
  const cuts = noted.map((c) => {
    const real = realFor(allReal, c);
    const mf = matchFile(run, c.file, kind);
    const grades = (existsSync(mf) ? readJSON<Grade[]>(mf) : [])
      .filter((m) => m.h >= 0 && m.h < real.length && m.a >= 0 && m.a < c.notes.length && (m.grade === "same" || m.grade === "related"));
    const key = cutKey(c);
    const verdict = c.notes.map((n: any) => { const v = byId.get(`${key}|${hash10(n.text)}`) ?? null; if (v) labelHits++; return v; });
    return {
      key, series: c.series, episode: c.episode, v: c.v, first: firstV.get(`${c.series}|${c.episode}`) === c.v,
      duration: duration(c), bounds: shotBounds(c), ai: c.notes, real, grades, verdict, rank: rankForCeiling(c.notes),
    };
  });
  return { cuts, all, labelsUsed: labelHits > 0 };
}

// ---------- per-cut counts for a set of kept AI notes ----------
type Counts = {
  key: string; first: boolean; n: number; hit: number; hitMoment: number;
  ai: number; aiSame: number; aiAny: number; judgedN: number; judgedBad: number; judgedIncorrect: number; unlabeled: number;
  errRaw: number[]; errClamp: number[]; signedRaw: number[];
  fifth: { n: number[]; hit: number[] }; cat: Record<string, [number, number]>;
};

function count(c: Ctx, kept: Set<number>): Counts {
  const g = c.grades.filter((m) => kept.has(m.a));
  const sameH = new Map<number, number>(); // human -> ai (first "same")
  for (const m of g) if (m.grade === "same" && !sameH.has(m.h)) sameH.set(m.h, m.a);
  const momentH = new Set(g.map((m) => m.h));
  const aiSame = new Set(g.filter((m) => m.grade === "same").map((m) => m.a));
  const aiAny = new Set(g.map((m) => m.a));
  let judgedN = 0, judgedBad = 0, judgedIncorrect = 0, unlabeled = 0;
  for (const i of kept) {
    if (aiSame.has(i)) { judgedN++; continue; }
    const v = c.verdict[i];
    if (!v || !(INCORRECT.has(v) || MINOR.has(v) || GOOD.has(v))) { unlabeled++; continue; }
    judgedN++;
    if (INCORRECT.has(v)) { judgedBad++; judgedIncorrect++; } else if (MINOR.has(v)) judgedBad++;
  }
  const errRaw: number[] = [], errClamp: number[] = [], signedRaw: number[] = [];
  for (const [h, a] of sameH) {
    const t = c.ai[a].time, rt = c.real[h].time;
    signedRaw.push(t - rt); errRaw.push(Math.abs(t - rt));
    errClamp.push(Math.abs(clampTime(t, c.bounds, c.duration) - rt));
  }
  const fifth = { n: [0, 0, 0, 0, 0], hit: [0, 0, 0, 0, 0] };
  const cat: Record<string, [number, number]> = {};
  c.real.forEach((r, h) => {
    const f = Math.max(0, Math.min(4, Math.floor((5 * r.time) / c.duration)));
    fifth.n[f]++; if (sameH.has(h)) fifth.hit[f]++;
    const k = r.cats?.[0] ?? "?"; cat[k] ??= [0, 0]; cat[k][1]++; if (sameH.has(h)) cat[k][0]++;
  });
  return {
    key: c.key, first: c.first, n: c.real.length, hit: sameH.size, hitMoment: momentH.size,
    ai: kept.size, aiSame: aiSame.size, aiAny: aiAny.size, judgedN, judgedBad, judgedIncorrect, unlabeled,
    errRaw, errClamp, signedRaw, fifth, cat,
  };
}

// ---------- aggregate (ratio of sums over cuts) ----------
type Agg = Record<string, number>;
function aggregate(cs: Counts[], judged: boolean): Agg {
  const n = sum(cs.map((c) => c.n)), ai = sum(cs.map((c) => c.ai));
  const R = sum(cs.map((c) => c.hit)) / n;
  const fpStrict = 1 - sum(cs.map((c) => c.aiSame)) / ai;
  const fpLenient = 1 - sum(cs.map((c) => c.aiAny)) / ai;
  const jN = sum(cs.map((c) => c.judgedN));
  const fpJudged = judged && jN ? sum(cs.map((c) => c.judgedBad)) / jN : NaN;
  const fpJudgedIncorrect = judged && jN ? sum(cs.map((c) => c.judgedIncorrect)) / jN : NaN;
  const raw = cs.flatMap((c) => c.errRaw), cl = cs.flatMap((c) => c.errClamp);
  return {
    recall: R, recallMoment: sum(cs.map((c) => c.hitMoment)) / n,
    fpStrict, fpLenient, fpJudged, fpJudgedIncorrect,
    sStrict: 40 * R + 25 * (1 - fpStrict), sLenient: 40 * R + 25 * (1 - fpLenient), sJudged: 40 * R + 25 * (1 - fpJudged),
    tcMedianRaw: median(raw), tcMeanRaw: mean(raw), tcWithinRaw: raw.filter((e) => e <= WITHIN).length / raw.length,
    tcMedianClamp: median(cl), tcMeanClamp: mean(cl), tcWithinClamp: cl.filter((e) => e <= WITHIN).length / cl.length,
  };
}

function withCI(cs: Counts[], judged: boolean, seed: string) {
  const point = aggregate(cs, judged);
  const r = rng(seed), boots: Agg[] = [];
  for (let b = 0; b < B; b++) boots.push(aggregate(cs.map(() => cs[Math.floor(r() * cs.length)]), judged));
  const out: Record<string, { point: number | null; lo: number | null; hi: number | null }> = {};
  for (const k of Object.keys(point)) {
    const xs = boots.map((x) => x[k]);
    out[k] = { point: r3(point[k]), lo: r3(quant(xs, 0.025)), hi: r3(quant(xs, 0.975)) };
  }
  return out;
}

function scope(cs: Counts[], judged: boolean, seed: string) {
  const n = sum(cs.map((c) => c.n)), ai = sum(cs.map((c) => c.ai));
  const fifthN = [0, 1, 2, 3, 4].map((i) => sum(cs.map((c) => c.fifth.n[i]))), fifthH = [0, 1, 2, 3, 4].map((i) => sum(cs.map((c) => c.fifth.hit[i])));
  const cat: Record<string, [number, number]> = {};
  for (const c of cs) for (const [k, [h, t]] of Object.entries(c.cat)) { cat[k] ??= [0, 0]; cat[k][0] += h; cat[k][1] += t; }
  return {
    cuts: cs.length, strategistNotes: n, aiNotes: ai, matched: sum(cs.map((c) => c.hit)), matchedMoment: sum(cs.map((c) => c.hitMoment)),
    aiMatched: sum(cs.map((c) => c.aiSame)), aiSameOrRelated: sum(cs.map((c) => c.aiAny)),
    judged: judged ? { notes: sum(cs.map((c) => c.judgedN)), bad: sum(cs.map((c) => c.judgedBad)), incorrect: sum(cs.map((c) => c.judgedIncorrect)), unlabeled: sum(cs.map((c) => c.unlabeled)) } : null,
    timecodePairs: sum(cs.map((c) => c.errRaw.length)),
    signedErrMedian: r2(median(cs.flatMap((c) => c.signedRaw))),
    metrics: withCI(cs, judged, seed),
    byFifth: fifthN.map((t, i) => ({ fifth: i + 1, notes: t, hits: fifthH[i], recall: r3(fifthH[i] / t) })),
    byCategory: Object.entries(cat).sort((a, b) => b[1][1] - a[1][1]).map(([k, [h, t]]) => ({ category: k, notes: t, hits: h, recall: r3(h / t) })),
  };
}

// ---------- main ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run", "r5-audio")!;
  const kind = (arg("matches") as MatchKind | undefined) ?? bestKind(run);
  const ceiling = arg("ceiling") ? Number(arg("ceiling")) : null;
  const clamp = process.argv.includes("--clamp");
  const seed = arg("seed", "brief")!;
  const ks = arg("k", "10,15,20,25,30")!.split(",").map(Number);
  if (ceiling !== null && !(ceiling > 0)) throw new Error("--ceiling needs a positive number of seconds per note");

  const { cuts, all, labelsUsed } = loadCtx(run, kind);
  if (!cuts.length) throw new Error(`run ${run} has no noted cuts`);
  const hasLabels = cuts.some((c) => c.grades.length);
  if (!hasLabels) throw new Error(`run ${run} has no ${kind} match labels; judge it first (node scripts/eval.ts --run ${run} ...)`);
  const keptOf = (c: Ctx) => new Set(ceiling === null ? c.ai.map((_, i) => i) : c.rank.slice(0, Math.ceil(c.duration / ceiling)));
  const counts = cuts.map((c) => count(c, keptOf(c)));
  // Judged FP only when the verdict file covers this run: at least 80% of its unmatched notes need a verdict
  // (labels are keyed by note-text hash, so another run's notes only match by coincidence).
  const full = ceiling === null ? counts : cuts.map((c) => count(c, new Set(c.ai.map((_, i) => i))));
  const aiOnly = sum(full.map((c) => c.ai - c.aiSame)), aiOnlyLabeled = sum(full.map((c) => c.judgedN - c.aiSame));
  const labelCoverage = aiOnly ? aiOnlyLabeled / aiOnly : 0;
  const judged = labelsUsed && labelCoverage >= MIN_LABEL_COVERAGE;

  const variant = [run, kind !== bestKind(run) ? kind : "", ceiling !== null ? `c${ceiling}` : "", clamp ? "clamp" : ""].filter(Boolean).join("-");
  const scopes = { all: scope(counts, judged, `${seed}|all`), first: scope(counts.filter((c) => c.first), judged, `${seed}|first`) };

  // Top-K table: top K of the kept notes in ceiling order (point estimates only).
  const kRows = (first: boolean) => [...ks, Infinity].map((K) => {
    const cs = cuts.filter((c) => !first || c.first).map((c) => { const kept = keptOf(c); return count(c, new Set(c.rank.filter((i) => kept.has(i)).slice(0, K))); });
    const a = aggregate(cs, judged);
    return { k: Number.isFinite(K) ? K : "all", aiNotes: sum(cs.map((c) => c.ai)), recall: r3(a.recall), fpStrict: r3(a.fpStrict), fpLenient: r3(a.fpLenient), fpJudged: r3(a.fpJudged), sStrict: r1(a.sStrict), sLenient: r1(a.sLenient), sJudged: r1(a.sJudged) };
  });
  const kTable = { first: kRows(true), all: kRows(false) };

  // Cost and wall time over the reviewed cuts that paid for their model calls; a cut replayed from the call or
  // result cache costs $0 and a few seconds, and would pull both numbers down. The ceiling does not change them.
  const paid = all.filter((c) => Number(c.cost) > 0), priced = paid.length ? paid : all;
  const costs = priced.map((c) => Number(c.cost)).filter(Number.isFinite), secs = priced.map((c) => Number((c as any).secs)).filter(Number.isFinite);
  const notedCost = cuts.map((c) => Number(priced.find((x) => cutKey(x) === c.key)?.cost)).filter(Number.isFinite);
  const cost = {
    cutsReviewed: all.length, cutsPriced: paid.length, costPerReview: r3(mean(costs)), costPerNotedCut: r3(mean(notedCost)),
    secsP50: r1(median(secs)), secsP90: r1(quant(secs, 0.9)),
    source: `.cache/runs/${run}/*.json cost, secs` + (paid.length && paid.length < all.length ? ` (${paid.length} of ${all.length} cuts; the rest were replayed from the cache)` : ""),
  };

  const notesPerCut = cuts.map((c, i) => ({
    cut: c.key, first: c.first, duration: r1(c.duration), strategist: c.real.length, ai: c.ai.length, kept: counts[i].ai,
    matched: counts[i].hit, recall: r3(counts[i].hit / c.real.length), aiMatchedShare: r3(counts[i].aiSame / counts[i].ai),
  }));

  const out = {
    generatedAt: new Date().toISOString(), run, variant, matches: kind, matchFiles: kind === "maj" ? "_match2maj" : "_match2",
    ceiling: ceiling === null ? null : { secondsPerNote: ceiling, rule: "keep at most ceil(duration / N) notes per cut", order: "passes desc, severity must>should>nit, time asc, index" },
    clamp, timecodeHeadline: clamp ? "clamped" : "raw", bootstrap: { B, seed, cluster: "cut", level: 0.95 },
    judgedLabels: {
      file: "evals/labels/aionly.model.json", used: judged, coverageOfUnmatched: r3(labelCoverage), minCoverage: MIN_LABEL_COVERAGE,
      status: existsSync(LABELS) ? readJSON<any>(LABELS).status : "missing", bad: [...INCORRECT, ...MINOR], good: [...GOOD], matchedCountsAsGood: true,
    },
    definitions: {
      recall: "strategist notes with a 'same' grade from a kept AI note / strategist notes",
      fpStrict: "kept AI notes without a 'same' grade / kept AI notes",
      fpLenient: "kept AI notes with neither 'same' nor 'related' / kept AI notes",
      fpJudged: "kept AI notes graded incorrect or true-minor / kept AI notes with a verdict ('same' counts as good)",
      S: "40*recall + 25*(1 - FP), per FP definition",
      clamp: "t + min(1.5, (shotEnd - t)/2), shotEnd = next shot boundary after t or cut end",
      firstCuts: "first noted cut of each episode",
    },
    cost, scopes, kTable, notesPerCut,
  };
  const file = join(RESULTS, `brief-${variant}.json`);
  writeJSON(file, out);

  // ---------- print ----------
  const m = (s: keyof typeof scopes, k: string) => scopes[s].metrics[k];
  const ci = (s: keyof typeof scopes, k: string, pts = false) => {
    const x = m(s, k);
    if (x.point === null) return "-";
    return pts ? `${x.point.toFixed(1)} [${x.lo!.toFixed(1)}, ${x.hi!.toFixed(1)}]` : `${P(x.point)} [${P(x.lo)}, ${P(x.hi)}]`;
  };
  console.log(`\nbrief score  run=${run}  matches=${kind}  ceiling=${ceiling ?? "none"}  timecode=${clamp ? "clamped" : "raw"}  judged labels=${judged ? "yes" : "no"} (cover ${(labelCoverage * 100).toFixed(0)}% of unmatched notes)`);
  console.log(`cuts: ${scopes.all.cuts} noted (${scopes.first.cuts} first cuts), strategist notes ${scopes.all.strategistNotes} (${scopes.first.strategistNotes}), AI notes kept ${scopes.all.aiNotes} (${scopes.first.aiNotes})`);
  console.log(`\n| metric (95% CI, cut bootstrap) | all cuts | first cuts |\n|---|---|---|`);
  const rows: [string, string, boolean][] = [
    ["recall (same note)", "recall", false], ["recall (same or related)", "recallMoment", false],
    ["FP strict", "fpStrict", false], ["FP lenient", "fpLenient", false], ["FP judged", "fpJudged", false],
    ["S strict", "sStrict", true], ["S lenient", "sLenient", true], ["S judged", "sJudged", true],
  ];
  for (const [label, k, pts] of rows) console.log(`| ${label} | ${ci("all", k, pts)} | ${ci("first", k, pts)} |`);
  const tcRow = (s: keyof typeof scopes, w: "Raw" | "Clamp") => `median ${m(s, `tcMedian${w}`).point?.toFixed(2)} s, mean ${m(s, `tcMean${w}`).point?.toFixed(2)} s, ≤2 s ${P(m(s, `tcWithin${w}`).point)}`;
  console.log(`| timecode raw | ${tcRow("all", "Raw")} | ${tcRow("first", "Raw")} |`);
  console.log(`| timecode clamped | ${tcRow("all", "Clamp")} | ${tcRow("first", "Clamp")} |`);
  console.log(`| AI early (median signed error) | ${scopes.all.signedErrMedian} s | ${scopes.first.signedErrMedian} s |`);
  if (judged) console.log(`judged: ${scopes.all.judged!.bad} bad of ${scopes.all.judged!.notes} with a verdict (${scopes.all.judged!.unlabeled} without), incorrect-only ${P(m("all", "fpJudgedIncorrect").point)}`);
  console.log(`cost per review $${cost.costPerReview} (noted cuts $${cost.costPerNotedCut}), wall p50 ${cost.secsP50} s, p90 ${cost.secsP90} s over ${cost.cutsReviewed} cuts`);

  for (const s of ["first", "all"] as const) {
    console.log(`\nK per cut vs score, ${s} cuts (order: passes, severity, time)\n| K | AI notes | recall | FP strict | FP lenient | FP judged | S strict | S lenient | S judged |\n|---|---|---|---|---|---|---|---|---|`);
    for (const r of kTable[s]) console.log(`| ${r.k} | ${r.aiNotes} | ${P(r.recall)} | ${P(r.fpStrict)} | ${P(r.fpLenient)} | ${P(r.fpJudged)} | ${r.sStrict ?? "-"} | ${r.sLenient ?? "-"} | ${r.sJudged ?? "-"} |`);
  }
  console.log(`\nrecall by position of the strategist note (fifths of the cut)\n| scope | 1 | 2 | 3 | 4 | 5 |\n|---|---|---|---|---|---|`);
  for (const s of ["all", "first"] as const) console.log(`| ${s} | ${scopes[s].byFifth.map((f) => `${P(f.recall)} (${f.hits}/${f.notes})`).join(" | ")} |`);
  console.log(`\nrecall by strategist category, all cuts\n| category | hits/notes | recall |\n|---|---|---|`);
  for (const c of scopes.all.byCategory) console.log(`| ${c.category} | ${c.hits}/${c.notes} | ${P(c.recall)} |`);
  console.log(`\nnotes per cut\n| cut | first | dur s | strategist | AI | kept | matched | recall |\n|---|---|---|---|---|---|---|---|`);
  for (const r of notesPerCut) console.log(`| ${r.cut} | ${r.first ? "yes" : ""} | ${r.duration} | ${r.strategist} | ${r.ai} | ${r.kept} | ${r.matched} | ${P(r.recall)} |`);
  console.log(`\nwrote ${file}`);
}

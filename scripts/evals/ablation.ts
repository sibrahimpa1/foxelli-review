// Ablation table: one row per brief-scorer output (.cache/evals/brief-*.json, written by scripts/evals/brief.ts).
// No model calls. Writes evals/ablation.json (numbers only, no note text) and prints a markdown table.
// Cost per review and p50 wall time come from the brief file (.cache/runs/<run>/*.json cost/secs, cuts that paid for
// their model calls); a run that only re-merged another run's cached calls takes that run's numbers and says so.
// S is shown on first cuts (closest to what Foxelli uploads); the JSON holds every scope and every FP definition.
// Usage: node scripts/evals/ablation.ts
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJSON, writeJSON, ROOT } from "../lib.ts";
import { RESULTS } from "./split.ts";

const P = (x: number | null | undefined) => (x === null || x === undefined ? "-" : `${(x * 100).toFixed(1)}%`);
const N = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "-" : x.toFixed(d));

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = existsSync(RESULTS) ? readdirSync(RESULTS).filter((f) => /^brief-.+\.json$/.test(f)).sort() : [];
  if (!files.length) { console.error(`no brief-*.json in ${RESULTS}; run node scripts/evals/brief.ts first`); process.exit(1); }
  // A run that only re-merged another run's cached model calls cost nothing itself: it takes that run's cost and time.
  const COST_FROM: Record<string, string> = { "v3-h": "v3-c" };
  const briefOf = (run: string) => { const f = files.find((x) => x === `brief-${run}.json`); return f ? readJSON<any>(join(RESULTS, f)) : null; };

  const rows = files.map((f) => {
    const b = readJSON<any>(join(RESULTS, f));
    const a = b.scopes.all.metrics, fc = b.scopes.first.metrics;
    const tcKey = b.clamp ? "tcMedianClamp" : "tcMedianRaw";
    const paidBy = COST_FROM[b.run] ? briefOf(COST_FROM[b.run]) : null;
    const p50 = (paidBy ?? b).cost?.secsP50 ?? null;
    const cost = (paidBy ?? b).cost?.costPerReview ?? null;
    const costSource = paidBy ? `same model calls as ${COST_FROM[b.run]} (re-merged from the call cache); cost and time are that run's` : b.cost?.source ?? null;
    return {
      variant: b.variant, run: b.run, matches: b.matches, ceiling: b.ceiling?.secondsPerNote ?? null, timecode: b.timecodeHeadline,
      aiNotes: { all: b.scopes.all.aiNotes, first: b.scopes.first.aiNotes },
      recall: { all: a.recall, first: fc.recall },
      fpStrict: { all: a.fpStrict, first: fc.fpStrict },
      fpLenient: { all: a.fpLenient, first: fc.fpLenient },
      fpJudged: { all: a.fpJudged, first: fc.fpJudged },
      S: { strict: { all: a.sStrict, first: fc.sStrict }, lenient: { all: a.sLenient, first: fc.sLenient }, judged: { all: a.sJudged, first: fc.sJudged } },
      timecodeMedian: { headline: a[tcKey].point, raw: a.tcMedianRaw.point, clamped: a.tcMedianClamp.point, within2sHeadline: a[b.clamp ? "tcWithinClamp" : "tcWithinRaw"].point },
      costPerReview: cost, wallP50: p50, costSource, generatedAt: b.generatedAt,
    };
  });
  writeJSON(join(ROOT, "evals", "ablation.json"), {
    generatedAt: new Date().toISOString(),
    note: "From cached judge labels only (brief.ts). Intervals: 95% cut-clustered bootstrap, {point, lo, hi}. S = 40*recall + 25*(1 - FP). First cuts = first noted cut per episode.",
    rows,
  });

  console.log(`| variant | matches | ceiling | AI notes (first) | recall all | recall first | FP strict all / first | FP judged all / first | S strict first | S judged first | timecode median | $/review | p50 s |`);
  console.log(`|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
  for (const r of rows) {
    console.log(`| ${r.variant} | ${r.matches} | ${r.ceiling ? `1/${r.ceiling}s` : "none"} | ${r.aiNotes.all} (${r.aiNotes.first}) | ${P(r.recall.all.point)} [${P(r.recall.all.lo)}, ${P(r.recall.all.hi)}] | ${P(r.recall.first.point)} | ${P(r.fpStrict.all.point)} / ${P(r.fpStrict.first.point)} | ${P(r.fpJudged.all.point)} / ${P(r.fpJudged.first.point)} | ${N(r.S.strict.first.point)} | ${N(r.S.judged.first.point)} | ${N(r.timecodeMedian.headline, 2)} s ${r.timecode} | ${r.costPerReview === null ? "-" : `$${N(r.costPerReview, 3)}`} | ${N(r.wallP50, 0)} |`);
  }
  console.log(`\nwrote ${join(ROOT, "evals", "ablation.json")}`);
}

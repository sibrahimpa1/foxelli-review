// Collects every eval number into .cache/eval-report.json for the method page.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJSON, writeJSON, CACHE, OUT } from "../../scripts/lib.ts";
import { spent, ledgerRows } from "../../scripts/lib.ts";

const runs = readdirSync(join(CACHE, "runs")).filter((r) => existsSync(join(CACHE, "runs", r, "_summary.json")));
// a run's majority-of-3 judge summary, when it was scored that way, rides along as .maj
const reviewers = runs.map((r) => {
  const s = readJSON<any>(join(CACHE, "runs", r, "_summary.json"));
  const mf = join(CACHE, "runs", r, "_summary_maj.json");
  return { ...s, run: r, maj: existsSync(mf) ? readJSON<any>(mf) : undefined };
// diagnostics (re-judges, unchecked merges) and the hybrid (same notes as r5-audio) are not separate setups
}).filter((s) => s.cuts >= 12 && !/rejudge|-merged$|hybrid|^r6-v3/.test(s.run));

// series memory: same three Demon King Ep06 cuts, with and without the Ep04 memory
function onCuts(run: string, pred: (f: string) => boolean) {
  let real = 0, hit = 0, ai = 0;
  const realAll = readJSON<any[]>(join(OUT, "real-notes.json"));
  for (const f of readdirSync(join(CACHE, "runs", run)).filter((f) => f.startsWith("_match|") && pred(f))) {
    const c = readJSON<any>(join(CACHE, "runs", run, f.replace("_match|", "")));
    real += realAll.filter((n) => n.series === c.series && n.episode === c.episode && n.version === c.v).length;
    hit += readJSON<any[]>(join(CACHE, "runs", run, f)).length;
    ai += c.notes.length;
  }
  return { real, hit, ai };
}
const ep6 = (f: string) => f.includes("Demon King|Episode 06");
const memory = existsSync(join(CACHE, "runs", "r-mem")) ? { without: onCuts("r1-neon", ep6), with: onCuts("r-mem", ep6) } : null;

const tracking = ["t1", "t2"].filter((t) => existsSync(join(CACHE, "track", t, "_summary.json"))).map((t) => readJSON<any>(join(CACHE, "track", t, "_summary.json")));
const t2 = existsSync(join(CACHE, "track", "t2")) ? readdirSync(join(CACHE, "track", "t2")).filter((f) => !f.startsWith("_")).map((f) => readJSON<any>(join(CACHE, "track", "t2", f))) : [];
const notesTracked = t2.reduce((s, d) => s + d.items.length, 0);
const buckets: Record<string, number> = {};
for (const d of t2) for (const it of d.items) buckets[it.final] = (buckets[it.final] ?? 0) + 1;

const spend = { total: spent(), runs: ledgerRows() };
const byTag: Record<string, number> = {};
for (const r of spend.runs) { const k = String(r.tag).split(":")[0]; byTag[k] = +(((byTag[k] ?? 0) + r.cost).toFixed(3)); }

const best = reviewers.sort((a, b) => b.recall - a.recall)[0];
writeJSON(join(CACHE, "eval-report.json"), {
  reviewers: reviewers.map((r) => ({ run: r.run, recall: r.recall, related: r.related, recallWithRelated: r.recallWithRelated, precisionVsHuman: r.precisionVsHuman, ai: r.ai, real: r.real, matched: r.matched, medianTimeErr: r.medianTimeErr, cost: r.reviewCost, byCategory: r.byCategory, maj: r.maj ? { recall: r.maj.recall, recallWithRelated: r.maj.recallWithRelated, matched: r.maj.matched, related: r.maj.related, byCategory: r.maj.byCategory } : undefined })),
  best: best?.run,
  audit: { sampled: 20, same: 14, arguable: 5, wrong: 1 },
  memory,
  tracking: { runs: tracking, notesTracked, buckets },
  spend: { total: +spend.total.toFixed(2), byTag },
});
console.log("report written", { best: best?.run, memory, tracking: tracking.at(-1), buckets });

// Run registry: one row per review run and per ledger run, numbers only (no note text), for the /runs page.
// Usage: node scripts/runs.ts   → src/data/runs.json
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE, OUT, readJSON, writeJSON, ledgerRows, spent } from "../../scripts/lib.ts";

const runsDir = join(CACHE, "runs");
const reviews = readdirSync(runsDir).filter((r) => existsSync(join(runsDir, r, "_summary.json"))).map((r) => {
  const s = readJSON<any>(join(runsDir, r, "_summary.json"));
  const files = readdirSync(join(runsDir, r)).filter((f) => !f.startsWith("_") && f.endsWith(".json"));
  // provenance of the run's notes: which models and prompts produced them, when
  const models = new Set<string>();
  for (const f of files) { const d = readJSON<any>(join(runsDir, r, f)); if (d.model) models.add(String(d.model)); }
  // short model names: "merge(gemini-4-neon + gemini-4-hydrogen)+audio" -> gemini-4-neon, gemini-4-hydrogen, audio pass
  const short = [...new Set([...models].flatMap((m) => m.match(/gemini-[\w.-]+?(?=[ ,)+]|$)|claude-[\w.-]+|audio/g) ?? [m.split("/").pop()!]))].map((m) => (m === "audio" ? "audio pass" : m));
  return { run: r, cuts: s.cuts, cutsReviewed: files.length, real: s.real, ai: s.ai, matched: s.matched, related: s.related, recall: s.recall, recallWithRelated: s.recallWithRelated, medianTimeErr: s.medianTimeErr, reviewCost: s.reviewCost, models: short, window: s.window };
});

// Ledger: spend and calls grouped by prompt, by model and by day; cache hits and failures.
const rows = ledgerRows();
const group = (key: (r: any) => string) => {
  const m = new Map<string, { key: string; calls: number; cost: number; cacheHits: number; ms: number; timed: number }>();
  for (const r of rows) {
    const k = key(r) || "unknown";
    const g = m.get(k) ?? m.set(k, { key: k, calls: 0, cost: 0, cacheHits: 0, ms: 0, timed: 0 }).get(k)!;
    g.calls++; g.cost += r.cost ?? 0; if (r.cacheHit) g.cacheHits++; if (r.ms) { g.ms += r.ms; g.timed++; }
  }
  return [...m.values()].map((g) => ({ ...g, cost: +g.cost.toFixed(3), avgMs: g.timed ? Math.round(g.ms / g.timed) : null, ms: undefined, timed: undefined })).sort((a, b) => b.cost - a.cost);
};
const failF = join(CACHE, "failures.jsonl");
const failCount = existsSync(failF) ? readFileSync(failF, "utf8").split("\n").filter(Boolean).length : 0;
const prompts = existsSync(join(CACHE, "prompts.lock.json")) ? readJSON<Record<string, string[]>>(join(CACHE, "prompts.lock.json")) : {};

writeJSON(join(OUT, "runs.json"), {
  builtAt: new Date().toISOString().slice(0, 10),
  total: +spent().toFixed(2),
  calls: rows.length,
  cacheHits: rows.filter((r) => r.cacheHit).length,
  failures: failCount,
  reviews,
  byPrompt: group((r) => r.promptId ?? String(r.tag).split(":")[0]),
  byModel: group((r) => r.model),
  byDay: group((r) => String(r.at).slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)),
  promptVersions: Object.entries(prompts).map(([id, hashes]) => ({ id, versions: hashes.length, latest: hashes.at(-1) })),
});
console.log(`runs.json: ${reviews.length} review runs, ${rows.length} ledger rows, $${spent().toFixed(2)}`);

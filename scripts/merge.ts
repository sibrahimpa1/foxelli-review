// Merges several review passes of the same cut into one list: clusters notes about the same problem,
// keeps one well-written note per cluster, and records how many passes raised it (agreement = confidence).
// Usage: node scripts/merge.ts --from r1-neon,r1-hydrogen --run r2-merge [--max-per-min 12]
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chat, parseJSON, writeJSON, readJSON, tc, pool, CACHE } from "./lib.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const from = arg("from", "r1-neon,r1-hydrogen")!.split(",");
const run = arg("run", "r2-merge")!;
const perMin = Number(arg("max-per-min", "12"));

const files = readdirSync(join(CACHE, "runs", from[0])).filter((f) => !f.startsWith("_") && f.endsWith(".json"));
await pool(files, 6, async (f) => {
  const out = join(CACHE, "runs", run, f);
  if (existsSync(out)) return;
  const passes = from.map((r) => join(CACHE, "runs", r, f)).filter(existsSync).map((p) => readJSON<any>(p));
  if (!passes.length) return;
  const all = passes.flatMap((p, k) => p.notes.map((n: any) => ({ ...n, pass: k })));
  const dur = Math.max(...all.map((n: any) => n.end ?? n.time), 60);
  const cap = Math.max(8, Math.round((dur / 60) * perMin));
  const r = await chat({
    model: "anthropic/claude-sonnet-5.5", json: true, temperature: 0, tag: `merge:${run}`,
    content: `${passes.length} independent reviewers watched the same microdrama cut ("${passes[0].series}", ${passes[0].episode}, v${passes[0].v}) and left timecoded notes. Merge them into one review for the editor.

1. Cluster notes that describe the same problem at the same moment (within ~3s, or the same scene-level issue).
2. For each cluster write ONE note: keep the most specific wording (names, objects, lines), in the same short direct strategist voice, lowercase is fine. Keep the best fix if any. time = the earliest accurate time in the cluster.
3. passes = how many different reviewers raised it (count reviewers, not notes).
4. Drop vague notes nobody else confirms if they are generic ("pacing could be tighter"). Keep specific single-reviewer notes: they are often right.
5. Return at most ${cap} notes, the most important first by: release-blocking, then confirmed by more reviewers, then specificity. Then sort the kept notes by time.

Notes:
${all.map((n: any, i: number) => `#${i} R${n.pass + 1} @${tc(n.time)} [${n.sev}; ${(n.cats ?? []).join(",")}] ${n.text}${n.fix ? ` FIX: ${n.fix}` : ""}`).join("\n")}

Return {"summary":"two sentences: verdict and biggest problem","notes":[{"time":0,"end":0,"cats":[],"sev":"must|should|nit","text":"","fix":"","passes":2}]}`,
  });
  const merged = parseJSON<{ summary: string; notes: any[] }>(r.text);
  merged.notes = merged.notes.filter((n) => Number.isFinite(n.time)).sort((a, b) => a.time - b.time);
  writeJSON(out, {
    ...passes[0], run, model: `merge(${passes.map((p) => p.model.split("/")[1]).join(" + ")})`,
    summary: merged.summary || passes[0].summary, notes: merged.notes,
    cost: passes.reduce((s, p) => s + (p.cost ?? 0), 0) + r.cost,
  });
  console.log(`${f}: ${all.length} -> ${merged.notes.length}`);
});

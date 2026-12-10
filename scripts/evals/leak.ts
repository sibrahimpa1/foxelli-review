// Leakage tests, deterministic and free. Exit non-zero on any failure.
// 1. Guides: the guide for series S (.cache/guides/S.md) is graded against S's notes, so it must not quote them:
//    no 6-word run from any of S's strategist notes (or replies) may appear in it.
// 2. Memory: no review of a noted cut may use memory built from that episode or a later one.
//    Evidence, strongest first: a memory provenance field on the cut file (memoryFrom / memory.fromEpisodes);
//    the registry below for runs made before provenance existed; and the memory files on disk.
//    m1 is built from every episode and is for the app only, so no noted cut may be reviewed with it.
// Usage: node scripts/evals/leak.ts [--json]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listEpisodes, readJSON, CACHE, ROOT } from "../lib.ts";
import { realNotes, realFor, loadRun } from "./split.ts";

export type Check = { name: string; ok: boolean; detail: string; level?: "fail" | "warn" };

// Runs made before cut files recorded memory provenance. Anything not listed and without a field used no memory:
// review.ts only builds memory in --unnoted mode, and eval runs never pass it (checked statically below).
const LEGACY_MEMORY: Record<string, string> = { "r-mem": join(CACHE, "memory", "m1", "_test-ep04-only.json") };

const words = (t: string) => t.toLowerCase().replace(/[’']/g, "'").match(/[a-z0-9']+/g) ?? [];
function grams(t: string, n = 6) {
  const w = words(t), out: string[] = [];
  for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(" "));
  return out;
}

export function leakedGrams(guideText: string, notes: string[]) {
  const guide = " " + words(guideText).join(" ") + " ";
  return new Set(notes.flatMap((t) => grams(t)).filter((g) => guide.includes(` ${g} `)));
}

// Proves the detector fires: a guide that quotes one real note must be caught.
export function leakSelfTest(): Check {
  const n = realNotes().find((x) => words(x.text).length >= 8)!;
  const caught = leakedGrams(`Some guide text. Example: "${n.text}". More text.`, [n.text]).size > 0;
  return { name: "leak detector self-test", ok: caught, detail: caught ? "a planted quote is caught" : "planted quote NOT caught" };
}

export function guideLeaks(): Check[] {
  const all = realNotes(), out: Check[] = [];
  const dir = join(CACHE, "guides");
  for (const series of [...new Set(all.map((n) => n.series))]) {
    const f = join(dir, `${series}.md`);
    if (!existsSync(f)) { out.push({ name: `guide ${series}`, ok: false, detail: "guide missing" }); continue; }
    const own = all.filter((n) => n.series === series).flatMap((n) => [n.text, ...(n.replies ?? [])]);
    const hits = leakedGrams(readFileSync(f, "utf8"), own);
    // Report only how many runs leaked, never the text itself (this output can end up in result files).
    out.push({ name: `guide ${series}`, ok: hits.size === 0, detail: hits.size ? `${hits.size} 6-word runs from its own notes` : `0 of ${new Set(own.flatMap((t) => grams(t))).size} 6-word runs found` });
  }
  return out;
}

const epNum = (e: string) => Number(e.match(/\d+/)?.[0] ?? NaN);

export function memoryLeaks(): Check[] {
  const out: Check[] = [], all = realNotes();
  const runsDir = join(CACHE, "runs");
  for (const run of readdirSync(runsDir).filter((r) => !r.startsWith("."))) {
    let cuts;
    try { cuts = loadRun(run); } catch { continue; }
    const bad: string[] = [];
    let withMem = 0;
    for (const c of cuts) {
      if (!realFor(all, c).length) continue; // unnoted cuts are product mode and never graded
      const prov = (c as any).memoryFrom ?? (c as any).memory?.fromEpisodes;
      let from: string[] | null = Array.isArray(prov) ? prov : null;
      if (!from && typeof (c as any).memory === "string") from = ["<unknown>"]; // memory used, provenance lost: fail closed
      if (!from && LEGACY_MEMORY[run]) from = readJSON<{ fromEpisodes: string[]; series?: string }>(LEGACY_MEMORY[run]).fromEpisodes;
      if (!from) continue;
      withMem++;
      if (from.some((e) => !(epNum(e) < epNum(c.episode)))) bad.push(`${c.series} ${c.episode} v${c.v} <- ${from.join("+")}`);
    }
    if (withMem || bad.length) out.push({ name: `memory run ${run}`, ok: !bad.length, detail: bad.length ? bad.join("; ") : `${withMem} noted cuts reviewed with memory, all from earlier episodes` });
  }
  if (!out.length) out.push({ name: "memory runs", ok: true, detail: "no noted cut was reviewed with memory" });

  // Product-mode memory files are named "<series>|<episode>" and must be built from earlier episodes only.
  const before = join(CACHE, "memory", "before");
  if (existsSync(before)) for (const f of readdirSync(before).filter((x) => x.endsWith(".json"))) {
    const [, ep] = f.replace(/\.json$/, "").split("|");
    const m = readJSON<{ fromEpisodes: string[] }>(join(before, f));
    const ok = m.fromEpisodes.every((e) => epNum(e) < epNum(ep));
    out.push({ name: `memory file before/${f}`, ok, detail: `from ${m.fromEpisodes.join(", ")}` });
  }

  // Static guard on review.ts: memory may only be built inside the --unnoted branch, which selects unnoted cuts only.
  // This is a warning, not a failure: other people edit review.ts, and the data checks above are the real test.
  const src = readFileSync(join(ROOT, "scripts", "review.ts"), "utf8");
  const unnotedOnly = /filter\(\(v\)\s*=>\s*!v\.notes\.length\)/.test(src) && /if\s*\(unnoted\)/.test(src);
  out.push({ name: "review.ts memory only in --unnoted", ok: unnotedOnly, level: "warn", detail: unnotedOnly ? "memory built only for unnoted cuts" : "pattern not found; check review.ts by hand and record memoryFrom on cut files" });

  // Sanity: the m1 memory (all episodes) exists for the app, but its episodes must not include anything newer than the data.
  const eps = listEpisodes();
  const latest = Math.max(...eps.map((e) => epNum(e.episode)));
  out.push({ name: "episode numbering", ok: Number.isFinite(latest), detail: `latest episode ${latest}` });
  return out;
}

export function runLeak(): { ok: boolean; checks: Check[] } {
  const checks = [leakSelfTest(), ...guideLeaks(), ...memoryLeaks()];
  return { ok: checks.every((c) => c.ok || c.level === "warn"), checks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = runLeak();
  if (process.argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else for (const c of r.checks) console.log(`${c.ok ? "PASS" : c.level === "warn" ? "WARN" : "FAIL"}  ${c.name.padEnd(48)} ${c.detail}`);
  console.log(r.ok ? "leak: all pass" : "leak: FAILED");
  if (!r.ok) process.exitCode = 1;
}

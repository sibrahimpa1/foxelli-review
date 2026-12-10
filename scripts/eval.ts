// Scores a run against the real strategist notes on the same cuts.
// A match = same underlying issue (LLM judge) AND within the time window. One AI note can cover one real note.
// Usage: node scripts/eval.ts --run r1 [--window 4]
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chat, parseJSON, readJSON, writeJSON, CACHE, OUT, tc, pool } from "./lib.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const JUDGE = "anthropic/claude-sonnet-5.5";

type Real = { id: string; series: string; episode: string; version: number; time: number; text: string; cats: string[]; sev: string };

export async function judgeCut(real: Real[], ai: { time: number; text: string; cats?: string[] }[], window: number, tag: string) {
  if (!real.length || !ai.length) return [];
  const r = await chat({
    model: JUDGE, json: true, temperature: 0, tag,
    content: `Two reviewers watched the same video cut. Match each HUMAN note to the AI note that raises the same underlying problem about the same moment.
Rules:
- Same problem, not just same category. "too long" vs "unnecessary frame" on the same shot = match. "not clear what happens" vs "needs close-up of the ring so we see it pulse" = match if the AI's fix addresses the same confusion.
- Times must be within ${window}s of each other, or both describe the same scene-level issue spanning that moment.
- Each AI note can match at most one human note, and vice versa. Prefer the closest in time when several qualify.
- Be strict: a vague AI note that would technically cover anything ("pacing could be tighter") does not match a specific human note.

HUMAN notes:
${real.map((n, i) => `H${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n")}

AI notes:
${ai.map((n, i) => `A${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n")}

Return {"matches":[{"h":0,"a":3,"why":"few words"}]}`,
  });
  return parseJSON<{ matches: { h: number; a: number; why: string }[] }>(r.text).matches
    .filter((m) => real[m.h] && ai[m.a] && Math.abs(real[m.h].time - ai[m.a].time) <= window + 2);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run")!;
  const window = Number(arg("window", "4"));
  const realAll = readJSON<Real[]>(join(OUT, "real-notes.json"));
  const dir = join(CACHE, "runs", run);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const per = await pool(files, 6, async (f) => {
    const cut = readJSON<any>(join(dir, f));
    const real = realAll.filter((n) => n.series === cut.series && n.episode === cut.episode && n.version === cut.v);
    if (!real.length) return null;
    const mf = join(dir, `_match|${f}`);
    const matches = existsSync(mf) ? readJSON<any[]>(mf) : await judgeCut(real, cut.notes, window, `judge:${run}`);
    writeJSON(mf, matches);
    return { cut: `${cut.series} ${cut.episode} v${cut.v}`, real, ai: cut.notes, matches, cost: cut.cost };
  });
  const scored = per.filter(Boolean) as NonNullable<(typeof per)[number]>[];
  let R = 0, A = 0, M = 0, cost = 0;
  const catHit: Record<string, [number, number]> = {};
  const rows = scored.map((p) => {
    R += p.real.length; A += p.ai.length; M += p.matches.length; cost += p.cost ?? 0;
    const hit = new Set(p.matches.map((m: any) => m.h));
    p.real.forEach((n: Real, i: number) => { const c = n.cats?.[0] ?? "?"; catHit[c] ??= [0, 0]; catHit[c][1]++; if (hit.has(i)) catHit[c][0]++; });
    return `${p.cut.padEnd(44)} real ${String(p.real.length).padStart(3)}  ai ${String(p.ai.length).padStart(3)}  hit ${String(p.matches.length).padStart(3)}  recall ${(p.matches.length / Math.max(1, p.real.length) * 100).toFixed(0).padStart(3)}%`;
  });
  const timeErr = scored.flatMap((p) => p.matches.map((m: any) => Math.abs(p.real[m.h].time - p.ai[m.a].time)));
  const summary = {
    run, window, cuts: scored.length, real: R, ai: A, matched: M,
    recall: +(M / R).toFixed(3), precisionVsHuman: +(M / A).toFixed(3),
    medianTimeErr: +(timeErr.sort((a, b) => a - b)[Math.floor(timeErr.length / 2)] ?? 0).toFixed(2),
    reviewCost: +cost.toFixed(3),
    byCategory: Object.fromEntries(Object.entries(catHit).sort((a, b) => b[1][1] - a[1][1]).map(([k, [h, n]]) => [k, `${h}/${n}`])),
  };
  writeJSON(join(dir, "_summary.json"), summary);
  console.log(rows.join("\n"));
  console.log(summary);
}

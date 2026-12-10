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
    content: `Two reviewers watched the same video cut. For EACH human note, find the AI note (if any) that raises the SAME problem, and grade it.

Grades:
- "same": the strategist reading the AI note would say "yes, that is my note" — same moment AND same underlying problem (the AI may phrase it differently or be more specific, and its fix may differ). Example: H "not clear why it went dark then light again" / A "ballroom drops to black for a second then snaps back, reads as a glitch" = same.
- "related": same moment, but the AI is about a different aspect (H is about delivery of a line, A about the facial expression; H asks to rewrite a line, A says a different line is confusing; H says "still not clear", A says "looks AI"). Related is NOT a match.
- omit the human note if nothing is near it.
Times must be within ${window}s, unless both clearly describe the same scene-level issue.
Each AI note can be used for at most one human note.

HUMAN notes:
${real.map((n, i) => `H${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n")}

AI notes:
${ai.map((n, i) => `A${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n")}

Return {"grades":[{"h":0,"a":3,"grade":"same|related","why":"few words"}]}`,
  });
  const g = parseJSON<{ grades: { h: number; a: number; grade: string; why: string }[] }>(r.text).grades
    .filter((m) => real[m.h] && ai[m.a] && Math.abs(real[m.h].time - ai[m.a].time) <= window + 2);
  return g;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run")!;
  const window = Number(arg("window", "4"));
  const realAll = readJSON<Real[]>(join(OUT, "real-notes.json"));
  const dir = join(CACHE, "runs", run);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const per = await pool(files, 2, async (f) => {
    const cut = readJSON<any>(join(dir, f));
    const real = realAll.filter((n) => n.series === cut.series && n.episode === cut.episode && n.version === cut.v);
    if (!real.length) return null;
    const mf = join(dir, `_match2|${f}`);
    const matches = existsSync(mf) ? readJSON<any[]>(mf) : await judgeCut(real, cut.notes, window, `judge:${run}`);
    writeJSON(mf, matches);
    const same = matches.filter((m: any) => m.grade === "same");
    writeJSON(join(dir, `_match|${f}`), same); // what the app shows as "both caught"
    return { cut: `${cut.series} ${cut.episode} v${cut.v}`, real, ai: cut.notes, matches: same, related: matches.length - same.length, cost: cut.cost };
  });
  const scored = per.filter(Boolean) as NonNullable<(typeof per)[number]>[];
  let R = 0, A = 0, M = 0, cost = 0, REL = 0;
  const catHit: Record<string, [number, number]> = {};
  const rows = scored.map((p) => {
    R += p.real.length; A += p.ai.length; M += p.matches.length; cost += p.cost ?? 0; REL += p.related;
    const hit = new Set(p.matches.map((m: any) => m.h));
    p.real.forEach((n: Real, i: number) => { const c = n.cats?.[0] ?? "?"; catHit[c] ??= [0, 0]; catHit[c][1]++; if (hit.has(i)) catHit[c][0]++; });
    return `${p.cut.padEnd(44)} real ${String(p.real.length).padStart(3)}  ai ${String(p.ai.length).padStart(3)}  hit ${String(p.matches.length).padStart(3)}  recall ${(p.matches.length / Math.max(1, p.real.length) * 100).toFixed(0).padStart(3)}%`;
  });
  const timeErr = scored.flatMap((p) => p.matches.map((m: any) => Math.abs(p.real[m.h].time - p.ai[m.a].time)));
  const summary = {
    run, window, cuts: scored.length, real: R, ai: A, matched: M,
    recall: +(M / R).toFixed(3), precisionVsHuman: +(M / A).toFixed(3), related: REL, recallWithRelated: +((M + REL) / R).toFixed(3),
    medianTimeErr: +(timeErr.sort((a, b) => a - b)[Math.floor(timeErr.length / 2)] ?? 0).toFixed(2),
    reviewCost: +cost.toFixed(3),
    byCategory: Object.fromEntries(Object.entries(catHit).sort((a, b) => b[1][1] - a[1][1]).map(([k, [h, n]]) => [k, `${h}/${n}`])),
  };
  writeJSON(join(dir, "_summary.json"), summary);
  console.log(rows.join("\n"));
  console.log(summary);
}

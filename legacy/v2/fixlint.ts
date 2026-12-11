// W3.5 fix quality.
// 1. lintFix(): deterministic lint used by merge.v2 (a fix that fails becomes a question) and reported here.
// 2. Fix agreement: on "same" matches where the strategist note carries a fix, a small Sonnet text judge grades
//    the AI fix as same operation / compatible / conflicting.
// 3. Operation mix: FixOp distribution for AI notes vs strategist notes (strategist ops from the same judge call).
// Usage: node scripts/fixlint.ts --run r6-v2 --budget 0.4
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadSeries, chat, parseJSON, readJSON, writeJSON, tc, finish, CACHE, OUT, DATA } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";

export const FIX_OPS = ["cut", "trim", "extend", "insert", "reorder", "regenerate", "line-change", "line-add", "line-remove", "level", "pause", "caption"] as const;
export type FixOp = (typeof FIX_OPS)[number];
export type FixCost = "edit" | "revoice" | "regenerate";
export type FixV2 = { op: FixOp; detail: string; cost: FixCost };

// Cost follows the operation; extend and insert depend on whether footage exists, so the model's tag is kept for them.
const COST: Partial<Record<FixOp, FixCost>> = {
  cut: "edit", trim: "edit", reorder: "edit", caption: "edit",
  regenerate: "regenerate", "line-change": "revoice", "line-add": "revoice", "line-remove": "edit", level: "revoice", pause: "revoice",
};
export const costFor = (op: FixOp, model?: string): FixCost =>
  COST[op] ?? (model === "edit" || model === "regenerate" || model === "revoice" ? model : "edit");

const BANNED = /\b(rebuild|rewrite the (whole |entire )?(episode|scene|script)|restructure|reshoot (the )?(whole|entire|episode|scene)|add (a|another) (new )?scene|new scene|change the (plot|story|ending))\b/i;
const QUOTED = /["“”'‘’]([^"“”]{4,})["“”'‘’]/;
const STOP = new Set("The A An And But Or If When Then This That These Those Her His Their Our Your Its It He She They We You I Cut Trim Add Remove Insert Hold Keep Move Make Use Replace Swap Lower Raise Bring Drop Let Give Show Re Extend Change Reorder Regenerate Shorten Lengthen Put Start End Open Close VO SFX OK No Yes Pause Level Caption Line Shot Frame".split(" "));

// Names allowed in a fix: bible characters, cast sheet names, and every capitalised word of the bible (places, objects).
const nameCache = new Map<string, Set<string>>();
export function allowedNames(series: string): Set<string> {
  if (nameCache.has(series)) return nameCache.get(series)!;
  const s = loadSeries(series);
  const words = new Set<string>();
  const add = (t: string) => { for (const w of t.match(/[A-Za-z][A-Za-z'’-]+/g) ?? []) words.add(w.toLowerCase().replace(/['’]s$/, "")); };
  for (const c of s.characters) add(c.name);
  for (const r of s.reference_images) add(r.character);
  if (existsSync(join(DATA, series, "cast"))) for (const f of readdirSync(join(DATA, series, "cast"))) add(f.replace(/\.\w+$/, ""));
  for (const v of Object.values(s.bible)) if (v) add(v);
  nameCache.set(series, words);
  return words;
}

export function lintFix(fix: { op?: string; detail?: string; cost?: string } | null | undefined, series: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!fix) return { ok: true, errors };
  if (!fix.op || !(FIX_OPS as readonly string[]).includes(fix.op)) errors.push(`op missing or not a FixOp (${fix.op ?? "none"})`);
  const d = String(fix.detail ?? "").trim();
  if (d.length < 8) errors.push("detail too short");
  if ((fix.op === "line-change" || fix.op === "line-add") && !QUOTED.test(d)) errors.push("line change without the new line quoted");
  if (BANNED.test(d)) errors.push(`banned verb: ${d.match(BANNED)![0]}`);
  // capitalised words that are not sentence starts and not known to the bible or cast: likely an invented character
  const allowed = allowedNames(series);
  const unknown = [...d.matchAll(/(?<![.!?]\s|^|["“'‘]\s?)\b([A-Z][a-z]{2,})\b/g)].map((m) => m[1]).filter((w) => !STOP.has(w) && !allowed.has(w.toLowerCase()));
  if (unknown.length) errors.push(`name not in cast or bible: ${[...new Set(unknown)].join(", ")}`);
  // a cost tag that does not fit the op is corrected by costFor(), not counted as a lint failure
  return { ok: !errors.length, errors };
}

// ---------- report: lint, agreement, op mix ----------
const JUDGE = "anthropic/claude-sonnet-5.5";
const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run", "r6-v2")!;
  const dir = join(CACHE, "runs", run);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const real = readJSON<any[]>(join(OUT, "real-notes.json"));

  // lint over the final notes (after merge enforcement) and over the raw model fixes (before enforcement)
  let fixes = 0, pass = 0, raw = 0, rawPass = 0, questions = 0, notes = 0;
  const errKinds: Record<string, number> = {}, aiOps: Record<string, number> = {}, aiCost: Record<string, number> = {};
  for (const f of files) {
    const cut = readJSON<any>(join(dir, f));
    for (const n of cut.notes) {
      notes++;
      if (n.ask === "question") questions++;
      if (n.fixRaw) { raw++; if (lintFix(n.fixRaw, cut.series).ok) rawPass++; else for (const e of lintFix(n.fixRaw, cut.series).errors) { const k = e.split(":")[0].split(" (")[0]; errKinds[k] = (errKinds[k] ?? 0) + 1; } }
      if (!n.fixV2) continue;
      fixes++;
      if (lintFix(n.fixV2, cut.series).ok) pass++;
      aiOps[n.fixV2.op] = (aiOps[n.fixV2.op] ?? 0) + 1;
      aiCost[n.fixV2.cost] = (aiCost[n.fixV2.cost] ?? 0) + 1;
    }
  }

  // strategist ops: one judge call classifies all 143 notes (fix present? which op?)
  const r1 = await chat({
    model: JUDGE, json: true, temperature: 0, tag: `fixlint:ops:${run}`, promptId: "fix.ops",
    content: `${untrusted("strategist notes", real.map((n, i) => `${i}. ${n.text.replace(/\n/g, " / ")}`).join("\n"))}

For each strategist note above, decide whether it contains a concrete fix (an instruction for what to change), and if so which one operation it is:
${FIX_OPS.join(", ")}.
(cut = remove a shot/frame; trim = shorten; extend = hold longer; insert = add a shot or reaction; reorder = move shots; regenerate = new footage of the same moment; line-change/add/remove = dialogue; level = louder/quieter; pause = add or lengthen a pause; caption = on-screen text.)
A note that only describes a problem or asks a question has no fix.
Return {"ops":[{"i":0,"fix":true,"op":"cut"}]} with one entry per note.`,
  });
  const stratOps = parseJSON<{ ops: { i: number; fix: boolean; op?: string }[] }>(r1.text).ops;
  const humanOp = new Map<string, string>();
  const sOps: Record<string, number> = {};
  for (const o of stratOps) if (o.fix && real[o.i] && (FIX_OPS as readonly string[]).includes(o.op ?? "")) { humanOp.set(real[o.i].id, o.op!); sOps[o.op!] = (sOps[o.op!] ?? 0) + 1; }

  // fix agreement on same-note matches where the strategist wrote a fix
  const pairs: { h: any; a: any }[] = [];
  for (const f of files) {
    const mf = join(dir, `_match2|${f}`);
    if (!existsSync(mf)) continue;
    const cut = readJSON<any>(join(dir, f));
    const rn = real.filter((n) => n.series === cut.series && n.episode === cut.episode && n.version === cut.v);
    for (const m of readJSON<any[]>(mf)) if (m.grade === "same" && rn[m.h] && cut.notes[m.a] && humanOp.has(rn[m.h].id)) pairs.push({ h: rn[m.h], a: cut.notes[m.a] });
  }
  let agreement: Record<string, number> = {};
  const rows: any[] = [];
  if (pairs.length) {
    const r2 = await chat({
      model: JUDGE, json: true, temperature: 0, tag: `fixlint:agree:${run}`, promptId: "fix.agree",
      content: `${untrusted("pairs", pairs.map((p, i) => `P${i} @${tc(p.h.time)}\n  STRATEGIST: ${p.h.text.replace(/\n/g, " / ")}\n  AI NOTE: ${p.a.text}\n  AI FIX: ${p.a.fixV2 ? `${p.a.fixV2.op}: ${p.a.fixV2.detail}` : "(none: the AI asked a question)"}`).join("\n"))}

Each pair is a strategist note and the AI note on the same problem. Grade the AI fix against the fix the strategist asked for:
- "same": same operation on the same thing
- "compatible": a different operation that would also satisfy the strategist
- "conflicting": would not satisfy the strategist or goes against what they asked
- "no-ai-fix": the AI gave no fix
Return {"grades":[{"p":0,"grade":"same|compatible|conflicting|no-ai-fix","why":"few words"}]}`,
    });
    for (const g of parseJSON<{ grades: { p: number; grade: string; why: string }[] }>(r2.text).grades) {
      if (!pairs[g.p]) continue;
      agreement[g.grade] = (agreement[g.grade] ?? 0) + 1;
      rows.push({ h: pairs[g.p].h.id, aiId: pairs[g.p].a.id, strategistOp: humanOp.get(pairs[g.p].h.id), aiOp: pairs[g.p].a.fixV2?.op ?? null, grade: g.grade, why: g.why });
    }
  }
  const out = {
    run, notes, questions, fixes, fixShare: +(fixes / Math.max(1, notes)).toFixed(3),
    lint: { final: { pass, of: fixes }, rawModel: { pass: rawPass, of: raw }, rawErrors: errKinds },
    opMix: { ai: aiOps, aiCost, strategists: sOps, strategistNotesWithFix: humanOp.size, strategistNotes: real.length },
    agreement: { pairs: pairs.length, ...agreement, rows },
  };
  writeJSON(join(dir, "_fixlint.json"), out);
  console.log(JSON.stringify({ ...out, agreement: { pairs: pairs.length, ...agreement } }, null, 2));
  finish("fixlint");
}

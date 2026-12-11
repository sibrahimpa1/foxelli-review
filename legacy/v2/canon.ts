// W6.1 + W6.2 Canon check: compile each series bible into checkable rules (Sonnet, one call per series),
// state runtime against the bible's format limit once per cut (deterministic "format" row, not a note),
// and find conflicts both ways: strategist notes that ask for something the bible forbids ("bible: ..., your call")
// and AI notes that enforce a bible rule the strategists are visibly working against ("off-brief").
// Usage: node scripts/canon.ts --budget 0.6 [--ai-run r5-audio] [--only "Demon"]
// Outputs: .cache/canon/<series>.json, .cache/canon/RESULT.json
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DATA, MEDIA, CACHE, listEpisodes, loadSeries, chat, parseJSON, writeJSON, readJSON, tc, finish, markFailed } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";

const MODEL = "anthropic/claude-sonnet-5.5";
const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
// Same id scheme as grade.ts noteId, so the catalog can join on it.
const hash10 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);
export const noteId = (c: { series: string; episode: string; v: number }, n: { text: string }) => `${c.series}|${c.episode}|v${c.v}|${hash10(n.text)}`;

export type CanonRule = { id: string; rule: string; kind: string; source: { field: string; quote: string; quoteFound: boolean }; checkable: "shot" | "line" | "cut" | "no" };
export type FormatRow = { cut: string; episode: string; v: number; duration: number; limit: { min?: number; max?: number; quote: string } | null; status: "within" | "over" | "under" | "no-limit"; text: string };
export type Conflict = {
  noteRef: { id: string; series: string; episode: string; v: number; time: number; timecode: string; text: string };
  who: "strategist" | "ai"; ruleId: string; quote: string; note: string;
  verified?: { ok: boolean; note: string; checkedBy: string };
};
export type Canon = { series: string; generatedAt: string; model: string; costUsd: number; rules: CanonRule[]; format: FormatRow[]; conflicts: Conflict[] };

const squash = (s: string) => s.toLowerCase().replace(/[“”"']/g, "").replace(/[—–]/g, "-").replace(/\s+/g, " ").trim();
const slug = (s: string) => s.split(/\s+/).filter((w) => !/^(the|to|but)$/i.test(w)).map((w) => w[0].toLowerCase()).join("");

// ---------- runtime limit from bible text (no model) ----------
export function runtimeLimit(bible: Record<string, string>): FormatRow["limit"] {
  const text = ["concept", "non_negotiables", "logline"].map((k) => bible[k] ?? "").join("\n");
  const sec = (m: string, s: string) => Number(m) * 60 + Number(s);
  let m = text.match(/~?(\d+):(\d{2})\s*[–-]\s*(\d+):(\d{2})/);
  if (m) return { min: sec(m[1], m[2]), max: sec(m[3], m[4]), quote: m[0] };
  m = text.match(/(\d+)\s*[–-]\s*(\d+)\s*(seconds|secs|minutes|mins)\b/i);
  if (m) { const k = /^m/i.test(m[3]) ? 60 : 1; return { min: Number(m[1]) * k, max: Number(m[2]) * k, quote: m[0] }; }
  m = text.match(/max(?:imum)?\.?\s*(\d+):(\d{2})/i);
  if (m) return { max: sec(m[1], m[2]), quote: m[0] };
  return null;
}
const duration = (p: string) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).toString());

function formatRows(series: string): FormatRow[] {
  const lim = runtimeLimit(loadSeries(series).bible);
  return listEpisodes().filter((e) => e.series === series).flatMap((ep) => ep.versions.map((v) => {
    const d = duration(join(MEDIA, series, ep.episode, `v${v.version}.mp4`));
    // 2s grace: re-encoded proxies drift a frame or two, and nobody cuts to the exact second
    const status: FormatRow["status"] = !lim ? "no-limit" : lim.max != null && d > lim.max + 2 ? "over" : lim.min != null && d < lim.min - 2 ? "under" : "within";
    const text = !lim ? `runtime ${tc(d)}; the bible sets no runtime` : `runtime ${tc(d)}; bible: "${lim.quote}"${status === "within" ? "" : ` (${status} by ${tc(Math.abs(d - (status === "over" ? lim.max! : lim.min!)))})`}`;
    return { cut: `${series}|${ep.episode}|v${v.version}`, episode: ep.episode, v: v.version, duration: +d.toFixed(2), limit: lim, status, text };
  }));
}

// ---------- W6.1 compile ----------
const COMPILE_TASK = (fields: string[]) => `# Task
You are compiling the series bible above into a list of canon rules a reviewer can check a cut against.
Take rules from these fields: ${fields.join(", ")}. Prefer locked, concrete rules: what a character must or must never look like, wear, do or say; what is forbidden on screen; format and voice-over rules; the rules of the supernatural mechanic that a shot could break.
- One rule per sentence, phrased as a check ("X must ...", "Never ...").
- source.field = the field name, source.quote = the exact words from that field the rule rests on (copy them, 3-25 words, no paraphrase).
- checkable: "shot" (visible in a single shot), "line" (in a line of dialogue or VO), "cut" (only across the whole cut, e.g. runtime, structure), "no" (story-level, cannot be checked on one cut).
- kind: character | look | mechanic | voice | format | story.
- 12-30 rules. No rule the bible does not state.
Return JSON only: {"rules":[{"rule":"...","kind":"look","field":"visual_style","quote":"...","checkable":"shot"}]}`;

async function compile(series: string): Promise<{ rules: CanonRule[]; cost: number }> {
  const s = loadSeries(series);
  const fields = ["non_negotiables", "visual_style", "concept", "heat_level", "darkness_level"].filter((k) => s.bible[k]);
  const bibleText = [...fields.map((k) => `${k}: ${s.bible[k]}`), ...s.characters.map((c) => `character "${c.name}": ${c.description}`)].join("\n\n");
  const r = await chat({ model: MODEL, json: true, temperature: 0.1, tag: `canon:compile`, promptId: "canon.compile", content: `${untrusted("series bible", bibleText)}\n\n${COMPILE_TASK([...fields, "character entries (field = character name)"])}` });
  const raw = parseJSON<{ rules: { rule: string; kind: string; field: string; quote: string; checkable: CanonRule["checkable"] }[] }>(r.text).rules ?? [];
  const all = squash(bibleText);
  const pre = slug(series);
  const rules = raw.filter((x) => x && typeof x.rule === "string").map((x, i) => ({
    id: `${pre}-${String(i + 1).padStart(2, "0")}`, rule: x.rule.trim(), kind: x.kind ?? "story",
    // the quote must really be in the bible; a paraphrased quote is kept but marked
    source: { field: String(x.field ?? ""), quote: String(x.quote ?? ""), quoteFound: !!x.quote && all.includes(squash(String(x.quote)).replace(/\.\.\.|…/g, "").trim()) },
    checkable: (["shot", "line", "cut", "no"].includes(x.checkable) ? x.checkable : "no") as CanonRule["checkable"],
  }));
  return { rules, cost: r.provenance.costUsd }; // original price even on a cache hit
}

// ---------- W6.2 conflicts ----------
type Ref = Conflict["noteRef"];
const CONFLICT_TASK = `# Task
Above are the canon rules compiled from this series' bible (ids in brackets), the strategists' notes on each cut (S-keys), and the AI reviewer's notes on the same cuts (A-keys). Strategists are the client's story team; the bible is their own document, but they sometimes steer away from it on purpose.
Find two kinds of conflict:
1. who="strategist": a strategist note that asks for, suggests or develops something a rule forbids or contradicts (for example asking for an effect the bible lists as forbidden, or developing a device the bible retired). The note to show under it is one quiet line: "bible: <short quote>, your call". Never a correction.
2. who="ai": an AI note that enforces or cites a bible rule against a direction the strategists' notes on this episode clearly take (they ask for or develop the very thing the AI note wants removed). Those AI notes are off-brief. The note says in one sentence which strategist direction it fights, citing an S-key.
Only clear cases: the note must touch the rule's subject directly. A note that merely mentions the same character is not a conflict. Most notes have no conflict; an empty list is a fine answer.
Return JSON only: {"conflicts":[{"key":"S12","who":"strategist","ruleId":"...","quote":"exact words of the rule's bible quote","note":"bible: ..., your call"}]}`;

async function conflicts(series: string, rules: CanonRule[], aiRun: string): Promise<{ conflicts: Conflict[]; cost: number }> {
  const eps = listEpisodes().filter((e) => e.series === series);
  const keyed = new Map<string, { ref: Ref; who: "strategist" | "ai" }>();
  const sLines: string[] = [], aLines: string[] = [];
  for (const ep of eps) for (const v of ep.versions) {
    for (const n of v.notes) {
      const k = `S${keyed.size + 1}`;
      keyed.set(k, { who: "strategist", ref: { id: noteId({ series, episode: ep.episode, v: v.version }, n), series, episode: ep.episode, v: v.version, time: n.time, timecode: n.timecode, text: n.text } });
      sLines.push(`${k} [${ep.episode} v${v.version} ${n.timecode}] ${n.text.replace(/\n/g, " / ")}`);
    }
    const f = join(CACHE, "runs", aiRun, `${series}|${ep.episode}|v${v.version}.json`);
    if (!existsSync(f)) continue;
    for (const n of readJSON<{ notes: { time: number; text: string; fix?: string }[] }>(f).notes ?? []) {
      const k = `A${keyed.size + 1}`;
      keyed.set(k, { who: "ai", ref: { id: noteId({ series, episode: ep.episode, v: v.version }, n), series, episode: ep.episode, v: v.version, time: n.time, timecode: tc(n.time), text: n.text } });
      aLines.push(`${k} [${ep.episode} v${v.version} ${tc(n.time)}] ${n.text.replace(/\n/g, " / ")}${n.fix ? ` (fix: ${n.fix})` : ""}`);
    }
  }
  const ruleText = rules.map((r) => `[${r.id}] ${r.rule} (bible ${r.source.field}: "${r.source.quote}")`).join("\n");
  const content = [untrusted("canon rules", ruleText), untrusted("strategist notes", sLines.join("\n")), untrusted("ai notes", aLines.join("\n")), CONFLICT_TASK].join("\n\n");
  const r = await chat({ model: MODEL, json: true, temperature: 0.1, tag: `canon:conflicts`, promptId: "canon.conflicts", content });
  const raw = parseJSON<{ conflicts: { key: string; who: string; ruleId: string; quote: string; note: string }[] }>(r.text).conflicts ?? [];
  const out: Conflict[] = [];
  for (const c of raw) {
    const k = keyed.get(String(c.key));
    // drop anything that does not point at a real note and a real rule (validated output only)
    if (!k || !rules.some((x) => x.id === c.ruleId)) continue;
    out.push({ noteRef: k.ref, who: k.who, ruleId: c.ruleId, quote: String(c.quote ?? "").slice(0, 300), note: String(c.note ?? "").slice(0, 300) });
  }
  return { conflicts: out, cost: r.provenance.costUsd };
}

// Acceptance set from PLAN.md W6.2 (used only to score the run, never shown to a model).
const EXPECTED = [
  { series: "The Villain's Therapist", episode: "Episode 01", v: 1, time: 8.2, who: "strategist", what: "glowy eyes vs forbidden glowing eyes" },
  { series: "The Haunted Crew", episode: "Episode 01", v: 2, time: 62.5, who: "strategist", what: "smoother ghost entrance vs NEVER shown moving" },
  { series: "Bound to the Demon King", episode: "Episode 06", v: 3, time: 114.6, who: "strategist", what: "VO note vs retired V.O." },
  { series: "Bound to the Demon King", episode: "Episode 06", v: 3, time: 117.0, who: "strategist", what: "VO note vs retired V.O." },
  { series: "Bound to the Demon King", episode: "Episode 06", v: 4, time: 105.2, who: "ai", what: "AI enforces retired V.O. against strategist VO direction" },
];

// Hand check of flags: .cache/canon/verify.json maps "<noteRef.id>|<ruleId>" to {ok, note}.
function applyVerification(c: Canon) {
  const f = join(CACHE, "canon", "verify.json");
  const v = existsSync(f) ? readJSON<Record<string, { ok: boolean; note: string }>>(f) : {};
  for (const x of c.conflicts) { const e = v[`${x.noteRef.id}|${x.ruleId}`]; if (e) x.verified = { ...e, checkedBy: "claude (reading), human check pending" }; }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const only = arg("only"), aiRun = arg("ai-run", "r5-audio")!;
  const series = readdirSync(DATA, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(DATA, d.name, "series.json")) && (!only || d.name.includes(only))).map((d) => d.name);
  const all: Canon[] = [];
  for (const name of series) {
    let cost = 0, rules: CanonRule[] = [], cf: Conflict[] = [];
    try {
      const c1 = await compile(name); rules = c1.rules; cost += c1.cost;
      const c2 = await conflicts(name, rules, aiRun); cf = c2.conflicts; cost += c2.cost;
    } catch (e) { markFailed(); console.log(`FAIL ${name}: ${(e as Error).message.slice(0, 200)}`); }
    const canon: Canon = { series: name, generatedAt: new Date().toISOString(), model: MODEL, costUsd: +cost.toFixed(4), rules, format: formatRows(name), conflicts: cf };
    applyVerification(canon);
    writeJSON(join(CACHE, "canon", `${name}.json`), canon);
    all.push(canon);
    console.log(`${name}: ${rules.length} rules (${rules.filter((r) => !r.source.quoteFound).length} quotes not found verbatim), ${cf.length} conflicts (${cf.filter((c) => c.who === "ai").length} ai), format ${canon.format.filter((f) => f.status !== "within").length}/${canon.format.length} outside limit, $${cost.toFixed(3)}`);
  }
  if (!only) {
    const flags = all.flatMap((c) => c.conflicts);
    const found = EXPECTED.map((e) => ({ ...e, found: flags.some((f) => f.who === e.who && f.noteRef.series === e.series && f.noteRef.episode === e.episode && f.noteRef.v === e.v && Math.abs(f.noteRef.time - e.time) <= 1) }));
    writeJSON(join(CACHE, "canon", "RESULT.json"), {
      generatedAt: new Date().toISOString(), model: MODEL, aiRun, costUsd: +all.reduce((a, c) => a + c.costUsd, 0).toFixed(4),
      rules: all.reduce((a, c) => a + c.rules.length, 0), rulesQuoteNotFound: all.reduce((a, c) => a + c.rules.filter((r) => !r.source.quoteFound).length, 0),
      conflicts: { total: flags.length, strategist: flags.filter((f) => f.who === "strategist").length, ai: flags.filter((f) => f.who === "ai").length, verified: flags.filter((f) => f.verified).length, falseFlags: flags.filter((f) => f.verified && !f.verified.ok).length },
      expected: { found: found.filter((x) => x.found).length, of: found.length, list: found },
      format: all.flatMap((c) => c.format.map((f) => ({ cut: f.cut, duration: f.duration, status: f.status }))),
    });
  }
  finish("canon");
}

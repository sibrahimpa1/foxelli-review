// W2: grade the AI-only notes (AI notes the strict judge matched to no strategist note).
// Stages, each cached per cut under .cache/grade/ and through chat()'s call cache:
//   prepass  Sonnet, one call per cut, text only: proposes off-brief / duplicate / caught-elsewhere (+ compound)
//   grade    Hydrogen on short clips (time-4 .. max(end,time)+4, 360x640, with audio); notes whose windows
//            overlap share one clip and one call. Verdict per note with quoted evidence.
//   locate   Hydrogen on the full cut, only for notes the clip grader could not find: mislocated vs not-in-cut
//   second   Neon, same prompt and same clips, on a stratified subset of clusters (second rater)
//   metrics  RESULT.json, per-note verdicts, human sample, evals/labels/aionly.model.json
// Model raters only; the human check (W2.3) is pending. Graded notes never feed recall; judge files are read-only here.
// Usage: node scripts/grade.ts --budget 6 [--stage all|prepass|grade|locate|second|metrics] [--limit 10] [--second-n 100]
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chat, parseJSON, readJSON, writeJSON, fileDataUrl, loadSeries, listEpisodes, shots, tc, pool, finish, markFailed, runSpent,
  CACHE, MEDIA, OUT, ROOT, type Part,
} from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const RUN = arg("from", "r5-audio")!;
const STAGE = arg("stage", "all")!;
const LIMIT = Number(arg("limit", "0")); // grade only the first N AI-only notes (cost probe)
const SECOND_N = Number(arg("second-n", "100"));
// Video graders think in long hidden chains by default (10k+ output tokens per call); low effort cuts cost ~4x.
const REASONING = arg("reasoning", "low") as "low" | "medium" | "high";
const SONNET = "anthropic/claude-sonnet-5.5", HYDROGEN = "google/gemini-4-hydrogen", NEON = "google/gemini-4-neon";
const G = join(CACHE, "grade");
const RUNDIR = join(CACHE, "runs", RUN);
const WIN = 4, CTX = 6, MAX_CLUSTER_SPAN = 24, MAX_CLUSTER_NOTES = 6;

export const VERDICTS = ["not-in-cut", "mislocated", "wrong-fact", "off-brief", "duplicate", "caught-elsewhere", "real-missed", "true-minor"] as const;
const COLLAPSE: Record<string, "useful" | "noise" | "minor"> = {
  "not-in-cut": "noise", "not-in-clip": "noise", mislocated: "noise", "wrong-fact": "noise", "off-brief": "noise", duplicate: "noise",
  "caught-elsewhere": "useful", "real-missed": "useful", "true-minor": "minor",
};

// ---------- population ----------
type AINote = { time: number; end?: number; cats: string[]; sev: string; text: string; fix?: string; passes?: number; src?: string };
type Cut = { series: string; episode: string; v: number; key: string; notes: AINote[]; same: Set<number>; aiOnly: number[]; strat: any[]; prevStrat: any[] };
const hash10 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);
export const noteId = (c: { series: string; episode: string; v: number }, n: { text: string }) => `${c.series}|${c.episode}|v${c.v}|${hash10(n.text)}`;

function loadCuts(): Cut[] {
  const real = readJSON<any[]>(join(OUT, "real-notes.json"));
  return readdirSync(RUNDIR).filter((f) => f.startsWith("_match|")).sort().map((f) => {
    const key = f.slice("_match|".length, -5);
    const r = readJSON<any>(join(RUNDIR, `${key}.json`));
    const same = new Set<number>(readJSON<any[]>(join(RUNDIR, f)).filter((m) => m.grade === "same").map((m) => m.a));
    const strat = real.filter((n) => n.series === r.series && n.episode === r.episode && n.version === r.v);
    const prevStrat = real.filter((n) => n.series === r.series && n.episode === r.episode && n.version < r.v);
    const notes: AINote[] = r.notes;
    return { series: r.series, episode: r.episode, v: r.v, key, notes, same, aiOnly: notes.map((_, i) => i).filter((i) => !same.has(i)), strat, prevStrat };
  });
}
const duration = (c: Cut) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(MEDIA, c.series, c.episode, `v${c.v}.mp4`)]).toString());
const nEnd = (n: AINote) => Math.max(n.end ?? n.time, n.time);
const kind = (n: AINote) => n.cats?.[0] ?? "none";
const source = (n: AINote) => (n.src === "audio" ? "audio" : "picture");
const passBucket = (n: AINote) => (n.src === "audio" ? "audio" : String(n.passes ?? "?"));
const noteLine = (n: AINote, i: number, label = "") =>
  `[${i}]${label} ${tc(n.time)}${n.end && n.end > n.time ? `-${tc(n.end)}` : ""} (${n.time.toFixed(1)}s) sev=${n.sev} kinds=${(n.cats ?? []).join(",")}${n.src === "audio" ? " source=audio-only-pass" : ""}: ${n.text}${n.fix ? ` | fix: ${n.fix}` : ""}`;
const stratLine = (n: any, i: number) => `[S${i}] ${n.timecode} (${n.time.toFixed(1)}s): ${n.text.replace(/\n/g, " / ")}${n.replies?.length ? ` (replies: ${n.replies.join(" / ")})` : ""}`;

function characters(series: string) {
  return loadSeries(series).characters.map((c) => `- ${c.name}: ${c.description.split("\n")[0].slice(0, 260)}`).join("\n");
}
function bibleText(series: string) {
  const s = loadSeries(series);
  return Object.entries(s.bible).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
}

// ---------- shared rule text (exact, so both raters and the pre-pass read the same definitions) ----------
const OFF_BRIEF_DEF = `off-brief = the note asks for something this studio's strategists do not note:
  (a) runtime, episode length or format (e.g. "twice the 60-90s format");
  (b) music or score choice; (c) colour grade, LUT or overall look of the grade;
  (d) a story rewrite: restructure or rebuild the episode, change the plot or arc, add scenes or subplots (asking to fix or clarify a beat that is already there is NOT a rewrite);
  (e) enforcing the bible or "the established show" against the strategists' visible direction: the note asks to remove, undo or redirect something the strategists' own notes on this or earlier cuts of the episode are working on or asked for.
  Clarity, shot pacing, coverage, framing, performance, VO/voice delivery, line fixes, continuity, AI-look artifacts, on-screen text and character look/behaviour are all ON brief.
  Judge the PROBLEM the note raises, not the size of its suggested fix: "why is she in a hospital? nothing sets it up" is an on-brief clarity note even if its fix says "cut the scene".`;
const RULES = `Apply these rules IN ORDER; the first one that applies is the verdict:
1. not-in-clip: the specific thing the note describes (object, action, line, sound, text, face) cannot be seen or heard anywhere in this clip. If the note quotes a line, the line (or a close variant) must be audible. (The clip already covers 4s either side of the note, so anything outside it is mislocated or invented; a later step decides which.)
2. wrong-fact: the thing exists but the note gets a fact wrong: the wrong character or speaker (check names against the character list), a misquoted line that changes the meaning, or a claim that contradicts the series bible or what is plainly on screen.
3. ${OFF_BRIEF_DEF}
4. duplicate: the same concrete problem as another AI note on this cut (listed as context). The more specific note keeps its own verdict; the less specific one (or, if equal, the later one) is the duplicate.
5. caught-elsewhere: a strategist note on this cut raises the same concrete problem (the same thing to fix), but at a timecode more than 4s from this note.
6. real-missed: true, visible or audible in the clip, an editor can act on it, AND it fails one of the house tests: the viewer cannot tell who/where/what; a shot does no job (dead frame); wrong or missing shot (close-up, reaction, insert, too many wides/backs); a continuity break; acting or voice that does not match the line (flat, robotic, wrong emotion, inaudible, stepped on); a line that is missing, garbled or confusing; an obvious AI-generated look or broken physics; illegible or wrong on-screen text; a story beat that does not land or is illogical; a character who looks or acts unlike themselves.
7. true-minor: true, but polish or taste a strategist would likely skip (tiny framing preferences, a few frames of timing, a nit with no viewer impact).
Flags (add any that apply, not verdicts): "compound" if the note bundles 3 or more distinct problems (grade its FIRST claim).`;

// ---------- stage 1: text pre-pass ----------
type Hint = { i: number; hint: "off-brief" | "duplicate" | "caught-elsewhere" | "none"; of?: number | null; strategist?: number | null; compound?: boolean; why?: string };
async function prepass(c: Cut): Promise<Record<number, Hint>> {
  const f = join(G, "prepass", `${c.key}.json`);
  if (existsSync(f)) return readJSON(f);
  const all = c.notes.map((n, i) => noteLine(n, i, c.same.has(i) ? " (matched to a strategist note)" : "")).join("\n");
  const content = `You audit notes that an AI reviewer left on a cut of a vertical microdrama ("${c.series}", ${c.episode}, cut v${c.v}). Some AI notes were already matched to a strategist note; the rest ("AI-only") need a verdict. Your job is the part that needs no video: for each AI-only note, propose at most one of three verdicts.

${untrusted("series bible", bibleText(c.series))}

${untrusted("characters", characters(c.series))}

${untrusted("strategist notes on this cut", c.strat.map(stratLine).join("\n") || "(none)")}

${untrusted("strategist notes on earlier cuts of this episode (their visible direction)", c.prevStrat.map((n) => `v${n.version} ${n.timecode}: ${n.text.replace(/\n/g, " / ")}`).join("\n") || "(none)")}

${untrusted("all AI notes on this cut", all)}

# Definitions
- ${OFF_BRIEF_DEF}
- duplicate: the same concrete problem at the same moment(s) as another AI note on this cut (matched or AI-only). Same shot but a different problem is NOT a duplicate. The more specific note keeps its verdict; the less specific one (if equal, the later one) is the duplicate. Give "of" = the index of the note it duplicates.
- caught-elsewhere: a strategist note on THIS cut asks to fix the same concrete problem. Give "strategist" = its S index. Only the problem must match; the timecode may be anywhere in the cut.
- compound: true if the note bundles 3 or more distinct problems.
If two apply, prefer off-brief, then duplicate, then caught-elsewhere. When unsure, use "none": a later step watches the clip.

AI-only indices: ${c.aiOnly.join(", ")}
Return JSON only: {"notes":[{"i":index,"hint":"off-brief"|"duplicate"|"caught-elsewhere"|"none","of":index|null,"strategist":index|null,"compound":true|false,"why":"one short sentence"}]} with one entry per AI-only index.`;
  const r = await chat({ model: SONNET, content, json: true, temperature: 0, tag: `grade:prepass:${c.key}`, promptId: "grade.prepass" });
  const out: Record<number, Hint> = {};
  for (const h of parseJSON<{ notes: Hint[] }>(r.text).notes ?? []) if (c.aiOnly.includes(h.i)) out[h.i] = h;
  writeJSON(f, out);
  return out;
}

// ---------- clips and clusters ----------
type Cluster = { cut: Cut; idx: number[]; start: number; end: number; id: string };
function clusters(c: Cut, dur: number, only?: Set<number>): Cluster[] {
  const out: Cluster[] = [];
  const ids = c.aiOnly.filter((i) => !only || only.has(i)).sort((a, b) => c.notes[a].time - c.notes[b].time);
  for (const i of ids) {
    const n = c.notes[i];
    const s = Math.max(0, n.time - WIN), e = Math.min(dur, nEnd(n) + WIN);
    const last = out[out.length - 1];
    // Merge into the previous clip when the union stays short: one call grades several notes.
    if (last && s <= last.end && Math.max(e, last.end) - last.start <= MAX_CLUSTER_SPAN && last.idx.length < MAX_CLUSTER_NOTES) {
      last.idx.push(i); last.end = Math.max(last.end, e);
    } else out.push({ cut: c, idx: [i], start: s, end: e, id: "" });
  }
  for (const k of out) k.id = `${k.start.toFixed(1)}-${k.end.toFixed(1)}`;
  return out;
}
function clipFile(c: Cut, start: number, end: number) {
  const dir = join(G, "clips");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${c.key}|${start.toFixed(1)}-${end.toFixed(1)}.mp4`);
  if (!existsSync(f))
    execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-i", join(MEDIA, c.series, c.episode, `v${c.v}.mp4`), "-t", String(end - start),
      "-vf", "scale=360:640", "-c:v", "libx264", "-crf", "30", "-c:a", "aac", "-b:a", "48k", f]);
  return f;
}

// ---------- stage 2/4: clip grader (Hydrogen, and Neon as second rater with the identical prompt) ----------
type Grade = { i: number; verdict: string; evidence: { seen: string; at: number | null }; confidence: number; flags: string[]; model: string; cluster: string };
function gradeContent(k: Cluster, hints: Record<number, Hint>): Part[] {
  const c = k.cut;
  const edges = shots(c.series, c.episode, c.v).filter((t) => t > k.start && t < k.end);
  const ctx = c.notes.map((n, i) => ({ n, i })).filter(({ n, i }) => !k.idx.includes(i) && n.time <= k.end + CTX - WIN && nEnd(n) >= k.start - CTX + WIN);
  const targets = k.idx.map((i) => {
    const n = c.notes[i];
    const h = hints[i];
    const hint = h && h.hint !== "none" ? `\n    text pre-check proposed: ${h.hint}${h.of != null ? ` (of AI note [${h.of}])` : ""}${h.strategist != null ? ` (strategist S${h.strategist})` : ""}: ${h.why ?? ""}` : "";
    return `${noteLine(n, i)}\n    = ${(n.time - k.start).toFixed(1)}s into the clip${hint}`;
  }).join("\n");
  const text = `You check notes an AI reviewer left on cut v${c.v} of the vertical microdrama "${c.series}", ${c.episode}. The video above is a clip of the cut from ${tc(k.start)} to ${tc(k.end)} (cut time ${k.start.toFixed(1)}s-${k.end.toFixed(1)}s), with its audio. Shot changes inside the clip at cut time: ${edges.map((t) => t.toFixed(1)).join(", ") || "none"}.
Watch and listen to the clip, then grade each note to check. Be a skeptical senior strategist: the AI reviewer often invents details, names the wrong character, or asks for things this studio does not note.

${untrusted("characters (from the series bible)", characters(c.series))}

${untrusted("strategist notes on this whole cut", c.strat.map(stratLine).join("\n") || "(none)")}

${untrusted("other AI notes within 6s of this clip (context for duplicate)", ctx.map(({ n, i }) => noteLine(n, i, c.same.has(i) ? " (matched to a strategist note)" : "")).join("\n") || "(none)")}

${untrusted("notes to check", targets)}

# Rules
${RULES}
A text-only pre-check may have proposed off-brief, duplicate or caught-elsewhere. Confirm it only if it holds; rules 1 and 2 come first and need the clip.

# Evidence
For every note, "seen" must say concretely what you saw or heard in the clip that decides the verdict (quote the line you heard, name the object or face). For not-in-clip, say what the clip shows instead. "at" = the cut time in seconds where you saw it (null for not-in-clip). Never leave "seen" empty.

Return JSON only: {"grades":[{"i":note index,"verdict":"not-in-clip"|"wrong-fact"|"off-brief"|"duplicate"|"caught-elsewhere"|"real-missed"|"true-minor","evidence":{"seen":"...","at":12.3},"confidence":0.0-1.0,"flags":[]}]} with one entry per note to check.`;
  return [{ type: "video_url", video_url: { url: fileDataUrl(clipFile(c, k.start, k.end), "video/mp4") } }, { type: "text", text }];
}
async function gradeCluster(k: Cluster, hints: Record<number, Hint>, model: string): Promise<Grade[]> {
  const r = await chat({ model, content: gradeContent(k, hints), json: true, temperature: 0, reasoning: REASONING, tag: `grade:clip:${k.cut.key}:${k.id}`, promptId: "grade.aionly" });
  const got = parseJSON<{ grades: any[] }>(r.text).grades ?? [];
  return k.idx.map((i) => {
    const g = got.find((x) => x.i === i) ?? {};
    const seen = String(g.evidence?.seen ?? "").trim();
    const verdict = !seen ? "ungraded" : [...VERDICTS, "not-in-clip"].includes(g.verdict) ? g.verdict : "ungraded";
    return { i, verdict, evidence: { seen, at: Number.isFinite(g.evidence?.at) ? g.evidence.at : null }, confidence: Number(g.confidence ?? 0), flags: Array.isArray(g.flags) ? g.flags : [], model, cluster: k.id };
  });
}

// ---------- stage 3: locate unseen claims in the full cut ----------
async function locate(c: Cut, idx: number[]): Promise<Record<number, { found: boolean; at: number | null; seen: string }>> {
  const f = join(G, "locate", `${c.key}.json`);
  const prev = existsSync(f) ? readJSON<Record<number, any>>(f) : {};
  const todo = idx.filter((i) => !(i in prev));
  if (!todo.length) return prev;
  const text = `The video is the whole cut v${c.v} of the vertical microdrama "${c.series}", ${c.episode}, with audio. A reviewer wrote the notes below, but the specific thing each describes was NOT found within 4s of the note's timecode. Search the whole cut: does the described thing (object, action, line, sound, text, face) occur anywhere? Be strict: a loosely similar moment does not count; a quoted line must be audible in a close variant.

${untrusted("characters (from the series bible)", characters(c.series))}

${untrusted("notes to locate", todo.map((i) => noteLine(c.notes[i], i)).join("\n"))}

Return JSON only: {"found":[{"i":index,"found":true|false,"at":seconds or null,"seen":"what you saw/heard there, or what the cut shows instead"}]} with one entry per note.`;
  const r = await chat({ model: HYDROGEN, content: [{ type: "video_url", video_url: { url: fileDataUrl(join(MEDIA, c.series, c.episode, `v${c.v}.mp4`), "video/mp4") } }, { type: "text", text }], json: true, temperature: 0, reasoning: REASONING, tag: `grade:locate:${c.key}`, promptId: "grade.locate" });
  for (const x of parseJSON<{ found: any[] }>(r.text).found ?? []) if (todo.includes(x.i)) prev[x.i] = { found: !!x.found, at: Number.isFinite(x.at) ? x.at : null, seen: String(x.seen ?? "") };
  writeJSON(f, prev);
  return prev;
}

// ---------- stats ----------
function kappa(pairs: [string, string][], cats: string[]) {
  const n = pairs.length;
  const m: Record<string, Record<string, number>> = Object.fromEntries(cats.map((a) => [a, Object.fromEntries(cats.map((b) => [b, 0]))]));
  for (const [a, b] of pairs) m[a][b]++;
  const po = cats.reduce((s, a) => s + m[a][a], 0) / n;
  const pe = cats.reduce((s, a) => s + (cats.reduce((x, b) => x + m[a][b], 0) / n) * (cats.reduce((x, b) => x + m[b][a], 0) / n), 0);
  return { n, agreement: +po.toFixed(3), kappa: +((po - pe) / (1 - pe)).toFixed(3), confusion: { rows: "hydrogen", cols: "neon", m } };
}
const wilson = (k: number, n: number) => {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [+(c - h).toFixed(3), +(c + h).toFixed(3)];
};
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
// Proportional stratified draw with a per-stratum minimum; deterministic.
function stratified<T>(items: T[], strata: (t: T) => string, n: number, minPer: (s: string) => number, seed = 7): T[] {
  const r = rng(seed), by = new Map<string, T[]>();
  for (const t of items) { const s = strata(t); if (!by.has(s)) by.set(s, []); by.get(s)!.push(t); }
  for (const arr of by.values()) arr.sort(() => r() - 0.5);
  const quota = new Map([...by].map(([s, a]) => [s, Math.min(a.length, Math.max(minPer(s), Math.round((a.length / items.length) * n)))]));
  let total = [...quota.values()].reduce((a, b) => a + b, 0);
  const keys = [...by.keys()].sort((a, b) => by.get(b)!.length - by.get(a)!.length);
  for (let i = 0; total > n && i < 1000; i++) { const s = keys[i % keys.length]; if (quota.get(s)! > minPer(s)) { quota.set(s, quota.get(s)! - 1); total--; } }
  for (let i = 0; total < n && i < 1000; i++) { const s = keys[i % keys.length]; if (quota.get(s)! < by.get(s)!.length) { quota.set(s, quota.get(s)! + 1); total++; } }
  return [...by].flatMap(([s, a]) => a.slice(0, quota.get(s)));
}

// ---------- main ----------
mkdirSync(G, { recursive: true });
const cuts = loadCuts();
const durs = new Map(cuts.map((c) => [c.key, duration(c)]));
const run = (s: string) => STAGE === "all" || STAGE === s;
console.log(`${cuts.length} cuts, ${cuts.reduce((a, c) => a + c.notes.length, 0)} AI notes, ${cuts.reduce((a, c) => a + c.aiOnly.length, 0)} AI-only`);

// Limit applies in cut order so a probe always grades the same notes.
let budgetLeft = LIMIT || Infinity;
const scope = new Map<string, Set<number>>();
for (const c of cuts) { const take = c.aiOnly.slice(0, Math.max(0, Math.min(c.aiOnly.length, budgetLeft))); budgetLeft -= take.length; scope.set(c.key, new Set(take)); }

const hints = new Map<string, Record<number, Hint>>();
if (run("prepass") || run("grade") || run("second")) {
  await pool(cuts.filter((c) => scope.get(c.key)!.size), 4, async (c) => {
    try { hints.set(c.key, await prepass(c)); } catch (e) { markFailed(); console.log(`prepass FAIL ${c.key}: ${(e as Error).message.slice(0, 160)}`); hints.set(c.key, {}); }
  });
  console.log(`prepass done, run spend $${runSpent().toFixed(3)}`);
}

const gradeFile = (model: string, c: Cut) => join(G, model === HYDROGEN ? "hydrogen" : "neon", `${c.key}.json`);
async function gradeCut(c: Cut, model: string, only: Set<number>) {
  const f = gradeFile(model, c);
  const prev: Record<number, Grade> = existsSync(f) ? readJSON(f) : {};
  const ks = clusters(c, durs.get(c.key)!, only).filter((k) => k.idx.some((i) => !(i in prev) || prev[i].verdict === "ungraded"));
  await pool(ks, 4, async (k) => {
    try { for (const g of await gradeCluster(k, hints.get(c.key) ?? {}, model)) prev[g.i] = g; }
    catch (e) { markFailed(); console.log(`grade FAIL ${c.key} ${k.id}: ${(e as Error).message.slice(0, 160)}`); }
  });
  writeJSON(f, prev);
  return { calls: ks.length, prev };
}

if (run("grade")) {
  let calls = 0;
  for (const c of cuts) { const s = scope.get(c.key)!; if (s.size) calls += (await gradeCut(c, HYDROGEN, s)).calls; }
  console.log(`grade: ${calls} clip calls, run spend $${runSpent().toFixed(3)}`);
}

if (run("locate")) {
  for (const c of cuts) {
    const f = gradeFile(HYDROGEN, c);
    if (!existsSync(f)) continue;
    const gr = readJSON<Record<number, Grade>>(f);
    const idx = Object.values(gr).filter((g) => g.verdict === "not-in-clip").map((g) => g.i);
    if (!idx.length) continue;
    try { await locate(c, idx); } catch (e) { markFailed(); console.log(`locate FAIL ${c.key}: ${(e as Error).message.slice(0, 160)}`); }
  }
  console.log(`locate done, run spend $${runSpent().toFixed(3)}`);
}

// Second rater: whole clusters (identical clip and prompt), chosen to cover kind x source strata.
if (run("second") && SECOND_N > 0) {
  const all = cuts.flatMap((c) => clusters(c, durs.get(c.key)!, scope.get(c.key)!));
  const units = all.map((k) => ({ k, stratum: `${kind(k.cut.notes[k.idx[0]])}|${source(k.cut.notes[k.idx[0]])}` }));
  const chosen: Cluster[] = [];
  let count = 0;
  // Round-robin over strata so rare kinds and audio notes get in before big strata fill the quota.
  const r = rng(11), by = new Map<string, Cluster[]>();
  for (const u of units.sort(() => r() - 0.5)) { if (!by.has(u.stratum)) by.set(u.stratum, []); by.get(u.stratum)!.push(u.k); }
  while (count < SECOND_N && [...by.values()].some((a) => a.length)) {
    for (const a of by.values()) { const k = a.shift(); if (k && count < SECOND_N) { chosen.push(k); count += k.idx.length; } }
  }
  writeJSON(join(G, "second-sample.json"), chosen.map((k) => ({ cut: k.cut.key, cluster: k.id, idx: k.idx })));
  for (const c of cuts) {
    const only = new Set(chosen.filter((k) => k.cut === c).flatMap((k) => k.idx));
    if (only.size) await gradeCut(c, NEON, only);
  }
  console.log(`second: ${chosen.length} clusters, ${count} notes, run spend $${runSpent().toFixed(3)}`);
}

if (run("metrics")) {
  type Row = { id: string; cut: string; i: number; kind: string; source: string; passes: string; sev: string; verdict: string; collapse: string | null; flags: string[]; confidence: number; seen: string; at: number | null; hint: string | null; neon?: string };
  const rows: Row[] = [];
  const perCut: Record<string, any> = {};
  for (const c of cuts) {
    const hf = gradeFile(HYDROGEN, c);
    if (!existsSync(hf)) continue;
    const gr = readJSON<Record<number, Grade>>(hf);
    const ne = existsSync(gradeFile(NEON, c)) ? readJSON<Record<number, Grade>>(gradeFile(NEON, c)) : {};
    const pp = existsSync(join(G, "prepass", `${c.key}.json`)) ? readJSON<Record<number, Hint>>(join(G, "prepass", `${c.key}.json`)) : {};
    const loc = existsSync(join(G, "locate", `${c.key}.json`)) ? readJSON<Record<number, any>>(join(G, "locate", `${c.key}.json`)) : {};
    const cutRows: Row[] = [];
    for (const g of Object.values(gr)) {
      const n = c.notes[g.i];
      let verdict = g.verdict, seen = g.evidence.seen, at = g.evidence.at;
      const flags = new Set(g.flags.filter((x) => x === "compound"));
      if (pp[g.i]?.compound) flags.add("compound");
      if (verdict === "not-in-clip") {
        const l = loc[g.i];
        // Found far from the note = a timing error; found near it contradicts the clip grader, so leave it ungraded.
        if (!l) verdict = "not-in-clip";
        else if (!l.found) verdict = "not-in-cut";
        else if (l.at != null && (l.at < n.time - WIN || l.at > nEnd(n) + WIN)) { verdict = "mislocated"; seen = l.seen; at = l.at; }
        else { verdict = "ungraded"; flags.add("locate-conflict"); }
      }
      if (verdict === "caught-elsewhere") {
        const s = c.strat[pp[g.i]?.strategist ?? -1];
        // Inside the judge's own window this is a judge miss, not a later catch; flagged, judge results untouched.
        if (s && s.time >= n.time - WIN && s.time <= nEnd(n) + WIN) flags.add("near-strategist");
      }
      if (n.sev === "must" && verdict === "true-minor") flags.add("severity-inflated");
      // Known grader failure: it calls a name wrong because the bible lacks it, though the cast sheets have it (Adrian, DK).
      // Flagged, not relabelled; the fix belongs in the prompt plus the W5 alias table.
      if (verdict === "wrong-fact" && /(not|isn't) (in|listed in|part of) the (series )?(character )?(bible|list)|not in the character|not listed in the series bible/i.test(seen)) flags.add("bible-gap-name");
      const row: Row = { id: noteId(c, n), cut: c.key, i: g.i, kind: kind(n), source: source(n), passes: passBucket(n), sev: n.sev, verdict, collapse: COLLAPSE[verdict] ?? null, flags: [...flags], confidence: g.confidence, seen, at, hint: pp[g.i]?.hint ?? null };
      if (ne[g.i]) row.neon = ne[g.i].verdict;
      rows.push(row); cutRows.push(row);
    }
    cutRows.sort((a, b) => a.i - b.i);
    writeJSON(join(G, "cuts", `${c.key}.json`), { cut: c.key, run: RUN, rater: HYDROGEN, status: "model raters, human check pending", aiNotes: c.notes.length, strictSame: c.same.size, notes: cutRows });
    perCut[c.key] = { aiNotes: c.notes.length, strictSame: c.same.size, graded: cutRows.length, minutes: +(durs.get(c.key)! / 60).toFixed(2) };
  }
  const count = (rs: Row[], f: (r: Row) => string) => rs.reduce((m, r) => ((m[f(r)] ??= {}), (m[f(r)][r.verdict] = (m[f(r)][r.verdict] ?? 0) + 1), m), {} as Record<string, Record<string, number>>);
  const overall: Record<string, number> = {};
  for (const r of rows) overall[r.verdict] = (overall[r.verdict] ?? 0) + 1;
  const gradedCuts = cuts.filter((c) => perCut[c.key]);
  const allAI = gradedCuts.reduce((a, c) => a + c.notes.length, 0);
  const sameN = gradedCuts.reduce((a, c) => a + c.same.size, 0);
  const minutes = gradedCuts.reduce((a, c) => a + durs.get(c.key)! / 60, 0);
  const v = (k: string) => overall[k] ?? 0;
  const useful = sameN + v("real-missed") + v("caught-elsewhere");
  const noise = v("not-in-cut") + v("not-in-clip") + v("mislocated") + v("wrong-fact") + v("off-brief") + v("duplicate");
  const wrong = v("not-in-cut") + v("not-in-clip") + v("mislocated") + v("wrong-fact");
  // Bootstrap over cuts: the cut is the unit that varies (different strategists, series, density).
  const r = rng(3), B = 2000;
  // Per-cut tallies, summed over a resample with repeats (a Set of keys would drop repeated cuts).
  const tally = new Map(gradedCuts.map((c) => {
    const rs = rows.filter((x) => x.cut === c.key);
    return [c.key, { ai: c.notes.length, u: c.same.size + rs.filter((x) => x.collapse === "useful").length, w: rs.filter((x) => ["not-in-cut", "not-in-clip", "mislocated", "wrong-fact"].includes(x.verdict)).length }];
  }));
  const stat = (cs: typeof gradedCuts) => {
    const t = cs.map((c) => tally.get(c.key)!);
    const ai = t.reduce((a, x) => a + x.ai, 0), u = t.reduce((a, x) => a + x.u, 0), w = t.reduce((a, x) => a + x.w, 0);
    return [u / ai, w / ai, u / cs.length];
  };
  const boots = Array.from({ length: B }, () => stat(gradedCuts.map(() => gradedCuts[Math.floor(r() * gradedCuts.length)])));
  const ci = (j: number) => { const s = boots.map((b) => b[j]).sort((a, b) => a - b); return [+s[Math.floor(0.025 * B)].toFixed(3), +s[Math.floor(0.975 * B)].toFixed(3)]; };
  const pairs = rows.filter((x) => x.neon && x.collapse && COLLAPSE[x.neon!]).map((x) => [x.collapse!, COLLAPSE[x.neon!]] as [string, string]);
  const k3 = pairs.length ? kappa(pairs, ["useful", "noise", "minor"]) : null;
  const mustRows = rows.filter((x) => x.sev === "must" && x.collapse);
  const ledger = (await import("./lib.ts")).ledgerRows().filter((x: any) => String(x.tag ?? "").startsWith("grade:"));
  const costBy: Record<string, number> = {};
  for (const x of ledger) costBy[x.promptId ?? "?"] = +((costBy[x.promptId ?? "?"] ?? 0) + (x.cost ?? 0)).toFixed(4);
  const publishable = !!k3 && k3.kappa >= 0.6;
  const result = {
    status: "model raters, human check pending",
    run: RUN, raters: { primary: HYDROGEN, second: NEON, prepass: SONNET, locate: HYDROGEN },
    population: { cuts: gradedCuts.length, aiNotes: allAI, strictSame: sameN, aiOnly: gradedCuts.reduce((a, c) => a + c.aiOnly.length, 0), graded: rows.length, ungraded: v("ungraded"), minutes: +minutes.toFixed(2) },
    verdicts: overall,
    byKind: count(rows, (x) => x.kind), bySource: count(rows, (x) => x.source), byPasses: count(rows, (x) => x.passes),
    collapseByPasses: Object.fromEntries(["1", "2", "3", "audio"].map((p) => { const rs = rows.filter((x) => x.passes === p && x.collapse); const u = rs.filter((x) => x.collapse === "useful").length; return [p, { n: rs.length, useful: u, usefulShare: rs.length ? +(u / rs.length).toFixed(3) : null, ci95: wilson(u, rs.length) }]; })),
    metrics: {
      usefulPerCut: +(useful / gradedCuts.length).toFixed(2), usefulPerCutCi95: ci(2), usefulPerMinute: +(useful / minutes).toFixed(2),
      precisionUseful: +(useful / allAI).toFixed(3), precisionUsefulCi95: ci(0),
      wrongRate: +(wrong / allAI).toFixed(3), wrongRateCi95: ci(1),
      noisePerCut: +(noise / gradedCuts.length).toFixed(2),
      trueMinorPerCut: +(v("true-minor") / gradedCuts.length).toFixed(2),
      severityInflatedShare: { ofMustGraded: mustRows.length ? +(mustRows.filter((x) => x.flags.includes("severity-inflated")).length / mustRows.length).toFixed(3) : null, ofAllGraded: +(rows.filter((x) => x.flags.includes("severity-inflated")).length / rows.length).toFixed(3) },
      compoundShare: +(rows.filter((x) => x.flags.includes("compound")).length / rows.length).toFixed(3),
      nearStrategist: rows.filter((x) => x.flags.includes("near-strategist")).length,
      wrongFactBibleGapName: rows.filter((x) => x.flags.includes("bible-gap-name")).length,
      definitions: "useful = strict same + real-missed + caught-elsewhere; noise = not-in-cut + mislocated + wrong-fact + off-brief + duplicate; wrong = not-in-cut + mislocated + wrong-fact; denominators = all AI notes on graded cuts. CIs: bootstrap over cuts (2000).",
    },
    prepassAgreement: (() => { const h = rows.filter((x) => x.hint && x.hint !== "none"); return { proposed: h.length, confirmed: h.filter((x) => x.verdict === x.hint).length }; })(),
    secondRater: k3 ? { ...k3, collapse: "useful / noise / minor (ungraded and unresolved excluded)", exactVerdictAgreement: +(rows.filter((x) => x.neon).filter((x) => x.neon === x.verdict || (x.neon === "not-in-clip" && ["not-in-cut", "mislocated", "not-in-clip"].includes(x.verdict))).length / rows.filter((x) => x.neon).length).toFixed(3) } : null,
    publishTotals: publishable,
    publishRule: publishable ? "kappa >= 0.6 between model raters: totals may be shown, still pending the human check" : "kappa < 0.6 (or not measured): model totals are NOT publishable as totals; show sample counts with intervals until the human check",
    perCut,
    cost: { byPrompt: costBy, totalUsd: +Object.values(costBy).reduce((a, b) => a + b, 0).toFixed(3) },
  };
  writeJSON(join(G, "RESULT.json"), result);
  // Per-note verdicts for the UI, keyed by stable id (plus index, since identical text can repeat).
  writeJSON(join(G, "verdicts.json"), rows.map(({ id, i, verdict, collapse, flags, confidence, seen, at, neon }) => ({ id, i, verdict, collapse, flags, confidence, seen, at, neon })));
  mkdirSync(join(ROOT, "evals", "labels"), { recursive: true });
  writeJSON(join(ROOT, "evals", "labels", "aionly.model.json"), { status: "model raters, human check pending", rater: HYDROGEN, second: NEON, labels: rows.map(({ id, i, verdict, flags, neon }) => ({ id, i, verdict, flags, ...(neon ? { neon } : {}) })) });
  // Human sample: kind x passes, proportional, at least 3 per kind; drawn blind (no verdicts in the file).
  const human = stratified(rows.filter((x) => x.verdict !== "ungraded"), (x) => `${x.kind}|${x.passes}`, 80, () => 0);
  const kinds = new Set(rows.map((x) => x.kind));
  for (const k of kinds) { // top up kinds under 3
    const have = human.filter((x) => x.kind === k).length;
    for (const extra of rows.filter((x) => x.kind === k && !human.includes(x)).slice(0, Math.max(0, 3 - have))) human.push(extra);
  }
  while (human.length > 80) { // trim from the biggest kind
    const big = [...kinds].sort((a, b) => human.filter((x) => x.kind === b).length - human.filter((x) => x.kind === a).length)[0];
    human.splice(human.findLastIndex((x) => x.kind === big), 1);
  }
  writeJSON(join(G, "sample-for-human.json"), { n: human.length, strata: "kind x passes (1,2,3,audio), proportional, min 3 per kind", note: "blind: no verdicts here; at n=80 a 50% share has a 95% CI of about +/-11 points", ids: human.map(({ id, i, cut, kind, passes, source }) => ({ id, i, cut, kind, passes, source })) });
  console.log(JSON.stringify({ verdicts: overall, metrics: result.metrics, secondRater: result.secondRater && { n: result.secondRater.n, kappa: result.secondRater.kappa }, cost: result.cost }, null, 1));
}
finish("grade");

// W5.3 Cast consistency on cuts. Per cut: one mid-shot frame per detected shot, tiled into contact sheets
// of 12 with shot numbers burnt in; one Hydrogen call per contact sheet with the cast face crops and the
// attribute cards from cast.ts. Output per shot and character: on-model | drift | off-model | not-sure.
// Then drift within a cut, across cuts (same footage via align.ts) and across episodes, and note-shaped items.
// Usage: node scripts/castcheck.ts --budget 1.2 [--cuts six|all|noted] [--only "Demon"]
// Outputs: .cache/castcheck/<cut>.json, .cache/castcheck/RESULT.json (cut = "<series>|<episode>|v<n>")
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MEDIA, CACHE, ROOT, listEpisodes, shots, tc, chat, parseJSON, writeJSON, readJSON, fileDataUrl, pool, finish, markFailed, runSpent, type Part } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";
import { blank, decode, encodeJpg, paste, label, castCrops, type CastReport } from "./cast.ts";
import { align } from "./align.ts";

const MODEL = "google/gemini-4-hydrogen";
const OUTDIR = join(CACHE, "castcheck");
const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const PER_SHEET = 12, COLS = 4, CW = 300, CH = 533;

type Match = "on-model" | "drift" | "off-model" | "not-sure";
export type ShotCheck = { shot: number; start: number; end: number; character: string; match: Match; attributes: { name: string; ok: boolean; seen: string }[]; note?: string };
export type DriftItem = {
  time: number; cats: ["character"]; sev: "should" | "nit"; text: string; kind: "within-cut" | "drift" | "off-model" | "across-cuts"; end: number;
  evidence: { shot: number; keyframe: string; reference: string | null; prevCut?: string };
};
export type Within = { character: string; shots: number[]; odd: { shot: number; why: string }[]; costUsd: number };
export type CutCheck = { cut: string; series: string; episode: string; v: number; shots: number; sheets: number; costUsd: number; checks: ShotCheck[]; items: DriftItem[]; abstained: number; within?: Within[] };

// ---------- frames and contact sheets ----------
function shotSpans(series: string, episode: string, v: number) {
  const b = shots(series, episode, v);
  const dur = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(MEDIA, series, episode, `v${v}.mp4`)]).toString());
  const edges = [0, ...b, dur];
  return edges.slice(0, -1).map((s, i) => ({ shot: i + 1, start: s, end: edges[i + 1] }));
}
// The public keyframes are 180x320, too small for faces: take a fresh mid-shot frame at 300x533 for the model.
function midFrame(series: string, episode: string, v: number, sp: { shot: number; start: number; end: number }) {
  const f = join(OUTDIR, "frames", `${series}|${episode}|v${v}`, `${String(sp.shot).padStart(3, "0")}.jpg`);
  if (!existsSync(f)) {
    execFileSync("mkdir", ["-p", join(f, "..")]);
    const t = sp.start + Math.min(Math.max((sp.end - sp.start) / 2, 0.05), 3);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", join(MEDIA, series, episode, `v${v}.mp4`), "-frames:v", "1", "-vf", `scale=${CW}:${CH}`, "-q:v", "3", f]);
  }
  return f;
}
const keyframe = (series: string, episode: string, v: number, shot: number) => `/media/${series}/${episode}/v${v}-shots/${String(shot - 1).padStart(3, "0")}.jpg`;

function contactSheet(frames: { shot: number; path: string }[], out: string) {
  const rows = Math.ceil(frames.length / COLS);
  const img = blank(COLS * CW + (COLS - 1) * 6, rows * CH + (rows - 1) * 6, 255);
  frames.forEach((f, i) => {
    const x = (i % COLS) * (CW + 6), y = Math.floor(i / COLS) * (CH + 6);
    paste(img, decode(f.path, { c: 3, w: CW, h: CH }), x, y);
    label(img, x + 4, y + 4, `#${f.shot}`, 5);
  });
  encodeJpg(img, out, 4);
  return out;
}

// ---------- references ----------
type Ref = { name: string; face: string; card: string };
function references(series: string): Ref[] {
  const rep = readJSON<CastReport>(join(CACHE, "cast", `${series}.report.json`));
  const crops = castCrops(series);
  const out: Ref[] = [];
  // bible characters first, then sheet-only ones (Adrian, Hunters...): a sheet-only person can still be on screen
  const chars = [...rep.characters].filter((c) => c.sheets.length).sort((a, b) => Number(b.inBible) - Number(a.inBible));
  for (const c of chars) {
    // the largest frontal face crop is the best identity reference
    const faces = crops.filter((x) => x.character === c.name && x.kind === "face");
    const front = faces.filter((x) => c.sheets.some((s) => s.panelList.some((p) => p.crop?.split(";").includes(x.path) && /front/i.test(p.angle ?? ""))));
    const pick = (front.length ? front : faces).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (!pick) continue;
    const small = join(OUTDIR, "refs", series, `${c.name.replace(/[\/\\:#]/g, "_")}.jpg`);
    if (!existsSync(small)) { execFileSync("mkdir", ["-p", join(small, "..")]); execFileSync("ffmpeg", ["-v", "error", "-y", "-i", pick.path, "-vf", "scale=-2:256", "-q:v", "3", small]); }
    const card = Object.entries(c.attributes).filter(([k]) => !k.startsWith("alt:")).map(([k, v]) => `${k}: ${v}`).join("; ");
    out.push({ name: c.name, face: small, card });
  }
  return out.slice(0, 10);
}

const TASK = (refs: Ref[], shotsHere: number[]) => `# Task
You check whether recurring characters look like their reference in an AI-generated vertical drama. The last image is a contact sheet: one frame per shot, shot numbers burnt in (#${shotsHere[0]}..#${shotsHere.at(-1)}). The face images before it are the cast references, named in the text before each one; the attribute cards above say what each reference locks.
For every shot where one of these characters is on screen (${refs.map((r) => r.name).join(", ")}), give one entry per character:
- Judge identity, not costume: face shape and proportions, apparent age, hair colour/length/texture, eye colour, skin tone, permanent marks or tattoos, build. Wardrobe, makeup, fresh injuries, props and lighting change from scene to scene by design; they are never drift on their own.
- match: "on-model" (clearly the same person as the reference face), "drift" (recognisably the character, but the face or a permanent feature has changed: different face shape, older or younger, other hair colour or length, a permanent mark gone), "off-model" (looks like a different person in that role), "not-sure" (back to camera, too small, dark, blurred, or you cannot tell who it is). Use not-sure freely; a wrong drift flag costs more than an abstention.
- attributes: check 2-4 identity attributes you can actually see: {"name":"hair","ok":true,"seen":"short words"}.
Skip shots with no reference character, and extras or unknown people. Do not guess names for people who match no reference.
Return JSON only: {"shots":[{"shot":3,"chars":[{"name":"exact reference name","match":"on-model","attributes":[{"name":"hair","ok":true,"seen":"..."}],"note":"optional, max 12 words"}]}]}`;

async function checkCut(series: string, episode: string, v: number, refs: Ref[]): Promise<CutCheck> {
  const cut = `${series}|${episode}|v${v}`;
  const spans = shotSpans(series, episode, v);
  const frames = spans.map((sp) => ({ shot: sp.shot, path: midFrame(series, episode, v, sp) }));
  const checks: ShotCheck[] = [];
  let cost = 0, sheets = 0;
  const cards = untrusted("attribute cards", refs.map((r) => `${r.name}: ${r.card}`).join("\n"));
  const refParts: Part[] = refs.flatMap((r) => [{ type: "text" as const, text: `Reference: ${r.name}` }, { type: "image_url" as const, image_url: { url: fileDataUrl(r.face, "image/jpeg") } }]);
  for (let i = 0; i < frames.length; i += PER_SHEET) {
    const part = frames.slice(i, i + PER_SHEET);
    const sheet = contactSheet(part, join(OUTDIR, "sheets", cut, `${String(i / PER_SHEET + 1).padStart(2, "0")}.jpg`));
    sheets++;
    try {
      const r = await chat({
        model: MODEL, json: true, temperature: 0.1, reasoning: "low", tag: `castcheck:${cut}`, promptId: "cast.match",
        content: [...refParts, { type: "text", text: cards }, { type: "text", text: "Contact sheet:" }, { type: "image_url", image_url: { url: fileDataUrl(sheet, "image/jpeg") } }, { type: "text", text: TASK(refs, part.map((p) => p.shot)) }],
      });
      cost += r.provenance.costUsd;
      const j = parseJSON<{ shots?: { shot: number; chars?: { name: string; match: string; attributes?: any[]; note?: string }[] }[] }>(r.text);
      for (const s of j.shots ?? []) {
        const sp = spans.find((x) => x.shot === Number(s.shot));
        if (!sp || !part.some((p) => p.shot === sp.shot)) continue; // only shots on this sheet
        for (const c of s.chars ?? []) {
          const ref = refs.find((x) => x.name.toLowerCase() === String(c.name).toLowerCase());
          if (!ref) continue;
          const match = (["on-model", "drift", "off-model", "not-sure"].includes(c.match) ? c.match : "not-sure") as Match;
          checks.push({
            shot: sp.shot, start: +sp.start.toFixed(2), end: +sp.end.toFixed(2), character: ref.name, match,
            attributes: (c.attributes ?? []).filter((a) => a && typeof a.name === "string").slice(0, 6).map((a) => ({ name: String(a.name).slice(0, 40), ok: a.ok !== false, seen: String(a.seen ?? "").slice(0, 120) })),
            ...(c.note ? { note: String(c.note).slice(0, 120) } : {}),
          });
        }
      }
    } catch (e) { markFailed(); console.log(`FAIL ${cut} sheet ${sheets}: ${(e as Error).message.slice(0, 160)}`); }
  }
  return { cut, series, episode, v, shots: spans.length, sheets, costUsd: +cost.toFixed(4), checks, items: [], abstained: checks.filter((c) => c.match === "not-sure").length };
}

// ---------- within-cut pass: the character's own shots side by side, no reference ----------
// The reference pass rated almost everything on-model: a 256px sheet face vs a 300px frame is a weak test.
// Comparing a character's shots with each other asks the easier question strategists ask ("he had eye bags before").
const WITHIN_TASK = (name: string, shotsHere: number[]) => `# Task
Every frame on this contact sheet (shots ${shotsHere.map((n) => `#${n}`).join(", ")}) was judged to show the same character, ${name}, in one cut of an AI-generated drama.
Find the shots where ${name}'s FACE differs noticeably from the majority of the other frames: other face shape or proportions, younger or older, eye area (bags, lids, eye shape or colour), nose, jaw, skin texture, hairline or hair colour/length. If a frame shows a different person, or no face, list it too.
Ignore wardrobe, makeup, fresh injuries, lighting, camera angle and expression: they change by design. Most cuts are consistent; an empty list is a good answer. Only list a shot when the difference would make a viewer doubt it is the same person.
Return JSON only: {"odd":[{"shot":12,"why":"max 15 words: what differs and compared with which shots"}]}`;

async function withinPass(c: CutCheck): Promise<Within[]> {
  const out: Within[] = [];
  const byChar = new Map<string, number[]>();
  for (const x of c.checks) if (x.match !== "not-sure") (byChar.get(x.character) ?? byChar.set(x.character, []).get(x.character)!).push(x.shot);
  for (const [ch, list] of byChar) {
    const shotsHere = [...new Set(list)].slice(0, PER_SHEET);
    if (shotsHere.length < 4) continue; // too few shots to have a majority
    const frames = shotsHere.map((n) => ({ shot: n, path: join(OUTDIR, "frames", c.cut, `${String(n).padStart(3, "0")}.jpg`) }));
    const sheet = contactSheet(frames, join(OUTDIR, "sheets", c.cut, `within-${ch.replace(/[\/\\:#]/g, "_")}.jpg`));
    try {
      const r = await chat({ model: MODEL, json: true, temperature: 0.1, reasoning: "low", tag: `castcheck-within:${c.cut}`, promptId: "cast.within", content: [{ type: "image_url", image_url: { url: fileDataUrl(sheet, "image/jpeg") } }, { type: "text", text: WITHIN_TASK(ch, shotsHere) }] });
      const j = parseJSON<{ odd?: { shot: number; why: string }[] }>(r.text);
      out.push({ character: ch, shots: shotsHere, odd: (j.odd ?? []).filter((o) => shotsHere.includes(Number(o.shot))).map((o) => ({ shot: Number(o.shot), why: String(o.why ?? "").slice(0, 160) })), costUsd: r.provenance.costUsd });
    } catch (e) { markFailed(); console.log(`FAIL within ${c.cut} ${ch}: ${(e as Error).message.slice(0, 160)}`); }
  }
  return out;
}

// ---------- drift: within a cut, across cuts, note-shaped items ----------
function refPath(series: string, character: string) {
  const f = join(OUTDIR, "refs", series, `${character.replace(/[\/\\:#]/g, "_")}.jpg`);
  return existsSync(f) ? f.replace(ROOT + "/", "") : null;
}
function itemsFor(c: CutCheck, prev: CutCheck | null): DriftItem[] {
  const items: DriftItem[] = [];
  const byChar = new Map<string, ShotCheck[]>();
  for (const x of c.checks) (byChar.get(x.character) ?? byChar.set(x.character, []).get(x.character)!).push(x);
  for (const [ch, xs] of byChar) {
    const on = xs.filter((x) => x.match === "on-model").length;
    for (const x of xs.filter((y) => y.match === "drift" || y.match === "off-model")) {
      const bad = x.attributes.filter((a) => !a.ok).map((a) => `${a.name}: ${a.seen}`).join("; ");
      // within-cut drift is the strongest signal: the same cut shows the character on-model elsewhere
      const kind: DriftItem["kind"] = on > 0 ? "within-cut" : x.match === "off-model" ? "off-model" : "drift";
      items.push({
        time: x.start, end: x.end, cats: ["character"], sev: x.match === "off-model" ? "should" : "nit", kind,
        text: `${ch} ${x.match === "off-model" ? "looks like a different person" : "drifts from the reference"} in shot #${x.shot}${bad ? ` (${bad})` : x.note ? ` (${x.note})` : ""}${on ? `; on-model in ${on} other shot${on > 1 ? "s" : ""} of this cut` : ""}.`,
        evidence: { shot: x.shot, keyframe: keyframe(c.series, c.episode, c.v, x.shot), reference: refPath(c.series, ch) },
      });
    }
  }
  // across cuts: footage the editor regenerated (align.ts says the picture changed) where the verdict got worse
  if (prev) {
    try {
      const a = align(c.series, c.episode, c.v, prev.v);
      const rank: Record<Match, number> = { "on-model": 0, "not-sure": -1, drift: 1, "off-model": 2 };
      for (const x of c.checks.filter((y) => y.match === "drift" || y.match === "off-model")) {
        const m = a.map((x.start + x.end) / 2);
        if (m.kind === "same") continue; // unchanged footage: nothing new to say across cuts
        const before = prev.checks.find((p) => p.character === x.character && p.start <= m.t && m.t < p.end);
        if (before && rank[before.match] === 0) {
          const it = items.find((i) => i.evidence.shot === x.shot && i.text.startsWith(x.character));
          if (it) { it.kind = "across-cuts"; it.text += ` In v${prev.v} the same moment (${tc(m.t)}, shot #${before.shot}) was on-model; this shot was regenerated.`; it.evidence.prevCut = keyframe(prev.series, prev.episode, prev.v, before.shot); }
        }
      }
    } catch { /* align needs both proxies; skip quietly */ }
  }
  for (const w of c.within ?? []) for (const o of w.odd) {
    const x = c.checks.find((y) => y.shot === o.shot && y.character === w.character);
    if (!x || items.some((i) => i.evidence.shot === o.shot && i.text.startsWith(w.character))) continue;
    items.push({
      time: x.start, end: x.end, cats: ["character"], sev: "nit", kind: "within-cut",
      text: `${w.character} looks different in shot #${o.shot} than in the rest of this cut (${o.why}).`,
      evidence: { shot: o.shot, keyframe: keyframe(c.series, c.episode, c.v, o.shot), reference: refPath(c.series, w.character) },
    });
  }
  return items.sort((p, q) => p.time - q.time);
}

// Strategist look notes from PLAN.md W5.4: the test set (scoring only, never in a prompt).
const LOOK_NOTES = [
  { cut: "Bound to the Demon King|Episode 06|v2", time: 95.1 }, { cut: "Bound to the Demon King|Episode 04|v2", time: 48.0 },
  { cut: "Bound to the Demon King|Episode 04|v2", time: 49.4 }, { cut: "Everyone But Her|Episode 12|v3", time: 67.5 },
  { cut: "The Haunted Crew|Episode 01|v2", time: 1.8 }, { cut: "The Haunted Crew|Episode 01|v2", time: 66.8 },
  { cut: "Everyone But Her|Episode 12|v2", time: 35.7 }, { cut: "Everyone But Her|Episode 12|v3", time: 143.9 },
];
const SIX = LOOK_NOTES.map((n) => n.cut).concat("The Villain's Therapist|Episode 01|v2");

if (import.meta.url === `file://${process.argv[1]}`) {
  const which = arg("cuts", "six")!, only = arg("only");
  const all = listEpisodes().flatMap((ep) => ep.versions.map((v) => ({ series: ep.series, episode: ep.episode, v: v.version, noted: v.notes.length > 0 })));
  const cuts = all.filter((c) => (!only || c.series.includes(only)) && (which === "all" || (which === "noted" ? c.noted : SIX.includes(`${c.series}|${c.episode}|v${c.v}`))));
  const refsBy = new Map<string, Ref[]>();
  for (const s of new Set(cuts.map((c) => c.series))) refsBy.set(s, references(s));
  // spend guard: estimate before each cut and stop cleanly instead of hitting the lib.ts budget throw mid-cut
  const budget = Number(arg("budget", "2"));
  await pool(cuts, 3, async (c) => {
    const f = join(OUTDIR, `${c.series}|${c.episode}|v${c.v}.json`);
    if (existsSync(f) && !process.argv.includes("--redo")) return;
    if (runSpent() > budget - 0.12) { console.log(`skip ${c.series} ${c.episode} v${c.v}: budget`); return; }
    const r = await checkCut(c.series, c.episode, c.v, refsBy.get(c.series)!);
    writeJSON(f, r);
    console.log(`${c.series} ${c.episode} v${c.v}: ${r.shots} shots, ${r.sheets} sheets, ${r.checks.length} checks (${r.abstained} not-sure), $${r.costUsd}`);
  });
  if (process.argv.includes("--within")) {
    const todo = readdirSync(OUTDIR).filter((f) => f.endsWith(".json") && f !== "RESULT.json").map((f) => readJSON<CutCheck>(join(OUTDIR, f))).filter((c) => !c.within);
    await pool(todo, 3, async (c) => {
      if (runSpent() > budget - 0.05) { console.log(`skip within ${c.cut}: budget`); return; }
      c.within = await withinPass(c);
      c.costUsd = +(c.costUsd + c.within.reduce((a, w) => a + w.costUsd, 0)).toFixed(4);
      writeJSON(join(OUTDIR, `${c.cut}.json`), c);
      console.log(`within ${c.cut}: ${c.within.length} characters, ${c.within.reduce((a, w) => a + w.odd.length, 0)} odd shots`);
    });
  }
  // second pass (no model): drift items, needs neighbours done first
  const done = readdirSync(OUTDIR).filter((f) => f.endsWith(".json") && f !== "RESULT.json").map((f) => readJSON<CutCheck>(join(OUTDIR, f)));
  for (const c of done) {
    const prev = done.filter((p) => p.series === c.series && p.episode === c.episode && p.v < c.v).sort((a, b) => b.v - a.v)[0] ?? null;
    c.items = itemsFor(c, prev);
    writeJSON(join(OUTDIR, `${c.cut}.json`), c);
  }
  // drift matrix: characters x cuts, worst state as text
  const order: Match[] = ["off-model", "drift", "on-model", "not-sure"];
  const matrix: Record<string, Record<string, string>> = {};
  for (const c of done) for (const x of c.checks) {
    const row = (matrix[`${c.series}|${x.character}`] ??= {});
    const cur = row[`${c.episode} v${c.v}`] as Match | undefined;
    if (!cur || order.indexOf(x.match) < order.indexOf(cur)) row[`${c.episode} v${c.v}`] = x.match;
  }
  // across episodes (DK Ep04 vs Ep06): share of decided shots that drift or are off-model, per character
  const acrossEpisodes: Record<string, Record<string, { decided: number; bad: number }>> = {};
  for (const c of done) for (const x of c.checks) {
    if (x.match === "not-sure") continue;
    const e = ((acrossEpisodes[`${c.series}|${x.character}`] ??= {})[c.episode] ??= { decided: 0, bad: 0 });
    e.decided++; if (x.match !== "on-model") e.bad++;
  }
  for (const k of Object.keys(acrossEpisodes)) if (Object.keys(acrossEpisodes[k]).length < 2) delete acrossEpisodes[k];
  // validation against strategist look notes (±4s), counts only
  const hits = LOOK_NOTES.map((n) => {
    const c = done.find((d) => d.cut === n.cut);
    // ±4s of the flagged shot's span (a note can sit anywhere inside a long shot)
    const near = c?.items.filter((i) => n.time >= i.time - 4 && n.time <= (i.end ?? i.time) + 4) ?? [];
    return { ...n, checked: !!c, hit: near.length > 0, items: near.map((i) => i.text) };
  });
  const items = done.flatMap((c) => c.items.map((i) => ({ cut: c.cut, ...i })));
  const verifyF = join(OUTDIR, "verify.json");
  const verify = existsSync(verifyF) ? readJSON<Record<string, { ok: boolean; note: string }>>(verifyF) : {};
  const judged = items.map((i) => ({ i, v: verify[`${i.cut}|${i.evidence.shot}|${i.text.split(" ")[0]}`] })).filter((x) => x.v);
  writeJSON(join(OUTDIR, "RESULT.json"), {
    generatedAt: new Date().toISOString(), model: MODEL, promptId: "cast.match", cuts: done.length,
    costUsd: +done.reduce((a, c) => a + c.costUsd, 0).toFixed(4),
    checks: done.reduce((a, c) => a + c.checks.length, 0), abstained: done.reduce((a, c) => a + c.abstained, 0),
    byMatch: Object.fromEntries(order.map((m) => [m, done.reduce((a, c) => a + c.checks.filter((x) => x.match === m).length, 0)])),
    items: { total: items.length, byKind: Object.fromEntries(["within-cut", "drift", "off-model", "across-cuts"].map((k) => [k, items.filter((i) => i.kind === k).length])) },
    lookNotes: { hit: hits.filter((h) => h.hit).length, checked: hits.filter((h) => h.checked).length, of: hits.length, list: hits },
    precisionByHand: { judged: judged.length, wrong: judged.filter((x) => !x.v.ok).length, checkedBy: "claude (visual), human check pending" },
    matrix, acrossEpisodes,
    // PLAN.md W5.4 accept: >= 2 look notes hit at ±4s and <= 8 of 20 hand-checked flags wrong
    status: hits.filter((h) => h.hit).length >= 2 && judged.length >= 1 && judged.filter((x) => !x.v.ok).length <= 8 ? "ship" : "experimental",
  });
  finish("castcheck");
}

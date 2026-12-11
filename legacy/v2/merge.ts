// Merges several review passes of the same cut into one list.
// v1 (default): clusters notes about the same problem, keeps one well-written note per cluster, and records how many
//   passes raised it (agreement = confidence).
//   node scripts/merge.ts --from r1-neon,r1-hydrogen --run r2-merge [--max-per-min 12]
// v2 (W3.2): atomic notes (one problem each) grounded in shot cards, typed fixes or questions, evidence refs,
//   stable ids, speaker names from the picture, deterministic severity calibration.
//   node scripts/merge.ts --mode v2 --from r1-neon,r1-hydrogen,r3-shots-hyd --audio a1 --run r6-v2-merged --budget 3.5
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { chat, parseJSON, writeJSON, readJSON, tc, pool, finish, markFailed, loadSeries, CACHE } from "../../scripts/lib.ts";
import { validateNotes } from "../../scripts/schema.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";
import { CATEGORIES } from "../../scripts/style.ts";
import { loadCards, shotBounds, shotAt, shotRules, type ShotCard } from "./shotcards.ts";
import { FIX_OPS, costFor, lintFix, type FixV2 } from "./fixlint.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SONNET = "anthropic/claude-sonnet-5.5";

// ---------- NoteV2 ----------
export type Evidence = { kind: "frame" | "line" | "measure" | "rule"; ref: string; at?: number; valid?: boolean };
export type Check = { status: "confirmed" | "unconfirmed" | "rejected"; why: string; by?: string; retimedFrom?: number } | null;
export type NoteV2 = {
  id: string; time: number; end?: number; shot: number;
  cats: string[]; sev: "must" | "should" | "nit"; sevModel: "must" | "should" | "nit"; mustReason: "story" | "character" | "broken" | null;
  text: string; ask: "fix" | "question";
  fix?: string;          // backward compatible string for the app and CSV (= fixV2.detail)
  fixV2?: FixV2; fixRaw?: unknown; fixLint?: string[];
  evidence: Evidence[]; grounded: boolean; sources: string[]; passes: number; speaker?: string | null;
  check: Check; confidence: "high" | "medium" | "low"; src?: "audio"; rank?: number; moment?: string;
};

const normText = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
// Stable across re-runs of the same cut as long as shot, primary kind and wording stay; replaces the index-based noteId().
export const noteId = (series: string, episode: string, v: number, shot: number, cat: string, text: string) =>
  createHash("sha1").update([series, episode, `v${v}`, shot, cat, normText(text)].join("|")).digest("hex").slice(0, 12);

// ---------- severity calibration (W3.4, deterministic) ----------
// "must" only when the viewer cannot follow the story, a character is wrong, or the shot is visibly broken,
// and at most 25% of a cut's shown notes. Ranking for the cap: confirmed, then more sources, then kind, then confidence.
const MUST_CATS: Record<string, string[]> = {
  story: ["clarity", "story-beat", "continuity", "dialogue"],
  character: ["character", "continuity"],
  broken: ["ai-artifact", "continuity", "on-screen-text", "composition", "voice-audio"],
};
const CHECK_RANK = { confirmed: 0, null: 1, unconfirmed: 2, rejected: 3 } as const;
const KIND_RANK = { character: 0, story: 1, broken: 2 } as const;
const CONF_RANK = { high: 0, medium: 1, low: 2 } as const;
export function calibrate(notes: NoteV2[], maxShare = 0.25) {
  const shown = notes.filter((n) => n.check?.status !== "rejected");
  const cap = Math.floor(shown.length * maxShare);
  const eligible = shown.filter((n) => n.sevModel === "must" && n.mustReason && MUST_CATS[n.mustReason]?.some((c) => n.cats.includes(c)) && n.check?.status !== "unconfirmed");
  eligible.sort((a, b) =>
    CHECK_RANK[String(a.check?.status ?? null) as keyof typeof CHECK_RANK] - CHECK_RANK[String(b.check?.status ?? null) as keyof typeof CHECK_RANK] ||
    b.sources.length - a.sources.length || KIND_RANK[a.mustReason!] - KIND_RANK[b.mustReason!] || CONF_RANK[a.confidence] - CONF_RANK[b.confidence] || a.time - b.time);
  const keep = new Set(eligible.slice(0, cap).map((n) => n.id));
  for (const n of notes) n.sev = n.sevModel === "must" ? (keep.has(n.id) ? "must" : "should") : n.sevModel;
  // rank for top-N lists: confirmed first, unconfirmed last, then severity, then agreement
  const SEV = { must: 0, should: 1, nit: 2 } as const;
  [...shown].sort((a, b) =>
    CHECK_RANK[String(a.check?.status ?? null) as keyof typeof CHECK_RANK] - CHECK_RANK[String(b.check?.status ?? null) as keyof typeof CHECK_RANK] ||
    SEV[a.sev] - SEV[b.sev] || b.sources.length - a.sources.length || CONF_RANK[a.confidence] - CONF_RANK[b.confidence] || a.time - b.time,
  ).forEach((n, i) => { n.rank = i + 1; });
  return { must: shown.filter((n) => n.sev === "must").length, mustModel: shown.filter((n) => n.sevModel === "must").length, shown: shown.length };
}

// ---------- evidence validation ----------
const words = (t: string) => normText(t).split(" ").filter((w) => w.length > 2);
function quoteMatches(q: string, lines: string[]) {
  const qw = words(q);
  if (qw.length < 2) return false;
  return lines.some((l) => { const lw = new Set(words(l)); return qw.filter((w) => lw.has(w)).length / qw.length >= 0.6; });
}
export function validateEvidence(ev: Evidence[], ctx: { cards: ShotCard[]; lines: string[]; rules: string[]; duration: number; hasAudio: boolean }) {
  return ev.map((e) => {
    let valid = false;
    if (e.kind === "frame") { const m = String(e.ref).match(/#?\s*(\d+)/); valid = !!m && ctx.cards.some((c) => c.shot === Number(m[1])); }
    else if (e.kind === "line") valid = quoteMatches(e.ref, ctx.lines);
    else if (e.kind === "measure") valid = ctx.hasAudio && /-?\d+(\.\d+)?\s*(db|lufs|s\b|sec)/i.test(e.ref);
    else if (e.kind === "rule") valid = ctx.rules.some((r) => String(e.ref).includes(r));
    if (e.at != null && (!Number.isFinite(e.at) || e.at < 0 || e.at > ctx.duration)) valid = false;
    return { ...e, valid };
  });
}

// Every balanced {"time":...,"problems":[...]} object in the text, wherever the brackets around it went wrong.
export function scanClusters(text: string): any[] {
  const out: any[] = [];
  for (const m of text.matchAll(/\{\s*"time"\s*:/g)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = m.index!; i < text.length; i++) {
      const c = text[i];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { depth--; if (depth === 0) { try { const o = JSON.parse(text.slice(m.index!, i + 1)); if (Array.isArray(o.problems)) out.push(o); } catch { /* skip */ } break; } }
    }
  }
  return out;
}

function cardTable(cards: ShotCard[]) {
  return cards.map((c) => `#${c.shot} ${tc(c.start)}-${tc(c.end)} ${c.scale ?? "?"} ${c.facing ?? "?"} who:[${c.who.join(", ")}] speaker:${c.speaker ?? "-"}${c.line ? ` "${c.line}"` : ""} @${c.location}${c.camera ? ` cam:${c.camera}` : ""}${c.onScreenText.length ? ` text:[${c.onScreenText.join(" | ")}]` : ""}`).join("\n");
}

// v3: the cap counts distinct moments (clusters), not atomic problems. Capping problems cost coverage in r6-v2:
// several problems at one moment used up slots, and distinct moments on the noted cuts fell 318 -> 247.
const MOMENT_CAP = arg("cap") === "moments";
const PASS_NAME: Record<string, string> = { "r1-neon": "neon", "r1-hydrogen": "hydrogen", "r3-shots-hyd": "shots" };

async function mergeV2Cut(f: string, from: string[], audioRun: string, perMin: number) {
  const passes = from.map((r) => ({ r, p: join(CACHE, "runs", r, f) })).filter((x) => existsSync(x.p)).map((x) => ({ name: PASS_NAME[x.r] ?? x.r, ...readJSON<any>(x.p) }));
  if (!passes.length) return null;
  const { series, episode, v } = passes[0];
  const cards = loadCards(series, episode, v);
  if (!cards) throw new Error("no shot cards");
  const { duration } = shotBounds(series, episode, v);
  const audio = existsSync(join(CACHE, "runs", audioRun, f)) ? readJSON<any>(join(CACHE, "runs", audioRun, f)) : null;
  const flags = shotRules(cards).filter((x) => x.rule !== "short-shot" || x.end - x.time < 0.5); // sub-0.5s only: scene detection splits some moves
  // audio-pass speaker labels are guesses without the picture; the shot card's speaker wins
  let relabelled = 0;
  const lines = (audio?.lines ?? []).map((l: any) => {
    const sp = shotAt(cards, l.time)?.speaker;
    const who = sp && sp !== "VO" && l.who !== "VO" && sp.toLowerCase().split(" ")[0] !== String(l.who).toLowerCase().split(" ")[0] ? (relabelled++, sp) : l.who;
    return { ...l, who, audioWho: l.who };
  });
  const s = loadSeries(series);
  const bible = ["logline", "world", "tone", "visual_style", "non_negotiables"].map((k) => s.bible[k] ? `${k}: ${s.bible[k]}` : "").filter(Boolean).join("\n");
  const all = [
    ...passes.flatMap((p) => p.notes.map((n: any) => ({ ...n, by: p.name }))),
    ...(audio?.notes ?? []).map((n: any) => ({ ...n, by: "audio", speaker: shotAt(cards, n.time)?.speaker ?? null })),
    ...flags.map((x) => ({ time: x.time, cats: ["coverage"], sev: "should", text: `[rule ${x.rule}] ${x.detail}`, by: "rules" })),
  ];
  const cap = Math.max(10, Math.round((duration / 60) * perMin) + 8);
  const content = `You merge independent reviews of one vertical microdrama cut ("${series}", ${episode}, v${v}, ${tc(duration)} long) into one list of atomic, grounded notes for the editor.

# Series bible (for checking fixes; never propose a fix that contradicts it)
${untrusted("bible", bible)}

# Characters
${s.characters.map((c) => `- ${c.name}`).join("\n")}

# Shot cards (one row per detected shot: scale cu/ms/ws, facing, who is visible, who speaks, the line, location, camera, on-screen text)
${untrusted("shot cards", cardTable(cards))}

# Transcript (speaker names corrected from the picture)
${untrusted("transcript", lines.map((l: any) => `${tc(l.time)} ${l.who}: ${l.text}`).join("\n") || "none")}

# Reviewer notes (by = neon | hydrogen | shots | audio | rules; rules are deterministic checks over the shot cards)
${untrusted("reviewer notes", all.map((n: any, i: number) => `#${i} by:${n.by} @${tc(n.time)} [${n.sev}; ${(n.cats ?? []).join(",")}] ${n.text}${n.fix ? ` FIX: ${n.fix}` : ""}`).join("\n"))}

# Task
1. Cluster notes about the same problem at the same moment (within ~3s, or the same scene-level issue). sources = the distinct "by" values in the cluster.
2. ATOMIC: each cluster is a moment; list its problems separately in "problems" (one problem each, usually 1, up to 3). A reviewer note that bundles several problems ("the line says standing while she sits, the blood is ignored, the voice is rushed") becomes three problems. A problem's text never joins two issues with "and", "also" or "+": a picture problem and a voice problem, or a framing problem and a continuity problem, are separate problems.
3. Ground every note in the shot cards: shot = the shot number at the note's time; evidence = 1-3 refs that a checker can look up:
   - {"kind":"frame","ref":"#12","at":31.6} a shot and the moment in it
   - {"kind":"line","ref":"exact words of the line from the transcript or shot card","at":19.2}
   - {"kind":"measure","ref":"-28 LUFS at 0:03 vs -18 around it","at":3} only from the audio reviewer's measurements
   - {"kind":"rule","ref":"wide-streak #7-#9"} only for rule-based notes (use the rule name)
   Drop a note you cannot ground in a shot, a line or a measure.
4. Speakers: when a note names who says a line, use the transcript's / shot card's speaker, not the audio reviewer's guess.
5. ask = "fix" only when the fix is exactly ONE operation from: ${FIX_OPS.join(", ")}. Otherwise ask = "question": state the problem in a few words and end with the question a strategist would ask ("not clear whose camera this is. who is filming?", "what box?"), with no fix.
   Fix rules: never change the plot, add a scene, invent a character, or contradict the bible. line-change and line-add must quote the new line in double quotes. Keep fixes short and concrete.
   Prefer the cheapest operation that would satisfy a strategist: edit before revoice before regenerate. Strategists mostly ask for cuts, trims, inserts of existing reactions, pauses and line changes; if only new footage would help and what to generate is not obvious, ask a question instead.
   fix.cost: "edit" (cut, trim, reorder, caption, or extend/insert using footage that exists), "revoice" (re-record a line, level, pause), "regenerate" (new footage needed).
6. sev: "must" ONLY if the viewer cannot follow the story (mustReason "story"), a character is wrong or off-model (mustReason "character"), or the shot/sound is visibly or audibly broken (mustReason "broken"). Everything else is "should" or "nit", with mustReason null. Most notes are "should".
7. confidence: "high" if 2+ sources or a rule/measure backs it, "medium" for a specific single-source note, "low" otherwise. Drop vague notes nobody else confirms ("pacing could be tighter").
8. ${MOMENT_CAP ? `Return at most ${cap} clusters (distinct moments); the problems inside a cluster do not count against this limit, so cover as many different moments as reviewers flagged before dropping any. Order clusters` : `Return at most ${cap} problems in total,`} most important first (release-blocking, more sources, specific), then sort by time. Keep the short direct strategist voice; lowercase is fine. cats from: ${Object.keys(CATEGORIES).join(", ")}.

Return JSON only:
{"summary":"two sentences: verdict and the biggest problem","clusters":[{"time":12.4,"end":14.1,"shot":5,"sources":["neon","shots"],"problems":[{"cats":["clarity"],"sev":"should","mustReason":null,"text":"one problem","ask":"fix","fix":{"op":"trim","detail":"end the shot on her look, before she turns","cost":"edit"},"evidence":[{"kind":"frame","ref":"#5","at":12.4}],"confidence":"high"}]}]}`;
  const r = await chat({ model: SONNET, json: true, temperature: 0, tag: `merge.v2:${f}`, promptId: "merge.v2", content, timeoutMs: 300_000, reasoning: (arg("reasoning") as any) ?? "medium" });
  const parsed = parseJSON<{ summary: string; clusters?: any[]; notes?: any[] }>(r.text);
  // repair: a model that closes the clusters array early leaves the rest unparsed; rescan every cluster object instead
  const scanned = scanClusters(r.text);
  let repairedParse = false;
  if (scanned.length > (parsed.clusters?.length ?? 0)) { parsed.clusters = scanned; repairedParse = true; }
  // flatten clusters into atomic notes; a problem inherits the cluster's time, shot and sources
  parsed.notes = parsed.clusters
    ? parsed.clusters.flatMap((c: any) => (Array.isArray(c.problems) ? c.problems : []).map((p: any) => ({ time: c.time, end: c.end, shot: c.shot, sources: c.sources, momentTime: c.time, ...p })))
    : parsed.notes ?? [];
  // schema.ts validation; the structured fix travels as fixRaw so validateNotes does not see an object as `fix`
  const { notes: valid, report } = validateNotes((parsed.notes ?? []).map((n) => ({ ...n, fixRaw: n.fix, fix: undefined })), { duration });
  const ctx = { cards, lines: [...lines.map((l: any) => l.text), ...cards.map((c) => c.line ?? "").filter(Boolean)], rules: ["wide-streak", "back-streak", "name-before-face", "short-shot", "long-shot"], duration, hasAudio: !!audio };
  const lintFails: string[][] = [];
  const notes: NoteV2[] = valid.map((n: any) => {
    // the model's shot number wins when the time sits within 0.5s of that shot (times are often rounded to the cut)
    const ms = cards.find((c) => c.shot === Number(n.shot));
    if (ms && n.time >= ms.start - 0.5 && n.time < ms.end) n.time = Math.max(n.time, ms.start);
    const shot = shotAt(cards, n.time).shot;
    const sources = [...new Set((Array.isArray(n.sources) ? n.sources : []).map(String).filter((x: string) => ["neon", "hydrogen", "shots", "audio", "rules"].includes(x)))] as string[];
    const evidence = validateEvidence((Array.isArray(n.evidence) ? n.evidence : []).filter((e: any) => e && ["frame", "line", "measure", "rule"].includes(e.kind)).map((e: any) => ({ kind: e.kind, ref: String(e.ref ?? "").slice(0, 200), ...(e.at != null ? { at: Number(e.at) } : {}) })), ctx);
    // fix policy: exactly one valid FixOp and a clean lint, otherwise the note is a question
    const fr = n.fixRaw && typeof n.fixRaw === "object" ? n.fixRaw : null;
    let fixV2: FixV2 | undefined, ask: "fix" | "question" = n.ask === "fix" && fr ? "fix" : "question", fixLint: string[] | undefined;
    if (ask === "fix") {
      const lint = lintFix(fr, series);
      if (lint.ok) fixV2 = { op: fr.op, detail: String(fr.detail).trim().slice(0, 300), cost: costFor(fr.op, fr.cost) };
      else { ask = "question"; fixLint = lint.errors; lintFails.push(lint.errors); }
    }
    const sevModel = n.sev;
    const mustReason = ["story", "character", "broken"].includes(n.mustReason) ? n.mustReason : null;
    const audioOnly = sources.length === 1 && sources[0] === "audio";
    return {
      id: noteId(series, episode, v, shot, n.cats[0], n.text),
      // moment = the cluster this atomic note belongs to (siblings share it); stable like the id
      moment: createHash("sha1").update([series, episode, `v${v}`, Number(n.momentTime ?? n.time).toFixed(1)].join("|")).digest("hex").slice(0, 10),
      time: n.time, ...(n.end != null ? { end: n.end } : {}), shot,
      cats: n.cats, sev: sevModel, sevModel, mustReason, text: n.text, ask,
      ...(fixV2 ? { fix: fixV2.detail, fixV2 } : {}), ...(fr ? { fixRaw: fr } : {}), ...(fixLint ? { fixLint } : {}),
      evidence, grounded: evidence.some((e) => e.valid), sources: sources.length ? sources : ["unknown"], passes: sources.length,
      ...(sources.includes("audio") ? { speaker: shotAt(cards, n.time)?.speaker ?? null } : {}),
      check: null, confidence: ["high", "medium", "low"].includes(n.confidence) ? n.confidence : "medium",
      ...(audioOnly ? { src: "audio" as const } : {}),
    };
  });
  // the same id twice means the model wrote a duplicate; keep the first
  const seen = new Set<string>();
  const dedup = notes.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)));
  const cal = calibrate(dedup);
  return {
    series, episode, v, model: `merge.v2(${passes.map((p) => p.name).join("+")}${audio ? "+audio" : ""}+shotcards)`, run: arg("run"),
    summary: parsed.summary || passes[0].summary, notes: dedup,
    // provenance cost = what the call cost when it was made, also on a cache hit (r.cost is 0 then)
    cost: passes.reduce((a, p) => a + (p.cost ?? 0), 0) + (audio?.cost ?? 0) + r.provenance.costUsd, mergeCost: r.provenance.costUsd,
    stats: { inNotes: all.length, outNotes: dedup.length, cap, schema: report, repairedParse, relabelledSpeakers: relabelled, lintFails: lintFails.length, ruleFlags: flags.length, ...cal },
    provenance: r.provenance,
  };
}

function mergeV1(from: string[], run: string, perMin: number) {
  const files = readdirSync(join(CACHE, "runs", from[0])).filter((f) => !f.startsWith("_") && f.endsWith(".json"));
  return pool(files, 2, async (f) => {
    const out = join(CACHE, "runs", run, f);
    if (existsSync(out)) return;
    const passes = from.map((r) => join(CACHE, "runs", r, f)).filter(existsSync).map((p) => readJSON<any>(p));
    if (!passes.length) return;
    const all = passes.flatMap((p, k) => p.notes.map((n: any) => ({ ...n, pass: k })));
    const dur = Math.max(...all.map((n: any) => n.end ?? n.time), 60);
    const cap = Math.max(8, Math.round((dur / 60) * perMin));
    const r = await chat({
      model: SONNET, json: true, temperature: 0, tag: `merge:${run}`,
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
}

// --noted: only the 12 cuts that have strategist notes (the scored set)
const NOTED = process.argv.includes("--noted") ? new Set(readJSON<any[]>(join(CACHE, "..", "src", "data", "real-notes.json")).map((n) => `${n.series}|${n.episode}|v${n.version}.json`)) : null;
if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run", "r2-merge")!;
  const perMin = Number(arg("max-per-min", "12"));
  if (arg("mode") === "v2") {
    const from = arg("from", "r1-neon,r1-hydrogen,r3-shots-hyd")!.split(",");
    const audioRun = arg("audio", "a1")!;
    const only = arg("only");
    const files = readdirSync(join(CACHE, "runs", from[0])).filter((f) => !f.startsWith("_") && f.endsWith(".json") && (!only || f.includes(only)) && (!NOTED || NOTED.has(f)));
    await pool(files, 3, async (f) => {
      const out = join(CACHE, "runs", run, f);
      if (existsSync(out)) return;
      try {
        const r = await mergeV2Cut(f, from, audioRun, perMin);
        if (!r) return;
        writeJSON(out, { ...r, run });
        console.log(`${f}: ${r.stats.inNotes} -> ${r.notes.length} (must ${r.stats.mustModel} -> ${r.stats.must}, grounded ${r.notes.filter((n) => n.grounded).length}, questions ${r.notes.filter((n) => n.ask === "question").length}, lint fails ${r.stats.lintFails}) $${r.mergeCost.toFixed(3)}`);
      } catch (e) { markFailed(); console.log(`FAIL ${f}: ${(e as Error).message.slice(0, 300)}`); }
    });
    finish(run);
  } else await mergeV1(arg("from", "r1-neon,r1-hydrogen")!.split(","), run, perMin);
}

// W3.1 shot cards: one Hydrogen pass per cut describes every detected shot (scale, facing, who, speaker, line,
// location, camera source, on-screen text). Deterministic rules then read the table with no model.
// Usage: node scripts/shotcards.ts --budget 4 [--only "Haunted"] [--rules] [--validate]
//   --rules     print rule flags for every cut that has cards (no model calls)
//   --validate  Haunted Ep01 v2 vs strategist notes 0:05.6, 0:42.5 (wide streaks) and 0:40.8 (back frames)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { listEpisodes, loadSeries, chat, parseJSON, writeJSON, readJSON, fileDataUrl, shots, tc, pool, finish, markFailed, MEDIA, CACHE, OUT, type Part } from "../../scripts/lib.ts";
import { castParts } from "./review.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
export const MODEL = "google/gemini-4-hydrogen";
export const DIR = join(CACHE, "shotcards");

export type ShotCard = {
  shot: number; start: number; end: number;
  scale: "cu" | "ms" | "ws" | null; facing: "front" | "back" | "side" | "none" | null;
  who: string[]; speaker: string | null; line: string | null; location: string;
  camera: string | null; onScreenText: string[];
};
export type RuleFlag = { rule: "wide-streak" | "back-streak" | "name-before-face" | "short-shot" | "long-shot"; shot: number; time: number; end: number; detail: string };

const duration = (series: string, episode: string, v: number) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(MEDIA, series, episode, `v${v}.mp4`)]).toString());

export function shotBounds(series: string, episode: string, v: number) {
  const dur = duration(series, episode, v);
  const edges = [0, ...shots(series, episode, v), dur];
  return { duration: dur, bounds: edges.slice(0, -1).map((s, i) => ({ shot: i + 1, start: +s.toFixed(2), end: +edges[i + 1].toFixed(2) })) };
}

export const cardFile = (series: string, episode: string, v: number) => join(DIR, `${series}|${episode}|v${v}.json`);
export function loadCards(series: string, episode: string, v: number): ShotCard[] | null {
  const f = cardFile(series, episode, v);
  return existsSync(f) ? readJSON<{ shots: ShotCard[] }>(f).shots : null;
}
export function shotAt(cards: { shot: number; start: number; end: number }[], t: number) {
  return cards.find((c) => t >= c.start && t < c.end) ?? cards[cards.length - 1];
}

// Only The Haunted Crew's bible defines camera sources; elsewhere `camera` stays null.
function cameraSources(series: string): string | null {
  const vs = loadSeries(series).bible.visual_style ?? "";
  return /FIXED|handheld/i.test(vs) && /camera/i.test(vs) ? vs : null;
}

function prompt(series: string, episode: string, v: number, table: string, transcript: string, cams: string | null) {
  const s = loadSeries(series);
  return `You are a script supervisor logging a vertical 9:16 microdrama cut ("${series}", ${episode}, v${v}) shot by shot. You describe what is on screen; you do not judge it.

# Characters (names to use in who / speaker)
${s.characters.map((c) => `- ${c.name}`).join("\n")}
(Cast reference images are attached before this text, followed by one keyframe per shot labelled "Shot #N keyframe". Judge scale and facing from that shot's keyframe; use the video for who speaks and what is said.)

# Detected shots (fixed: return exactly one row per shot number, same numbering)
${table}

# Transcript from an audio-only pass (times are approximate; its speaker labels are guesses made without the picture)
${untrusted("transcript", transcript || "none")}
${cams ? `\n# Camera sources defined by the series bible\n${untrusted("bible camera grammar", cams)}\nFor camera, use one of: "cinematic", "handheld:<operator>", a fixed camera name from the bible (e.g. "NURSERY FIXED"), "screen" (a monitor or phone screen), or "unclear".\n` : ""}
# Fields per shot
- scale: "cu" (one face, or an object/hands, fills most of the frame), "ms" (people from about the waist up), "ws" (full bodies, a group walking, or the setting dominates and people are small). Be strict: if legs/feet or the floor around the people are visible, it is "ws"
- facing: the main person's orientation to camera: "front", "side", "back", or "none" if no person
- who: names of the characters visible (use names above; "unknown man"/"unknown woman" if you cannot tell; [] if nobody)
- speaker: who speaks during this shot (on or off screen), "VO" for narration, null if silence. Use the picture (lip movement, who is in frame) to decide, not only the transcript labels
- line: the words spoken in this shot (short quote), null if none
- location: a few words ("manor hallway", "nursery", "campus fountain")
- camera: ${cams ? "see camera sources above" : "null (this series defines no camera sources)"}
- onScreenText: any burnt-in text (name cards, captions, titles, written props), [] if none

Return JSON only:
{"shots":[{"shot":1,"scale":"ws","facing":"front","who":["Adam Reed"],"speaker":"VO","line":"we're the crew","location":"manor driveway","camera":${cams ? '"cinematic"' : "null"},"onScreenText":[]}]}`;
}

const SCALES = new Set(["cu", "ms", "ws"]), FACING = new Set(["front", "back", "side", "none"]);
const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim().slice(0, 200) : null);

// Validate the model rows against the detected shot list: one row per shot, enums coerced, missing rows kept empty.
export function validateCards(raw: any, bounds: { shot: number; start: number; end: number }[], cams: boolean) {
  const rows = new Map<number, any>();
  for (const r of Array.isArray(raw?.shots) ? raw.shots : []) if (Number.isInteger(r?.shot)) rows.set(r.shot, r);
  let missing = 0;
  const cards: ShotCard[] = bounds.map((b) => {
    const r = rows.get(b.shot);
    if (!r) missing++;
    const scale = String(r?.scale ?? "").toLowerCase(), facing = String(r?.facing ?? "").toLowerCase();
    return {
      ...b,
      scale: SCALES.has(scale) ? (scale as ShotCard["scale"]) : null,
      facing: FACING.has(facing) ? (facing as ShotCard["facing"]) : null,
      who: Array.isArray(r?.who) ? r.who.map(str).filter(Boolean).slice(0, 6) : [],
      speaker: str(r?.speaker), line: str(r?.line), location: str(r?.location) ?? "",
      camera: cams ? str(r?.camera) : null,
      onScreenText: Array.isArray(r?.onScreenText) ? r.onScreenText.map(str).filter(Boolean).slice(0, 4) : [],
    };
  });
  return { cards, missing, extra: [...rows.keys()].filter((k) => k < 1 || k > bounds.length).length };
}

// ---------- deterministic rules over the cards ----------
const norm = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 2);
export function shotRules(cards: ShotCard[], o: { minStreak?: number } = {}): RuleFlag[] {
  const k = o.minStreak ?? 2;
  const flags: RuleFlag[] = [];
  // A streak is k matching shots within k+1 consecutive shots: one insert (a hand, a monitor) between two
  // wides does not break what the viewer feels as "wide after wide". Overlapping windows merge into one flag.
  const streak = (rule: RuleFlag["rule"], pred: (c: ShotCard) => boolean, label: string) => {
    let open: { i: number; j: number } | null = null;
    const close = () => {
      if (!open) return;
      const n = cards.slice(open.i, open.j + 1).filter(pred).length;
      flags.push({ rule, shot: cards[open.i].shot, time: cards[open.i].start, end: cards[open.j].end, detail: `${n} ${label} shots in #${cards[open.i].shot}-#${cards[open.j].shot}` });
      open = null;
    };
    for (let i = 0; i < cards.length; i++) {
      if (!pred(cards[i])) continue;
      const win = cards.slice(i, i + k + 1);
      const hits = win.map((c, d) => (pred(c) ? i + d : -1)).filter((x) => x >= 0);
      if (hits.length >= k) {
        const j = hits[k - 1];
        if (open && i <= open.j) open.j = Math.max(open.j, j); else { close(); open = { i, j }; }
      }
    }
    close();
  };
  streak("wide-streak", (c) => c.scale === "ws", "wide");
  streak("back-streak", (c) => c.facing === "back", "back-facing");
  // name card before face: a character's name appears on screen before any shot showed them front/side in cu or ms
  const seenFace = new Set<string>();
  for (const c of cards) {
    for (const w of c.who) if (c.facing === "front" || c.facing === "side") if (c.scale === "cu" || c.scale === "ms") seenFace.add(w.toLowerCase());
    for (const t of c.onScreenText) {
      // name cards are upper-case or "NAME - ROLE"; subtitles that mention a role word ("see her partner") are not
      const letters = t.replace(/[^A-Za-z]/g, "");
      if (!(letters.length && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6) && !/\s[-–—|]\s/.test(t)) continue;
      const tw = new Set(norm(t));
      for (const name of new Set(cards.flatMap((x) => x.who))) {
        // first distinctive word of the name ("The Therapist" -> "therapist"), so captions with "the" do not match
        const first = norm(name).find((w) => !["the", "and", "unknown", "man", "woman"].includes(w));
        if (!first || !tw.has(first) || name.toLowerCase().startsWith("unknown")) continue;
        const faceHere = c.who.includes(name) && (c.facing === "front" || c.facing === "side") && c.scale !== "ws";
        if (!seenFace.has(name.toLowerCase()) && !faceHere)
          flags.push({ rule: "name-before-face", shot: c.shot, time: c.start, end: c.end, detail: `name card "${t}" before ${name}'s face is shown` });
      }
    }
  }
  const lens = cards.map((c) => c.end - c.start).sort((a, b) => a - b);
  const p95 = lens[Math.min(lens.length - 1, Math.floor(lens.length * 0.95))];
  for (const c of cards) {
    const len = c.end - c.start;
    if (len < 0.8) flags.push({ rule: "short-shot", shot: c.shot, time: c.start, end: c.end, detail: `shot #${c.shot} is ${len.toFixed(2)}s (< 0.8s)` });
    if (len > p95 && cards.length >= 10) flags.push({ rule: "long-shot", shot: c.shot, time: c.start, end: c.end, detail: `shot #${c.shot} is ${len.toFixed(1)}s (> p95 ${p95.toFixed(1)}s)` });
  }
  return flags.sort((a, b) => a.time - b.time);
}

// Speaker for a transcript line, from the picture (the audio pass cannot see who talks).
export function speakerAt(cards: ShotCard[], t: number): string | null {
  const c = shotAt(cards, t);
  return c?.speaker ?? null;
}

async function cardCut(series: string, episode: string, v: number) {
  const { duration: dur, bounds } = shotBounds(series, episode, v);
  const table = bounds.map((b) => `#${b.shot} ${tc(b.start)}-${tc(b.end)} (${(b.end - b.start).toFixed(1)}s)`).join("\n") + `\nduration ${tc(dur)}`;
  const af = join(CACHE, "runs", "a1", `${series}|${episode}|v${v}.json`);
  const transcript = existsSync(af) ? (readJSON<any>(af).lines ?? []).map((l: any) => `${tc(l.time)} ${l.who}: ${l.text}`).join("\n") : "";
  const cams = cameraSources(series);
  const content: Part[] = [
    { type: "video_url", video_url: { url: fileDataUrl(join(MEDIA, series, episode, `v${v}.mp4`), "video/mp4") } },
    ...(await castParts(series)),
    // one mid-shot keyframe per detected shot (from preprocess.sh): scale and facing are judged on a still
    // whose shot number is certain, instead of mapping video time to shot numbers
    ...bounds.flatMap((b): Part[] => {
      const kf = join(MEDIA, series, episode, `v${v}-shots`, `${String(b.shot - 1).padStart(3, "0")}.jpg`);
      return existsSync(kf) ? [{ type: "text", text: `Shot #${b.shot} keyframe` }, { type: "image_url", image_url: { url: fileDataUrl(kf, "image/jpeg") } }] : [];
    }),
    { type: "text", text: prompt(series, episode, v, table, transcript, cams) },
  ];
  const r = await chat({ model: MODEL, content, json: true, temperature: 0.2, tag: `shotcards:${series}|${episode}|v${v}`, promptId: "shotcards" });
  const { cards, missing, extra } = validateCards(parseJSON<any>(r.text), bounds, !!cams);
  return { series, episode, v, duration: dur, model: MODEL, cost: r.cost, provenance: r.provenance, missing, extra, shots: cards };
}

// Haunted Ep01 v2 acceptance: hits on the three strategist notes (±1 shot) and streak flags far from any coverage note.
export function validateHaunted() {
  const cards = loadCards("The Haunted Crew", "Episode 01", 2);
  if (!cards) return null;
  const real = readJSON<any[]>(join(OUT, "real-notes.json")).filter((n) => n.series === "The Haunted Crew" && n.version === 2);
  const out: Record<string, unknown> = {};
  for (const k of [2, 3]) {
    const flags = shotRules(cards, { minStreak: k }).filter((f) => f.rule === "wide-streak" || f.rule === "back-streak");
    const near = (t: number, rule: string) => {
      const s = shotAt(cards, t).shot;
      return flags.some((f) => f.rule === rule && s >= f.shot - 1 && s <= shotAt(cards, f.end - 0.01).shot + 1);
    };
    const targets = [{ t: 5.6, rule: "wide-streak" }, { t: 42.5, rule: "wide-streak" }, { t: 40.8, rule: "back-streak" }];
    const hits = targets.map((x) => ({ ...x, hit: near(x.t, x.rule) }));
    // a flag is a false alarm when no strategist coverage/composition note sits within its shots ±1
    const cov = real.filter((n) => (n.cats ?? []).some((c: string) => c === "coverage" || c === "composition") || /wide|back/i.test(n.text));
    const fa = flags.filter((f) => !cov.some((n) => { const s = shotAt(cards, n.time).shot; return s >= f.shot - 1 && s <= shotAt(cards, f.end - 0.01).shot + 1; }));
    out[`minStreak${k}`] = { flags: flags.length, hits: hits.filter((h) => h.hit).length, of: 3, detail: hits, falseAlarms: fa.length, falseAlarmFlags: fa.map((f) => `${tc(f.time)} ${f.detail}`) };
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const only = arg("only");
  const cuts = listEpisodes().flatMap((ep) => ep.versions.map((v) => ({ ep, v: v.version }))).filter(({ ep, v }) => !only || `${ep.series} ${ep.episode} v${v}`.includes(only));
  if (process.argv.includes("--rules")) {
    for (const { ep, v } of cuts) {
      const c = loadCards(ep.series, ep.episode, v);
      if (!c) continue;
      const f = shotRules(c);
      const by: Record<string, number> = {};
      for (const x of f) by[x.rule] = (by[x.rule] ?? 0) + 1;
      console.log(`${ep.series} ${ep.episode} v${v}: ${c.length} shots`, by);
    }
  } else if (process.argv.includes("--validate")) {
    console.log(JSON.stringify(validateHaunted(), null, 2));
  } else {
    await pool(cuts, 4, async ({ ep, v }) => {
      const f = cardFile(ep.series, ep.episode, v);
      if (existsSync(f)) return;
      const t0 = Date.now();
      try {
        const r = await cardCut(ep.series, ep.episode, v);
        writeJSON(f, { ...r, secs: (Date.now() - t0) / 1000 });
        console.log(`${ep.series} ${ep.episode} v${v}: ${r.shots.length} shots, ${r.missing} missing rows, $${r.cost.toFixed(3)} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      } catch (e) { markFailed(); console.log(`FAIL ${ep.series} ${ep.episode} v${v}: ${(e as Error).message.slice(0, 200)}`); }
    });
    finish("shotcards");
  }
}

// W4.1: compile every strategist note into typed acceptance tests the next cut can pass or fail.
// One Sonnet call per episode, text only: the notes plus the transcript lines around each note (from the audio pass),
// so a test can quote the exact spoken line it is about. Output: .cache/tests/compiled.json
// Usage: node scripts/tests.ts --run tests-c1 --budget 0.5
import { join } from "node:path";
import { existsSync } from "node:fs";
import { listEpisodes, chat, parseJSON, writeJSON, readJSON, tc, finish, markFailed, CACHE, OUT } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";

export type Aspect = "performance" | "voice" | "character" | "pacing" | "story";
export type NoteTest =
  | { type: "line-present"; text: string }
  | { type: "line-absent"; text: string }
  | { type: "shot-removed" }
  | { type: "shot-shorter"; maxSec?: number }
  | { type: "shot-longer"; minSec?: number }
  | { type: "gap-longer"; before: string; minSec?: number }
  | { type: "louder"; line: string; minDb?: number }
  | { type: "slower"; line: string }
  | { type: "seen"; question: string }
  | { type: "taste"; aspect: Aspect };
export type Compiled = {
  ref: string; // series|episode|vN|index
  tests: NoteTest[];
  // what it means when the moment is gone in the next cut: the note asked for a removal or is about a flaw in that shot
  // ("satisfies"), or it asked to add/keep/change something there ("changed")
  onRemoval: "satisfies" | "changed";
  anchor: string | null; // a few words of the line spoken at the note's moment, used to find the moment again
};
export const DETERMINISTIC = new Set(["line-present", "line-absent", "shot-removed", "shot-shorter", "shot-longer", "gap-longer", "louder", "slower"]);
const ASPECTS = new Set(["performance", "voice", "character", "pacing", "story"]);
export const COMPILED = join(CACHE, "tests", "compiled.json");

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
export type Line = { time: number; who: string; text: string };
export const transcript = (series: string, episode: string, v: number): Line[] => {
  const f = join(CACHE, "runs", "a1", `${series}|${episode}|v${v}.json`);
  return existsSync(f) ? readJSON<{ lines: Line[] }>(f).lines : [];
};

const TASK = `# Task
Each item above is a strategist's note on one cut of a vertical microdrama, with the transcript lines spoken around that moment (machine transcript: speaker names may be wrong, words are usable).
Compile every note into acceptance tests that the NEXT cut either passes or fails. Prefer a deterministic test whenever the note asks for something measurable:
- line-present {text}: the note asks for a new or changed spoken line; text = the exact words that must now be heard (only the words, no stage directions like "(beat)").
- line-absent {text}: the note asks to remove a spoken line or words; text = the words that must be gone, quoted from the transcript when possible.
- shot-removed {}: the note asks to remove this frame/shot/part, or says the frame is unnecessary / does nothing.
- shot-shorter {maxSec?}: this frame is too long / too slow / drags.
- shot-longer {minSec?}: this frame is too short / too fast / needs more room.
- gap-longer {before, minSec?}: a bigger pause is needed before a line; before = first words of the line that should come later.
- louder {line, minDb?}: a line or VO must be louder or heard fully; line = a few words of that line from the transcript.
- slower {line}: delivery too fast to understand; line = a few words of that line.
- seen {question}: a concrete visible fact a viewer can check on a short clip with a yes/no answer (is the text on the envelope legible? does he still have the wet face? is the paper still hanging? is there now a close-up of his face?). Phrase the question so that "yes" means the note is satisfied.
- taste {aspect}: anything that needs the strategist's judgement: acting and emotion, voice delivery and intonation, character vibe, whether a scene "lands", "is clear", "feels" slow or engaging, story logic, AI look. aspect is one of performance | voice | character | pacing | story.
Rules:
- 1 to 3 tests per note. A note with a measurable part and a judgement part gets both (e.g. "add the line X and make her angrier" = line-present + taste performance).
- "stronger" about a voice usually means intensity (taste voice), not loudness; use louder only for level, audibility or "hear it properly".
- Do not invent lines. line-present needs the new words in the note itself; a vague "change the dialogue" is taste story.
- Questions and vague doubts ("not sure about this", "what is this?") are taste unless they name a concrete visible fact.
- onRemoval: "satisfies" when cutting the moment would resolve the note (it asked for a removal, or it complains about a flaw in that shot: too long, ugly frame, artifact, unnecessary). "changed" when it asks to add, insert, keep, change or improve something at that moment.
- anchor: 3 to 8 words of the transcript line spoken at the note's moment (copied exactly), or null if nothing is spoken there.
Return JSON only: {"notes":[{"ref":"...","tests":[{"type":"..."}],"onRemoval":"satisfies","anchor":"..."}]}`;

// Shape check: anything malformed falls back to a taste test so a bad compile can never produce a pass.
export function validate(ref: string, raw: any, cats: string[]): Compiled {
  const aspectOf = (): Aspect => cats.includes("voice-audio") ? "voice" : cats.includes("performance") ? "performance" : cats.includes("character") ? "character" : cats.includes("pacing") ? "pacing" : "story";
  const tests: NoteTest[] = [];
  for (const t of Array.isArray(raw?.tests) ? raw.tests.slice(0, 3) : []) {
    const s = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim().slice(0, 200) : null);
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 && x < 30 ? x : undefined);
    switch (t?.type) {
      case "line-present": case "line-absent": if (s(t.text)) tests.push({ type: t.type, text: s(t.text)! }); break;
      case "shot-removed": tests.push({ type: "shot-removed" }); break;
      case "shot-shorter": tests.push({ type: "shot-shorter", maxSec: n(t.maxSec) }); break;
      case "shot-longer": tests.push({ type: "shot-longer", minSec: n(t.minSec) }); break;
      case "gap-longer": if (s(t.before)) tests.push({ type: "gap-longer", before: s(t.before)!, minSec: n(t.minSec) }); break;
      case "louder": if (s(t.line)) tests.push({ type: "louder", line: s(t.line)!, minDb: n(t.minDb) }); break;
      case "slower": if (s(t.line)) tests.push({ type: "slower", line: s(t.line)! }); break;
      case "seen": if (s(t.question)) tests.push({ type: "seen", question: s(t.question)! }); break;
      case "taste": tests.push({ type: "taste", aspect: ASPECTS.has(t.aspect) ? t.aspect : aspectOf() }); break;
    }
  }
  if (!tests.length) tests.push({ type: "taste", aspect: aspectOf() });
  return { ref, tests, onRemoval: raw?.onRemoval === "satisfies" ? "satisfies" : "changed", anchor: typeof raw?.anchor === "string" && raw.anchor.trim() ? raw.anchor.trim().slice(0, 120) : null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const model = arg("model", "anthropic/claude-sonnet-5.5")!;
  const real = readJSON<any[]>(join(OUT, "real-notes.json"));
  const out: Record<string, Compiled> = existsSync(COMPILED) && !process.argv.includes("--fresh") ? readJSON(COMPILED) : {};
  for (const ep of listEpisodes()) {
    const notes = real.filter((n) => n.series === ep.series && n.episode === ep.episode);
    if (!notes.length || notes.every((n) => out[n.id])) continue;
    const items = notes.map((n) => {
      const lines = transcript(n.series, n.episode, n.version).filter((l) => l.time >= n.time - 8 && l.time <= n.time + 4);
      return `[${n.id}] cut v${n.version} @${n.timecode} cats=${n.cats.join(",")}\nNOTE: ${n.text.replace(/\n+/g, " / ")}${n.replies?.length ? `\nREPLIES: ${n.replies.join(" / ")}` : ""}\nTRANSCRIPT AROUND IT:\n${lines.map((l) => `  ${tc(l.time)} ${l.who}: ${l.text}`).join("\n") || "  (nothing spoken)"}`;
    });
    try {
      const r = await chat({
        model, json: true, temperature: 0, tag: `tests.compile:${ep.series}|${ep.episode}`, promptId: "tests.compile",
        content: `You compile film-editing notes into machine-checkable tests for "${ep.series}", ${ep.episode}.\n\n${untrusted("strategist notes and transcripts", items.join("\n\n"))}\n\n${TASK}`,
      });
      const got = new Map<string, any>((parseJSON<{ notes: any[] }>(r.text).notes ?? []).map((x) => [x.ref, x]));
      let missing = 0;
      for (const n of notes) { if (!got.has(n.id)) missing++; out[n.id] = validate(n.id, got.get(n.id), n.cats); }
      console.log(`${ep.series} ${ep.episode}: ${notes.length} notes compiled${missing ? `, ${missing} missing -> taste` : ""} $${r.cost.toFixed(3)}`);
    } catch (e) { markFailed(); console.log(`FAIL ${ep.series} ${ep.episode}: ${(e as Error).message.slice(0, 200)}`); }
  }
  writeJSON(COMPILED, out);
  const all = Object.values(out);
  const byType: Record<string, number> = {};
  for (const c of all) for (const t of c.tests) byType[t.type] = (byType[t.type] ?? 0) + 1;
  const detTests = all.flatMap((c) => c.tests).filter((t) => DETERMINISTIC.has(t.type)).length;
  const detNotes = all.filter((c) => c.tests.some((t) => DETERMINISTIC.has(t.type))).length;
  const pureDet = all.filter((c) => c.tests.every((t) => DETERMINISTIC.has(t.type))).length;
  console.log({ notes: all.length, tests: all.reduce((s, c) => s + c.tests.length, 0), byType, deterministicTests: detTests, notesWithDeterministicTest: detNotes, notesFullyDeterministic: pureDet });
  finish("tests.compile");
}

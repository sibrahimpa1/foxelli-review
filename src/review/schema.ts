// One schema module for everything that crosses a boundary: model output, the review result, the API.
// Model output schemas are strict JSON schemas generated from these Zod objects (no free-text parsing).
import { z } from "zod";

// Fine-grained kinds the views write (they match the house guide); code maps them to the brief's categories.
export const KINDS = [
  "clarity", "pacing", "dead-frame", "coverage", "composition", "continuity", "character",
  "performance", "voice-audio", "dialogue", "ai-artifact", "on-screen-text", "story-beat",
] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_HELP: Record<Kind, string> = {
  clarity: "the viewer cannot tell what is happening, who this is, where we are, or what a line refers to",
  pacing: "a shot or scene is too long, too slow, too fast, or does not land",
  "dead-frame": "a shot that does nothing for the story and should be cut",
  coverage: "missing or wrong shot choice: needs a close-up, insert, reaction, POV; too many wides or backs",
  composition: "framing inside a shot: subject too far, nothing centred, confusing angle",
  continuity: "props, location, lighting, time of day, wardrobe or emotion jump between shots",
  character: "a character's face, hair, outfit or age changes from one shot to the next",
  performance: "facial emotion, body language or acting does not match the line or the moment",
  "voice-audio": "wrong or missing voice, robotic delivery, volume jump, abrupt sound cut, line hard to hear",
  dialogue: "a line should be rewritten, added, moved or removed",
  "ai-artifact": "distorted hands or faces, warped objects, morphing, rendering glitch, lip-sync off",
  "on-screen-text": "on-screen text or a written prop is illegible, misspelled or too fast",
  "story-beat": "weak opening hook, missing or illogical beat, slow stretch, a cliffhanger that does not land",
};

// The brief's categories (its list is "examples, not complete"; Editing and Performance cover the rest of what strategists write).
export const CATEGORIES = ["Character consistency", "Continuity", "Visual defects", "Audio", "Story", "Editing", "Performance"] as const;
export type Category = (typeof CATEGORIES)[number];

export const KIND_TO_CATEGORY: Record<Kind, Category> = {
  character: "Character consistency",
  continuity: "Continuity",
  "ai-artifact": "Visual defects",
  "on-screen-text": "Visual defects",
  "voice-audio": "Audio",
  clarity: "Story",
  "story-beat": "Story",
  dialogue: "Story",
  pacing: "Editing",
  "dead-frame": "Editing",
  coverage: "Editing",
  composition: "Editing",
  performance: "Performance",
};

export const SEVERITIES = ["critical", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];

// What every picture or sound view returns. Kept terse: output tokens are most of the cost.
export const ViewNote = z.strictObject({
  t: z.number().describe("seconds from the start of the episode, read from the timecode bar above the picture"),
  kind: z.enum(KINDS),
  severity: z.enum(SEVERITIES),
  text: z.string().describe("one sentence, at most 35 words"),
  fix: z.string().describe("the obvious fix in at most 10 words, or an empty string"),
});
export type ViewNote = z.infer<typeof ViewNote>;
export const ViewOutput = z.strictObject({ notes: z.array(ViewNote) });

// The shot-by-shot view answers for every shot in its list, so it cannot skip shots it did not think about.
export const ShotVerdict = z.strictObject({
  shot: z.number().describe("the shot number from the list"),
  fails: z.boolean().describe("true when the shot fails a test"),
  t: z.number().describe("seconds from the start of the episode where the problem shows; the shot start when it does not fail"),
  kind: z.enum(KINDS),
  severity: z.enum(SEVERITIES),
  text: z.string().describe("one sentence, at most 35 words; empty when the shot does not fail"),
  fix: z.string().describe("the obvious fix in at most 10 words, or an empty string"),
});
export const ShotsOutput = z.strictObject({ shots: z.array(ShotVerdict), extra: z.array(ViewNote).describe("notes on missing beats or the ending that belong to no single shot") });

// The ledger: a factual record of every shot (who is in it and how they look, place, light, key props), written per
// piece and compared across the whole episode, so a change between pieces is caught too.
export const LedgerOutput = z.strictObject({ shots: z.array(z.strictObject({
  shot: z.number(), t: z.number().describe("seconds from the start of the episode, mid-shot"),
  place: z.string().describe("the location in a few words"),
  light: z.string().describe("time of day and lighting in a few words"),
  people: z.array(z.strictObject({
    who: z.string().describe("the name spoken or shown on screen; otherwise the same short label every time you see this person"),
    look: z.string().describe("face, hair (colour, length, style), apparent age, skin marks, make-up, injuries"),
    outfit: z.string().describe("clothes, colours and accessories"),
  })),
  props: z.string().describe("objects that matter in the scene and where they are, or an empty string"),
})) });

// The combine step: notes that sit in the same shot become one sentence naming the one or two problems that matter.
export const CombineOutput = z.strictObject({ shots: z.array(z.strictObject({
  shot: z.number().describe("the shot number from the list"),
  main: z.string().describe("the id of the note whose problem matters most"),
  text: z.string().describe("one sentence, at most 30 words"),
  fix: z.string().describe("the obvious fix in at most 10 words, or an empty string"),
})) });

export const VerifyOutput = z.strictObject({ verdicts: z.array(z.strictObject({
  id: z.string().describe("the note id from the list"),
  real: z.boolean().describe("true when the problem is visible or audible at that moment and a strategist would ask for a change"),
  reason: z.string().describe("at most 15 words"),
})) });

export const AudioLine = z.strictObject({ t: z.number(), who: z.string(), text: z.string() });
export const AudioOutput = z.strictObject({ lines: z.array(AudioLine), notes: z.array(ViewNote) });
export type AudioLine = z.infer<typeof AudioLine>;

// Where a note came from: a model view or a deterministic detector.
export const SOURCES = ["watch", "shots", "voice", "dialogue", "visual", "audio", "slowed", "detector"] as const;
export type Source = (typeof SOURCES)[number];

// The final note, in the brief's format plus the evidence a strategist needs to check it.
// The editor's answer: the review written from the merged candidates. Code applies it (src/review/edit.ts).
const EditNote = z.strictObject({
  main: z.string().describe("the id of the candidate at whose moment this note is placed"),
  ids: z.array(z.string()).describe("every candidate id this note replaces, main included"),
  severity: z.enum(SEVERITIES),
  text: z.string().describe("one sentence, at most 25 words"),
  fix: z.string().describe("what to change, at most 12 words"),
});
export const EditOutput = z.strictObject({
  notes: z.array(EditNote).describe("the review, the most important note first"),
  smaller: z.array(EditNote).describe("the second list: true, distinct problems that did not make the review"),
  notThere: z.array(z.string()).describe("ids of the candidates you could not see or hear in the video, or that misread the scene"),
});
export type EditOutput = z.infer<typeof EditOutput>;

// The observer: a neutral description of a part of the episode, written without seeing any note.
export const ObserveOutput = z.strictObject({
  lines: z.array(z.strictObject({ t: z.number(), who: z.string(), words: z.string(), delivery: z.string().describe("emotion, force and pace in a few words"), audible: z.string().describe("clear, hard to hear or inaudible"), mouth: z.string().describe("moves with the words, does not match, or not visible") })),
  sound: z.string().describe("music, effects and silence, and how loud the voices are against them"),
  shots: z.array(z.strictObject({ from: z.number(), to: z.number(), what: z.string(), cut: z.string().describe("how this shot follows from the one before") })),
  odd: z.array(z.strictObject({ t: z.number(), what: z.string() })),
});
export type ObserveOutput = z.infer<typeof ObserveOutput>;
export const WholeOutput = z.strictObject({
  beats: z.array(z.strictObject({ from: z.number(), to: z.number(), where: z.string(), what: z.string() })),
  props: z.array(z.strictObject({ what: z.string(), firstSeen: z.number(), note: z.string() })),
  setups: z.array(z.strictObject({ at: z.number(), setup: z.string(), paidOff: z.string().describe("where and how it pays off, or 'not in this episode'") })),
});
export type WholeOutput = z.infer<typeof WholeOutput>;
// The check: every note against the observers' descriptions, claim by claim.
export const CheckOutput = z.strictObject({ notes: z.array(z.strictObject({
  id: z.string(),
  claims: z.array(z.strictObject({ claim: z.string(), status: z.enum(["shown", "silent", "opposite"]), quote: z.string().describe("the observer's words, at most 15 words, or empty") })),
  verdict: z.enum(["confirmed", "partly", "contradicted"]),
  text: z.string().describe("for partly: the note without the contradicted claim; else empty"),
})) });
export type CheckOutput = z.infer<typeof CheckOutput>;

export type Note = {
  id: string;
  t: number; // seconds
  timecode: string; // m:ss.s
  category: Category;
  kind: Kind;
  severity: Severity;
  text: string; // one sentence
  fix: string;
  sources: Source[];
  why: string; // at most 6 words: what made the system flag it
  evidence?: { frames: number[]; box?: "upper" | "lower" }; // times to draw from the user's own file
  also?: { t: number; timecode: string }[]; // later moments with the same problem, folded into this note
  replaces?: string[]; // an edited note: the ids of the candidates it was written from, its own first
  rank?: number; // an edited note: its place in the editor's order of importance, from 1
  // why a candidate is not in the review: the editor folded it into another note, did not find it in the video,
  // or found it too small to act on; "unconfirmed" is a measurement or log entry no pass confirmed
  // "smaller" is a note the editor wrote for its second list: true and distinct, not important enough for the review
  // "contradicted": the blind check found the opposite of the note's main claim in the observers' descriptions
  left?: "smaller" | "contradicted" | "repeat" | "not-there" | "not-worth-it" | "unconfirmed";
  check?: string; // the observer's words that decided the check, for a note it removed or amended
  was?: string; // the note's text before the check took a contradicted claim out of it
};

export type Signals = {
  duration: number;
  shots: number[]; // cut times
  loudness: { t: number; lufs: number }[]; // momentary loudness, ~0.5 s steps
  silences: { start: number; end: number }[];
  freezes: { start: number; end: number }[];
  blacks: { start: number; end: number }[];
  glitchWindows: { start: number; end: number; score: number }[];
};

export type TraceRow = {
  reviewId: string;
  step: string;
  model: string;
  promptId: string;
  promptHash: string;
  inTokens: number;
  outTokens: number;
  reasoningTokens: number;
  costUsd: number;
  ms: number;
  cacheHit: boolean;
  ok: boolean;
  error?: string;
};

export type ViewStatus = { name: string; ok: boolean; ms: number; costUsd: number; notes: number; error?: string };

export type ReviewResult = {
  id: string; // sha256 of the uploaded bytes
  name?: string; // the uploaded file's name, for the list of reviews
  version: string; // pipeline version
  createdAt: string;
  file: { duration: number; width: number; height: number; bytes: number };
  notes: Note[]; // the review: what is scored
  more: Note[]; // lower-confidence notes, kept out of the review and the export
  views: ViewStatus[];
  partial: string[]; // views that failed
  signals: Signals;
  counts: { shots: number; dialogueLines: number; volumeJumps: number; glitchWindows: number };
  costUsd: number;
  ms: number;
  trace: TraceRow[];
  verify?: { id: string; real: boolean; reason: string }[]; // second-round verdicts, when the verify step ran
  edit?: { candidates: number; ok: boolean; error?: string }; // the editor step: how many notes it started from
  check?: { ok: boolean; checked: number; contradicted: number; amended: number; observers: number; error?: string }; // the blind check
};

// One row in the list of reviews: small enough to load 60 at once.
export type ReviewSummary = {
  id: string; name: string; createdAt: string; version: string;
  duration: number; shots: number; notes: number; critical: number;
  categories: Record<string, number>; costUsd: number; ms: number; partial: boolean;
};
export const summarize = (r: ReviewResult): ReviewSummary => ({
  id: r.id, name: r.name || "Untitled episode", createdAt: r.createdAt, version: r.version,
  duration: r.file.duration, shots: r.counts.shots, notes: r.notes.length, critical: r.notes.filter((n) => n.severity === "critical").length,
  categories: r.notes.reduce<Record<string, number>>((a, n) => ({ ...a, [n.category]: (a[n.category] ?? 0) + 1 }), {}),
  costUsd: r.costUsd, ms: r.ms, partial: r.partial.length > 0,
});

// No model pass answered, so there is nothing to show or store as a review: say whose side it is on and what to do.
// A run with no model key (local, detectors only) is not an outage and keeps its result.
export function modelOutage(r: { views: ViewStatus[] }): string | null {
  if (!r.views.length || r.views.some((v) => v.ok)) return null;
  const why = r.views.find((v) => v.error)?.error ?? "";
  if (why.includes("no model key")) return null;
  const code = why.match(/HTTP (\d{3})/)?.[1];
  if (why.includes("out of model credit")) return "The review could not run: the model account is out of credit. Nothing was reviewed. Please tell the owner of this workspace.";
  if (code === "429" || code?.startsWith("5") || /fetch failed|network|socket|ECONN|terminated/i.test(why))
    return `The model provider is not answering right now${code ? ` (HTTP ${code} on every pass, after several tries)` : ""}, so nothing was reviewed. This is an outage on the provider's side and usually passes within minutes: try again shortly.`;
  return `No model pass finished (${why.replace(/^[^:]+: /, "").slice(0, 120) || "no reason given"}), so nothing was reviewed. Try again.`;
}

export type Progress =
  | { type: "stage"; stage: string; detail?: string }
  | { type: "view"; view: ViewStatus }
  | { type: "result"; result: ReviewResult }
  | { type: "error"; message: string }
  | { type: "heartbeat" };

export const tc = (t: number) => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
};

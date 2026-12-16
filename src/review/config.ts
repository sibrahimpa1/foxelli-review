// Every model, parameter and limit in one table, each with the reason it is set that way.
// Values can be overridden by environment variables so the eval can run ablations without code edits.
const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
const str = <T extends string>(k: string, d: T) => (process.env[k] as T | undefined) ?? d;

export const PIPELINE_VERSION = "v4.2";

export type Reasoning = "low" | "medium" | "high";
export type StepConfig = { model: string; temperature: number; maxTokens: number; reasoning: Reasoning; timeoutMs: number; why: string };

const VIDEO_MODEL = str("REVIEW_VIDEO_MODEL", "google/gemini-4-hydrogen");
// Offered to the router from the third try of a call that keeps getting 429 / 5xx. With zero data retention on, one
// provider route serves the video model, so the router has nothing else to fall back to. Neon found the same share
// of strategist notes on our cuts at twice the price, and it is paid only when used. Empty turns it off.
export const FALLBACK_MODEL = str<string>("REVIEW_FALLBACK_MODEL", "google/gemini-4-neon");
// Medium for the views that judge (watch, shot-by-shot, voice): on the test cut the shot view went from 29% to 34-37%
// of strategist notes. Factual steps (transcript, ledger, slowed windows) stay on low.
const REASONING = str<Reasoning>("REVIEW_REASONING", "medium");
// Picture views wait for the audio transcript and get the whole episode's dialogue, so a 55 s part knows who is who.
export const TRANSCRIPT_CONTEXT = str<string>("REVIEW_TRANSCRIPT", "off") === "on";

// Which picture views run on every piece. voice and visual are specialists: one job each, so the general views'
// weakest categories (voice, acting, AI glitches, character drift) get a pass of their own.
// The blind check: observers describe each piece without seeing the notes, then every note is compared with what
// they saw and heard. Two different models, so a note is removed only when one says the opposite and the other
// does not support the note.
export const CHECK = str("REVIEW_CHECK", "on") === "on";
export const OBSERVERS = str<string>("REVIEW_OBSERVERS", `${VIDEO_MODEL},google/gemini-4-neon`).split(",").filter(Boolean);
export const VIEWS = str<string>("REVIEW_VIEWS", "watch,shots,shots2,voice,dialogue").split(",").filter(Boolean) as ("watch" | "shots" | "shots2" | "voice" | "visual" | "dialogue")[];

// Second round, per piece: "gap" sees the notes already written and looks only for what they miss; "verify" gives
// every kept note a real/not-real verdict ("report" records it, "filter" moves rejected notes to "more").
export const GAP = str<string>("REVIEW_GAP", "off") === "on";
export const VERIFY = str<string>("REVIEW_VERIFY", "off") as "off" | "report" | "filter";
// Notes on story, editing and performance inside one shot become one note (strategists write one note per shot).
export const COMBINE = str<string>("REVIEW_COMBINE", "off") === "on";
export const LEDGER = str<string>("REVIEW_LEDGER", "on") === "on";
// The last step: an editor sees the whole episode and every merged note, and writes the review that is shown.
export const EDIT = str<string>("REVIEW_EDIT", "on") === "on";
export const EDIT_VIDEO = str<string>("REVIEW_EDIT_VIDEO", "on") === "on";

export const STEPS: Record<"watch" | "shots" | "shots2" | "voice" | "visual" | "dialogue" | "gap" | "verify" | "ledger" | "compare" | "combine" | "edit" | "audio" | "slowed" | "observe" | "whole" | "check", StepConfig> = {
  watch: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 12000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Hydrogen: same recall as Neon on our cuts (18.2% vs 19.6%, inside judge noise) at half the price. Low reasoning: about 60% of a pass's cost was hidden reasoning.",
  },
  shots: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 14000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Best single pass (20.3%) and the least front-loaded; a different prompt on the same model gives the diversity, not a second model.",
  },
  shots2: {
    model: str("REVIEW_SHOTS2_MODEL", VIDEO_MODEL), temperature: 0.8, maxTokens: 14000, reasoning: REASONING, timeoutMs: 150_000,
    why: "A second, independent shot-by-shot pass at a higher temperature: the shot view finds the most notes, and two samples of it overlap only in part.",
  },
  ledger: {
    model: VIDEO_MODEL, temperature: 0.1, maxTokens: 14000, reasoning: "low", timeoutMs: 150_000,
    why: "Writes down who is in every shot and how they look, the place, the light and the props, with no judgement.",
  },
  compare: {
    model: VIDEO_MODEL, temperature: 0.1, maxTokens: 8000, reasoning: REASONING, timeoutMs: 90_000,
    why: "Text only: reads the whole episode's ledger and flags a look, outfit, place, light or prop that changes with no story reason. Sees across pieces, which no picture view can.",
  },
  combine: {
    model: VIDEO_MODEL, temperature: 0.1, maxTokens: 8000, reasoning: "low", timeoutMs: 90_000,
    why: "Text only: rewrites several notes on one shot as one sentence. No new judgement, so low reasoning.",
  },
  edit: {
    model: str("REVIEW_EDIT_MODEL", VIDEO_MODEL), temperature: 0.1, maxTokens: num("REVIEW_EDIT_MAX_TOKENS", 14_000), reasoning: str<Reasoning>("REVIEW_EDIT_REASONING", "low"), timeoutMs: 120_000,
    why: "The editor: watches the whole episode with every candidate note in hand, keeps one note per problem that is really there, words it, and sorts it into the review or the second list. Two lists of up to 24 notes with its reasoning ran into an 8,000-token limit on 2 of 12 cuts, hence 14,000.",
  },
  observe: {
    model: VIDEO_MODEL, temperature: 0, maxTokens: 8000, reasoning: "low", timeoutMs: 150_000,
    why: "The observer: describes one piece with sound (every line and how it is said, every shot, anything odd) without seeing a note. The model is set per observer.",
  },
  whole: {
    model: VIDEO_MODEL, temperature: 0, maxTokens: 6000, reasoning: "low", timeoutMs: 120_000,
    why: "A neutral summary of the whole episode: beats, props, setups and where they pay off. Story notes are checked against it.",
  },
  check: {
    model: VIDEO_MODEL, temperature: 0, maxTokens: 8000, reasoning: "low", timeoutMs: 90_000,
    why: "Text only: compares each note of one piece with the observers' descriptions, claim by claim.",
  },
  gap: {
    model: str("REVIEW_GAP_MODEL", VIDEO_MODEL), temperature: 0.5, maxTokens: 12000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Second look with the first round's notes in hand: asks only for problems none of them names.",
  },
  verify: {
    model: str("REVIEW_VERIFY_MODEL", VIDEO_MODEL), temperature: 0.1, maxTokens: 12000, reasoning: "low", timeoutMs: 150_000,
    why: "Another pass judges each kept note against the picture: is the problem really there and would a strategist act on it?",
  },
  voice: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 5000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Specialist: delivery, emotion, pauses and lip sync only. The general views found 6% of strategist voice and acting notes.",
  },
  dialogue: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 8000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Specialist: the words only, read from the transcript against the picture. The other passes found 5 of the 21 strategist notes on dialogue.",
  },
  visual: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 12000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Specialist: AI glitches, character drift and continuity only. The general views found none of the strategist AI-artifact or character notes.",
  },
  audio: {
    model: VIDEO_MODEL, temperature: 0.2, maxTokens: 5000, reasoning: "low", timeoutMs: 120_000,
    why: "Transcript with speakers, and notes on delivery and mix heard without the picture.",
  },
  slowed: {
    model: VIDEO_MODEL, temperature: 0.2, maxTokens: 3000, reasoning: "low", timeoutMs: 120_000,
    why: "Glitch windows played at quarter speed: the model samples about one frame per second, so a 3-frame warp is otherwise never in its input.",
  },
};

export const LIMITS = {
  maxBytes: num("REVIEW_MAX_BYTES", 400 * 1024 * 1024), // brief: episodes of 1-2 minutes; examples are 44-104 MB
  maxSeconds: num("REVIEW_MAX_SECONDS", 360),
  minSeconds: 2,
  maxPixels: 3840 * 2160,
  codecs: ["h264", "hevc", "vp9", "av1", "prores", "mpeg4"],
  maxCalls: num("REVIEW_MAX_CALLS", 60), // a fixed workflow: 5 calls per 55 s piece plus 3; no loop can run past this
  maxCostUsd: num("REVIEW_MAX_COST_USD", 5), // reserved before each call, not checked after; a 2.5 min episode costs about $1.30
  // Vercel Hobby caps a function at 300 s: stop at 270 s and return what has arrived (Pro allows 800 s)
  deadlineMs: num("REVIEW_DEADLINE_MS", 600_000),
  // 429 / 5xx / network only, never after a timeout. Waits double from retryBaseMs up to 30 s: 2, 4, 8, 16, 30 s,
  // so a call rides out a provider outage of about a minute. One retry 2 s later did not: on 2026-12-15 every
  // call of a review got HTTP 502 twice within 5 s and the review came back empty.
  attempts: num("REVIEW_ATTEMPTS", 6),
  retryBaseMs: num("REVIEW_RETRY_BASE_MS", 2000),
};

export const SHAPE = {
  secondsPerNote: num("REVIEW_SECONDS_PER_NOTE", 1), // a safety ceiling only: tighter ceilings (2.5 s, 5 s) cut found issues as fast as they cut notes
  chunkSeconds: num("REVIEW_CHUNK_SECONDS", 55), // recall falls to 17-28% in the middle of whole-episode passes
  chunkOverlap: 5,
  chunked: str("REVIEW_CHUNKED", "1") === "1",
  clampMax: 1.5, // AI notes land a median 1.7 s before the strategist's; move them into the shot, never past it
  criticalShare: 0.2, // strategists mark ~10% "must"; severity carries no ranking signal, so it is capped
  slowedWindows: 6,
  // The editor's ceiling, not its target: one note per 6 s, between 10 and 24. On the tuning cuts it stopped at 15-18
  // of its own accord; a ceiling of one per 10 s cut it off at 9 on the roughest cut and lost half its matches.
  editSecondsPerNote: num("REVIEW_EDIT_SECONDS_PER_NOTE", 6),
  editMin: 10,
  // The same ceiling holds for the editor's second list of smaller notes. A shorter review (its first 8 to 12 notes)
  // was measured and dropped: those matched a strategist note no more often than the rest (14% against 16%).
  editMax: num("REVIEW_EDIT_MAX", 24),
  editCriticalShare: 0.25,
  proxyWidth: 360,
  barHeight: 44,
};

// Gemini prices fitted from our ledger (USD per million tokens) for the budget reservation.
export const PRICES: Record<string, { in: number; out: number }> = {
  "google/gemini-4-hydrogen": { in: 1.5, out: 7.44 },
  "google/gemini-4-neon": { in: 3, out: 15 },
  "google/gemini-4-carbon": { in: 4, out: 20 },
  "google/gemini-3.1-pro-preview": { in: 2, out: 12 },
  "anthropic/claude-sonnet-5.5": { in: 2, out: 10 },
};
export const VIDEO_TOKENS_PER_SECOND = 90; // measured 60-90 incl. sound; the high end for reservations

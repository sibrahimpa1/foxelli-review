// Every model, parameter and limit in one table, each with the reason it is set that way.
// Values can be overridden by environment variables so the eval can run ablations without code edits.
const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
const str = <T extends string>(k: string, d: T) => (process.env[k] as T | undefined) ?? d;

export const PIPELINE_VERSION = "v3.1";

export type Reasoning = "low" | "medium" | "high";
export type StepConfig = { model: string; temperature: number; maxTokens: number; reasoning: Reasoning; timeoutMs: number; why: string };

const VIDEO_MODEL = str("REVIEW_VIDEO_MODEL", "google/gemini-4-hydrogen");
const REASONING = str<Reasoning>("REVIEW_REASONING", "low");
// Picture views wait for the audio transcript and get the whole episode's dialogue, so a 55 s part knows who is who.
export const TRANSCRIPT_CONTEXT = str<string>("REVIEW_TRANSCRIPT", "off") === "on";

export const STEPS: Record<"watch" | "shots" | "audio" | "slowed", StepConfig> = {
  watch: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 6000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Hydrogen: same recall as Neon on our cuts (18.2% vs 19.6%, inside judge noise) at half the price. Low reasoning: about 60% of a pass's cost was hidden reasoning.",
  },
  shots: {
    model: VIDEO_MODEL, temperature: 0.3, maxTokens: 6000, reasoning: REASONING, timeoutMs: 150_000,
    why: "Best single pass (20.3%) and the least front-loaded; a different prompt on the same model gives the diversity, not a second model.",
  },
  audio: {
    model: VIDEO_MODEL, temperature: 0.2, maxTokens: 5000, reasoning: REASONING, timeoutMs: 120_000,
    why: "Transcript with speakers for the other steps. Its own notes are the least reliable source (6% matched), so they only reach the review when a measurement or a picture view backs them.",
  },
  slowed: {
    model: VIDEO_MODEL, temperature: 0.2, maxTokens: 3000, reasoning: REASONING, timeoutMs: 120_000,
    why: "Glitch windows played at quarter speed: the model samples about one frame per second, so a 3-frame warp is otherwise never in its input.",
  },
};

export const LIMITS = {
  maxBytes: num("REVIEW_MAX_BYTES", 400 * 1024 * 1024), // brief: episodes of 1-2 minutes; examples are 44-104 MB
  maxSeconds: num("REVIEW_MAX_SECONDS", 360),
  minSeconds: 2,
  maxPixels: 3840 * 2160,
  codecs: ["h264", "hevc", "vp9", "av1", "prores", "mpeg4"],
  maxCalls: num("REVIEW_MAX_CALLS", 24), // a fixed workflow: no loop can run past this
  maxCostUsd: num("REVIEW_MAX_COST_USD", 0.8), // reserved before each call, not checked after
  // Vercel Hobby caps a function at 300 s: stop at 270 s and return what has arrived (Pro allows 800 s)
  deadlineMs: num("REVIEW_DEADLINE_MS", 270_000),
  attempts: 2, // one retry, on 429 / 5xx / network only, never after a timeout
};

export const SHAPE = {
  secondsPerNote: num("REVIEW_SECONDS_PER_NOTE", 5), // ceiling: ~30 notes for 2.5 min; every score model on our labels peaks at 25-30
  chunkSeconds: num("REVIEW_CHUNK_SECONDS", 55), // recall falls to 17-28% in the middle of whole-episode passes
  chunkOverlap: 5,
  chunked: str("REVIEW_CHUNKED", "1") === "1",
  clampMax: 1.5, // AI notes land a median 1.7 s before the strategist's; move them into the shot, never past it
  criticalShare: 0.2, // strategists mark ~10% "must"; severity carries no ranking signal, so it is capped
  slowedWindows: 6,
  proxyWidth: 360,
  barHeight: 44,
};

// Gemini prices fitted from our ledger (USD per million tokens) for the budget reservation.
export const PRICES: Record<string, { in: number; out: number }> = {
  "google/gemini-4-hydrogen": { in: 1.5, out: 7.44 },
  "google/gemini-4-neon": { in: 3, out: 15 },
  "anthropic/claude-sonnet-5.5": { in: 2, out: 10 },
};
export const VIDEO_TOKENS_PER_SECOND = 90; // measured 60-90 incl. sound; the high end for reservations

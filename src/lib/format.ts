// Pure helpers safe for client components: no data imports here, so the catalog never ships in a client chunk.
export function tc(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

export const CATEGORY_LABEL: Record<string, string> = {
  clarity: "clarity",
  pacing: "pacing",
  "dead-frame": "dead frame",
  coverage: "coverage",
  composition: "composition",
  continuity: "continuity",
  character: "character",
  performance: "performance",
  "voice-audio": "voice and audio",
  dialogue: "dialogue",
  "ai-artifact": "AI look",
  "on-screen-text": "on-screen text",
  "story-beat": "story beat",
};

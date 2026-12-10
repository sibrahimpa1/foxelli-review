import raw from "@/data/catalog.json";

export type Severity = "must" | "should" | "nit";
export type RealNote = { time: number; text: string; cats?: string[]; sev?: Severity; replies?: string[] };
export type AINote = { time: number; end?: number; cats?: string[]; sev?: Severity; text: string; fix?: string; src?: "audio" };
export type CarryItem = {
  i: number;
  newTime: number | null;
  status: string;
  evidence: string;
  pixel?: string;
  cats?: string[];
  final: "open" | "check" | "resolved" | "cut";
  verify?: { verdict: string; why: string };
};
export type Version = {
  v: number;
  src: string;
  duration: number;
  cuts: number[];
  thumbs: string[];
  real: RealNote[];
  ai: { summary: string; notes: AINote[]; model: string; cost: number; secs?: number } | null;
  matches: { h: number; a: number; why?: string }[];
  carry: { from: number; to: number; items: CarryItem[]; notes: { time: number; text: string }[]; coverage: number } | null;
};
export type Episode = { slug: string; series: string; seriesSlug: string; episode: string; versions: Version[] };
export type Series = {
  name: string;
  slug: string;
  logline: string;
  genre: string;
  tone: string;
  characters: { name: string; about: string }[];
  cast: { character: string; src: string }[];
  memory: { fromEpisodes: string[]; rules: { rule: string; kind: string; who?: string; source: string }[] } | null;
};
export type Catalog = { builtAt: string; run: string; series: Series[]; episodes: Episode[]; eval: EvalReport | null };
export type EvalReport = Record<string, unknown>;

export const catalog = raw as unknown as Catalog;

export const findEpisode = (seriesSlug: string, slug: string) =>
  catalog.episodes.find((e) => e.seriesSlug === seriesSlug && e.slug === slug);
export const findSeries = (slug: string) => catalog.series.find((s) => s.slug === slug);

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

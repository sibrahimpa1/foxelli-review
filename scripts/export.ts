// Builds src/data/catalog.json: everything the app shows, precomputed (no model calls in production).
// Usage: node scripts/export.ts --run <review run> [--track <tracking run>] [--memory <memory run>]
import { existsSync, readdirSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { listEpisodes, loadSeries, readJSON, writeJSON, shots, DATA, MEDIA, CACHE, OUT } from "./lib.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
export const slug = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const run = arg("run")!;
const track = arg("track");
const memory = arg("memory");
const real = readJSON<any[]>(join(OUT, "real-notes.json"));

const seriesNames = [...new Set(listEpisodes().map((e) => e.series))];
const series = seriesNames.map((name) => {
  const s = loadSeries(name);
  const castDir = join(MEDIA, name, "cast");
  mkdirSync(castDir, { recursive: true });
  const seen = new Set<string>();
  const cast = s.reference_images.filter((r) => !seen.has(r.character) && seen.add(r.character) && existsSync(join(DATA, name, r.image))).map((r) => {
    const out = join(castDir, `${slug(r.character)}.jpg`);
    if (!existsSync(out)) execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(DATA, name, r.image), "-vf", "scale=240:-2", "-q:v", "5", out]);
    return { character: r.character, src: `/media/${encodeURIComponent(name)}/cast/${slug(r.character)}.jpg` };
  });
  const mem = memory && existsSync(join(CACHE, "memory", memory, `${name}.json`)) ? readJSON<any>(join(CACHE, "memory", memory, `${name}.json`)) : null;
  return {
    name, slug: slug(name), logline: s.bible.logline, genre: s.bible.genre, tone: s.bible.tone,
    characters: s.characters.map((c) => ({ name: c.name, about: c.description.split(/(?<=\.)\s/)[0] })),
    cast, memory: mem,
  };
});

const episodes = listEpisodes().map((ep) => ({
  slug: slug(ep.episode), series: ep.series, seriesSlug: slug(ep.series), episode: ep.episode,
  versions: ep.versions.map((v) => {
    const base = join(MEDIA, ep.series, ep.episode);
    const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(base, `v${v.version}.mp4`)]).toString());
    const cuts = shots(ep.series, ep.episode, v.version);
    const thumbs = readdirSync(join(base, `v${v.version}-shots`)).sort().map((f) => `/media/${encodeURIComponent(ep.series)}/${encodeURIComponent(ep.episode)}/v${v.version}-shots/${f}`);
    const key = `${ep.series}|${ep.episode}|v${v.version}`;
    const aiF = join(CACHE, "runs", run, `${key}.json`);
    const ai = existsSync(aiF) ? readJSON<any>(aiF) : null;
    const mF = join(CACHE, "runs", run, `_match|${key}.json`);
    const matches = existsSync(mF) ? readJSON<{ h: number; a: number }[]>(mF) : [];
    const tF = track ? join(CACHE, "track", track, `${key}.json`) : "";
    return {
      v: v.version,
      src: `/media/${encodeURIComponent(ep.series)}/${encodeURIComponent(ep.episode)}/v${v.version}.mp4`,
      duration, cuts, thumbs,
      real: real.filter((n) => n.series === ep.series && n.episode === ep.episode && n.version === v.version)
        .map((n) => ({ time: n.time, text: n.text, cats: n.cats, sev: n.sev, replies: n.replies })),
      ai: ai ? { summary: ai.summary, notes: ai.notes, model: ai.model, cost: ai.cost, secs: ai.secs } : null,
      matches,
      carry: tF && existsSync(tF) ? readJSON<any>(tF) : null,
    };
  }),
}));

const evalF = join(CACHE, "eval-report.json");
writeJSON(join(OUT, "catalog.json"), {
  builtAt: new Date().toISOString(), run, series, episodes,
  eval: existsSync(evalF) ? readJSON(evalF) : null,
});
console.log(`catalog: ${series.length} series, ${episodes.length} episodes, run ${run}`);

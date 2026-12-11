// AI review of one cut: video + series bible + cast + shot list + house guide (+ optional series memory).
// Usage: node scripts/review.ts --model google/gemini-4-neon --run r1 [--only "Haunted"] [--memory]
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  listEpisodes, loadSeries, chat, parseJSON, writeJSON, readJSON, fileDataUrl, shots, tc, pool,
  DATA, MEDIA, CACHE, OUT, type Part, type Episode,
} from "../../scripts/lib.ts";
import { CATEGORIES } from "../../scripts/style.ts";

export type AINote = { time: number; end?: number; cats: string[]; sev: "must" | "should" | "nit"; text: string; fix?: string };

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };

function castImage(series: string, rel: string, size: "sheet" | "face" | "body" = "sheet"): string {
  const crop = rel.startsWith("/");
  const src = crop ? rel : join(DATA, series, rel);
  // sheet keeps the v1 cache name; crops get a prefix so they never collide with it
  const name = crop ? `${size}_${src.split("/").slice(-2).join("_")}` : rel.replace(/\//g, "_");
  const small = join(CACHE, "cast", series, name);
  // face: 256px on the short side (W5.2 unit check: no face under 200px); sheet and body: 384px wide
  const vf = size === "face" ? "scale='if(gt(iw,ih),-2,256)':'if(gt(iw,ih),256,-2)'" : "scale=384:-2";
  if (!existsSync(small)) {
    execFileSync("mkdir", ["-p", join(CACHE, "cast", series)]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", vf, "-q:v", "4", small]);
  }
  return fileDataUrl(small, "image/jpeg");
}

// W5.2: cast references as face crops (256px) plus one body crop per character, from every sheet, when
// scripts/cast.ts provides castCrops(series). A whole sheet at 384px leaves a face at ~60-80px.
// Falls back to the v1 behaviour (first whole sheet per character, 384px) when cast.ts is missing,
// returns nothing, or --whole-sheets is passed, so earlier runs stay reproducible from the call cache.
export async function castParts(series: string): Promise<Part[]> {
  const s = loadSeries(series);
  const parts: Part[] = [];
  if (!process.argv.includes("--whole-sheets")) {
    try {
      const mod: any = await import("./cast.ts");
      const crops: { character: string; file: string; kind: "face" | "body"; path: string }[] = typeof mod.castCrops === "function" ? await mod.castCrops(series) : [];
      const usable = crops.filter((c) => c.path && existsSync(c.path));
      if (usable.length) {
        const bodyDone = new Set<string>();
        for (const c of usable) {
          if (c.kind === "body") { if (bodyDone.has(c.character)) continue; bodyDone.add(c.character); }
          parts.push({ type: "text", text: `Cast reference: ${c.character} (${c.kind}, from ${c.file})` }, { type: "image_url", image_url: { url: castImage(series, c.path, c.kind) } });
        }
        return parts;
      }
    } catch { /* cast.ts not there yet: whole-sheet fallback */ }
  }
  const seen = new Set<string>();
  for (const ri of s.reference_images) {
    if (seen.has(ri.character) || !existsSync(join(DATA, series, ri.image))) continue;
    seen.add(ri.character);
    parts.push({ type: "text", text: `Cast reference: ${ri.character}` }, { type: "image_url", image_url: { url: castImage(series, ri.image) } });
  }
  return parts;
}

export function shotTable(series: string, episode: string, v: number): string {
  const b = shots(series, episode, v);
  const dur = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(MEDIA, series, episode, `v${v}.mp4`)]).toString());
  const edges = [0, ...b, dur];
  return edges.slice(0, -1).map((s, i) => `#${i + 1} ${tc(s)}-${tc(edges[i + 1])} (${(edges[i + 1] - s).toFixed(1)}s)`).join("\n") + `\nduration ${tc(dur)}`;
}

const WATCH_TASK = `# Task
Watch the whole cut. For every moment that would make a strategist stop the video, write one note at the start time of the problem shot. Cover all categories: ${Object.keys(CATEGORIES).join(", ")}.
- Aim for the density their strategists use on a first cut: roughly one note per 4-6 seconds of problems, fewer on a clean cut. Quality over quantity: every note must be something a strategist would defend.`;

const SHOT_TASK = `# Task
Review the cut shot by shot, in order, the way a strategist scrubs a rough cut. For EACH shot in the shot list, run these tests:
1. Can a viewer with no context tell who this is, where we are and what is happening? Is the character introduced (face seen) before their name card?
2. Does the shot do a job? If removing it loses nothing, it is a dead frame.
3. Is it the right shot: close-up vs wide (too many wides or backs in a row?), whose camera/POV is this, is anything in the centre of the frame, is the angle readable?
4. Does it flow from the previous shot: continuity of place, props, emotion; is the cut too abrupt, is the shot too short to land or too long?
5. Does the picture show what the line or VO is saying at that moment?
6. Acting and voice for the line in this shot: right emotion and intensity, natural delivery, audible?
7. Does it look AI-generated or physically wrong?
Write a note for every shot that fails a test, one note per problem, at the shot's start (or the exact moment inside it). Then add scene-level notes: missing beats, weak ending, unclear logic.
Rough cuts get many notes: strategists often leave a note on most shots of a first cut. Do not hold back on small clarity or framing problems, but every note must point at something concrete in that shot.`;

export function buildPrompt(o: { series: string; episode: string; v: number; guide: string; memory?: string; prevCutNotes?: string; mode?: "watch" | "shots" }) {
  const s = loadSeries(o.series);
  const bible = Object.entries(s.bible).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  const chars = s.characters.map((c) => `- ${c.name}: ${c.description}`).join("\n");
  return `You are a senior story strategist at a studio that makes vertical 9:16 AI-generated microdramas. An editor uploaded cut v${o.v} of "${o.series}", ${o.episode}. Watch it with sound, like the strategist who will approve or bounce it, and leave timecoded notes the editor can act on.

# Series bible
${bible}

# Characters
${chars}
(Reference images of the cast follow the video, labelled by name. Use them to check the right character is on screen and looks like themselves.)

# Shot list for this cut (detected cuts; use it to anchor timecodes to the exact shot)
${shotTable(o.series, o.episode, o.v)}

# House review guide (how this studio's strategists review)
${o.guide}
${o.memory ? `\n# Series memory (what strategists asked for on earlier episodes of this series; check this cut against it)\n${o.memory}\n` : ""}${o.prevCutNotes ? `\n# Notes already given on the previous cut of this episode (do not repeat ones that are now fixed; do repeat ones still visible)\n${o.prevCutNotes}\n` : ""}
${o.mode === "shots" ? SHOT_TASK : WATCH_TASK}
- Be specific to what is on screen and in the audio: name the character, the object, the line.
- Write like the guide's example notes: short, direct, lowercase is fine, a fix when the fix is obvious, a question when the viewer would be confused.
- Do not praise. Do not comment on music, grade or anything the guide says they ignore.
- time is in seconds from the start of THIS cut, accurate to the shot (use the shot list).

Return JSON only:
{"summary":"two sentences: overall verdict and the single biggest problem","notes":[{"time":12.4,"end":14.1,"cats":["clarity"],"sev":"must|should|nit","text":"the note as the strategist would write it","fix":"optional concrete fix"}]}`;
}

export async function reviewCut(o: { model: string; series: string; episode: string; v: number; guide: string; memory?: string; prevCutNotes?: string; tag: string; reasoning?: "low" | "medium" | "high"; mode?: "watch" | "shots" }) {
  const s = loadSeries(o.series);
  const content: Part[] = [
    { type: "video_url", video_url: { url: fileDataUrl(join(MEDIA, o.series, o.episode, `v${o.v}.mp4`), "video/mp4") } },
  ];
  content.push(...(await castParts(o.series)));
  content.push({ type: "text", text: buildPrompt(o) });
  const r = await chat({ model: o.model, content, json: true, temperature: 0.5, tag: o.tag, reasoning: o.reasoning });
  const out = parseJSON<{ summary: string; notes: AINote[] }>(r.text);
  out.notes = (out.notes ?? []).filter((n) => Number.isFinite(n.time)).sort((a, b) => a.time - b.time);
  return { ...out, cost: r.cost };
}

// Cuts that have real notes = the eval set.
export function evalCuts(only?: string) {
  const cuts: { ep: Episode; v: number }[] = [];
  for (const ep of listEpisodes()) for (const v of ep.versions) if (v.notes.length && (!only || `${ep.series} ${ep.episode}`.includes(only))) cuts.push({ ep, v: v.version });
  return cuts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const model = arg("model", "google/gemini-4-neon")!;
  const run = arg("run", "r0")!;
  const reasoning = arg("reasoning") as any;
  const unnoted = process.argv.includes("--unnoted");
  const cuts = unnoted
    ? listEpisodes().flatMap((ep) => ep.versions.filter((v) => !v.notes.length).map((v) => ({ ep, v: v.version })))
    : evalCuts(arg("only"));
  const dir = join(CACHE, "runs", run);
  await pool(cuts, 4, async ({ ep, v }) => {
    const f = join(dir, `${ep.series}|${ep.episode}|v${v}.json`);
    if (existsSync(f)) return;
    const guide = readFileSync(join(CACHE, "guides", `${ep.series}.md`), "utf8");
    const t0 = Date.now();
    try {
      let memory: string | undefined, prevCutNotes: string | undefined;
      if (unnoted) {
        // product mode: what the tool would know when this cut lands
        const earlier = listEpisodes().filter((e) => e.series === ep.series && e.episode < ep.episode);
        if (earlier.length) {
          const { buildMemory, memoryText } = await import("./memlib.ts");
          const mf = join(CACHE, "memory", "before", `${ep.series}|${ep.episode}.json`);
          const m = existsSync(mf) ? readJSON<any>(mf) : await buildMemory(ep.series, earlier, "memory:before");
          writeJSON(mf, m);
          memory = memoryText(m);
        }
        const prev = ep.versions.filter((x) => x.version < v && x.notes.length).pop();
        if (prev) prevCutNotes = `Notes on v${prev.version}:\n` + prev.notes.map((n) => `- ${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n");
      }
      const r = await reviewCut({ model, series: ep.series, episode: ep.episode, v, guide, memory, prevCutNotes, tag: `review:${run}`, reasoning, mode: arg("mode") as any });
      writeJSON(f, { model, run, series: ep.series, episode: ep.episode, v, secs: (Date.now() - t0) / 1000, ...r });
      console.log(`${ep.series} ${ep.episode} v${v}: ${r.notes.length} notes $${r.cost.toFixed(3)} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    } catch (e) { console.log(`FAIL ${ep.series} ${ep.episode} v${v}: ${(e as Error).message.slice(0, 200)}`); }
  });
}

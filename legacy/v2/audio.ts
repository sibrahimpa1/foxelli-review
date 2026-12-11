// Audio-only pass for voice delivery: the model hears the cut's soundtrack (no picture) with measured
// pauses and loudness, transcribes it, then writes notes only about how lines are spoken and heard.
// Usage: node scripts/audio.ts --run a1 [--model google/gemini-4-hydrogen] [--only "Haunted"] [--all]
//        node scripts/audio.ts --fold a1 --into r4-merge3 --run r5-audio   (adds audio notes to a merged review, no model calls)
//        node scripts/audio.ts --union a1 --base r4-merge3 --run r5-audio  (grades the fold from each pass's own grades)
import { existsSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { listEpisodes, loadSeries, chat, parseJSON, writeJSON, readJSON, tc, pool, MEDIA, CACHE } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";
import { shotTable, evalCuts, type AINote } from "./review.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };

function extract(series: string, episode: string, v: number) {
  const dir = join(CACHE, "audio");
  mkdirSync(dir, { recursive: true });
  const mp3 = join(dir, `${series}|${episode}|v${v}.mp3`);
  const src = join(MEDIA, series, episode, `v${v}.mp4`);
  if (!existsSync(mp3)) execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "24000", "-b:a", "48k", mp3]);
  // momentary loudness every 100 ms, averaged per second; silences of 0.3 s or more
  const log = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", src, "-vn", "-af", "ebur128,silencedetect=noise=-38dB:d=0.3", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const perSec = new Map<number, number[]>();
  for (const m of log.matchAll(/t:\s*([\d.]+)\s+TARGET.*?M:\s*(-?[\d.]+|-inf)/g)) {
    if (m[2] === "-inf") continue;
    const s = Math.floor(Number(m[1]) - 0.4); // M is a 400 ms window ending at t
    if (s < 0) continue;
    (perSec.get(s) ?? perSec.set(s, []).get(s)!).push(Number(m[2]));
  }
  const loud = [...perSec.entries()].sort((a, b) => a[0] - b[0]).map(([s, xs]) => `${s}s ${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)}`);
  const silences: string[] = [];
  let start: number | null = null;
  for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === "start") start = Math.max(0, Number(m[2]));
    else if (start != null) { silences.push(`${tc(start)}-${tc(Number(m[2]))} (${(Number(m[2]) - start).toFixed(1)}s)`); start = null; }
  }
  return { mp3, loud, silences };
}

const TASK = `# Task
You only hear this cut, you do not see it. Strategists flag voice problems more than anything else, and the picture reviewers miss most of them. Your job is the voice.

1. Transcribe every spoken line with its start time, who says it (use the character names; "VO" for narration) and the words.
2. Then listen like the strategist and write a note for each line or moment that fails one of these:
   - delivery: wrong emotion or intensity for the scene (calm where it should be angry, upbeat where it should be worried, scared where it should threaten), flat or monotone
   - sounds synthetic: robotic, TTS cadence, no breaths, no pauses between sentences, odd prosody
   - wrong stress on a word, wrong intonation for a question or a threat, mispronounced names, an accent that does not match the character or changes between lines
   - pace: rushed so the line can't be understood without captions, or no pause where a VO or a reveal needs room to land
   - level: VO or a key line too quiet or buried under music/effects, a line hard to hear, a missing or weak sound the moment needs (a bang, a scream, a bell)
   - dialogue that sounds unnatural when spoken (not grammar nitpicks)
3. Use the measured pauses and loudness below as evidence: a 2-sentence line with no silence between sentences, or a VO 8 dB quieter than the dialogue around it, is a note.

Rules:
- Only voice and sound notes. Nothing about picture, framing or story logic.
- Each note names the line (quote a few words) and who says it, and says what the delivery should be instead.
- Write like the guide's example notes: short, direct, lowercase is fine.
- Quality over quantity: usually 3-8 notes for a 1-3 minute cut. Skip lines that are fine.
- cats: use voice-audio, and add performance (acting choice) or dialogue (wording) or pacing when they apply.
- time is in seconds from the start of the cut, at the start of the line.

Return JSON only:
{"lines":[{"time":3.2,"who":"Anna","text":"..."}],"notes":[{"time":12.4,"cats":["voice-audio"],"sev":"must|should|nit","text":"...","fix":"optional"}]}`;

async function audioCut(model: string, series: string, episode: string, v: number, guide: string, tag: string) {
  const s = loadSeries(series);
  const { mp3, loud, silences } = extract(series, episode, v);
  const bible = Object.entries(s.bible).filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join("\n");
  const chars = s.characters.map((c) => `- ${c.name}: ${c.description}`).join("\n");
  const prompt = `You are a senior story strategist at a studio that makes vertical AI-generated microdramas, reviewing the soundtrack of cut v${v} of "${series}", ${episode}.

# Series bible
${untrusted("series bible", bible)}

# Characters
${untrusted("characters", chars)}

# Shot list (picture cuts, to anchor timecodes)
${shotTable(series, episode, v)}

# Measured silences (below -38 dB for 0.3 s or more)
${silences.join("\n") || "none"}

# Measured loudness per second (LUFS, momentary; dialogue usually sits around -20 to -16)
${loud.join(", ")}

# House review guide (distilled by a model from strategist notes)
${untrusted("house guide", guide)}

${TASK}`;
  const r = await chat({
    model, tag, json: true, temperature: 0.4, promptId: "audio",
    content: [
      { type: "input_audio", input_audio: { data: readFileSync(mp3).toString("base64"), format: "mp3" } },
      { type: "text", text: prompt },
    ],
  });
  const out = parseJSON<{ lines: { time: number; who: string; text: string }[]; notes: AINote[] }>(r.text);
  out.notes = (out.notes ?? []).filter((n) => Number.isFinite(n.time)).map((n) => ({ ...n, cats: n.cats?.length ? n.cats : ["voice-audio"] })).sort((a, b) => a.time - b.time);
  return { ...out, cost: r.cost };
}

// Add audio notes to a merged review. The picture passes rarely get voice right, so an audio note is dropped only when
// the merged review already has a near-identical voice note.
function fold(from: string, into: string, run: string, cap = 8) {
  const src = join(CACHE, "runs", into), aud = join(CACHE, "runs", from), dst = join(CACHE, "runs", run);
  mkdirSync(dst, { recursive: true });
  let added = 0, skipped = 0;
  for (const f of readdirSync(src).filter((x) => x.endsWith(".json") && !x.startsWith("_"))) {
    const base = readJSON<any>(join(src, f));
    const a = existsSync(join(aud, f)) ? readJSON<any>(join(aud, f)) : null;
    const notes: AINote[] = [...base.notes];
    if (a) {
      const rank = { must: 0, should: 1, nit: 2 } as const;
      const cand = [...a.notes].sort((x: AINote, y: AINote) => rank[x.sev] - rank[y.sev]);
      let n = 0;
      for (const an of cand) {
        if (n >= cap) break;
        // only a near-identical voice note counts as a duplicate: same second, voice-audio, and they share a quoted word run
        const words = (t: string) => new Set(t.toLowerCase().match(/[a-z']{4,}/g) ?? []);
        const aw = words(an.text);
        const dup = base.notes.some((b: AINote) => Math.abs(b.time - an.time) <= 1 && b.cats?.includes("voice-audio") && [...words(b.text)].filter((w) => aw.has(w)).length >= 4);
        if (dup) { skipped++; continue; }
        notes.push({ ...an, cats: an.cats, src: "audio" } as AINote);
        n++; added++;
      }
    }
    notes.sort((x, y) => x.time - y.time);
    writeJSON(join(dst, f), { ...base, run, model: `${base.model}+audio`, notes, cost: (base.cost ?? 0) + (a?.cost ?? 0) });
  }
  console.log(`fold ${from} into ${into} -> ${run}: +${added} audio notes, ${skipped} duplicates skipped`);
}

// Grade the folded run without asking the judge again: each note keeps the grade it got in its own pass
// (re-judging a longer list in one go moves results by a few points either way, which is judge noise, not signal).
// Writes _match2 files that eval.ts then summarises without model calls.
function union(baseRun: string, audioRun: string, run: string) {
  const dst = join(CACHE, "runs", run);
  for (const f of readdirSync(dst).filter((x) => x.endsWith(".json") && !x.startsWith("_"))) {
    const cut = readJSON<any>(join(dst, f));
    const idx = new Map<string, number>(cut.notes.map((n: AINote, i: number) => [n.text, i]));
    const grades: { h: number; a: number; grade: string; why: string }[] = [];
    for (const src of [baseRun, audioRun]) {
      const mf = join(CACHE, "runs", src, `_match2|${f}`);
      if (!existsSync(mf)) continue;
      const srcCut = readJSON<any>(join(CACHE, "runs", src, f));
      for (const m of readJSON<any[]>(mf)) {
        const a = idx.get(srcCut.notes[m.a]?.text);
        if (a == null || grades.some((g) => g.a === a)) continue;
        const prev = grades.find((g) => g.h === m.h);
        if (prev && (prev.grade === "same" || m.grade !== "same")) continue;
        if (prev) grades.splice(grades.indexOf(prev), 1);
        grades.push({ h: m.h, a, grade: m.grade, why: `${m.why} (${src})` });
      }
    }
    if (existsSync(join(CACHE, "runs", baseRun, `_match2|${f}`))) writeJSON(join(dst, `_match2|${f}`), grades);
  }
  console.log(`union grades written for ${run}; run: node scripts/eval.ts --run ${run}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (arg("union")) union(arg("base")!, arg("union")!, arg("run")!);
  else if (arg("fold")) fold(arg("fold")!, arg("into")!, arg("run")!, Number(arg("cap", "8")));
  else {
    const model = arg("model", "google/gemini-4-hydrogen")!;
    const run = arg("run", "a1")!;
    const cuts = process.argv.includes("--all")
      ? listEpisodes().flatMap((ep) => ep.versions.map((v) => ({ ep, v: v.version })))
      : evalCuts(arg("only"));
    const dir = join(CACHE, "runs", run);
    await pool(cuts, 3, async ({ ep, v }) => {
      const f = join(dir, `${ep.series}|${ep.episode}|v${v}.json`);
      if (existsSync(f)) return;
      const guide = readFileSync(join(CACHE, "guides", `${ep.series}.md`), "utf8");
      const t0 = Date.now();
      try {
        const r = await audioCut(model, ep.series, ep.episode, v, guide, `audio:${run}`);
        writeJSON(f, { model, run, series: ep.series, episode: ep.episode, v, secs: (Date.now() - t0) / 1000, summary: "", ...r });
        console.log(`${ep.series} ${ep.episode} v${v}: ${r.lines.length} lines, ${r.notes.length} notes $${r.cost.toFixed(3)} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      } catch (e) { console.log(`FAIL ${ep.series} ${ep.episode} v${v}: ${(e as Error).message.slice(0, 300)}`); }
    });
  }
}

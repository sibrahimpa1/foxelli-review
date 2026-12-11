// Everything ffmpeg does, deterministic and at $0: probe and validate, one decode that writes the model's
// proxy (with a burnt-in timecode bar) and every measured signal, then cheap derived clips.
// Untrusted input: local files only, known containers only, argument arrays (no shell), hard timeouts.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { LIMITS, SHAPE } from "./config.ts";
import type { Signals } from "./schema.ts";

const require = createRequire(import.meta.url);
// Linux (Vercel, Docker) uses ffmpeg-static 4.4.1, whose Linux build has drawtext (freetype); the 6.x Linux
// build does not, and the timecode bar the model reads is drawn with drawtext.
export const FFMPEG: string = process.env.FFMPEG_PATH || (process.platform === "linux" ? require("ffmpeg-linux") : require("ffmpeg-static"));
// ffprobe-static's macOS arm64 binary is x86-only, so local macOS runs use the system ffprobe.
export const FFPROBE: string = process.env.FFPROBE_PATH || (process.platform === "darwin" ? "ffprobe" : require("ffprobe-static").path);
export const FONT = process.env.REVIEW_FONT || join(process.cwd(), "src/review/assets/Geist-Regular.ttf");

// Blocks the known tricks where an ".mp4" is really a playlist that reads local files or fetches URLs.
const SAFE_INPUT = ["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"];

export class ReviewRefused extends Error {
  reason: string;
  constructor(reason: string, message: string) { super(message); this.reason = reason; }
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      if (err) {
        // ffmpeg echoes the whole filter graph; keep the lines that say what went wrong
        const why = String(stderr || err.message).split("\n").filter((l) => /error|no such|cannot|invalid|not found|unable/i.test(l)).slice(-3).join(" | ");
        reject(Object.assign(new Error(`${bin.split("/").pop()} failed: ${(why || String(stderr || err.message).slice(-300)).slice(0, 300)}`), { stderr }));
      }
      else resolve({ stdout, stderr });
    });
  });
}

export type Probe = { duration: number; width: number; height: number; bytes: number; hasAudio: boolean; codec: string };

export async function probe(file: string, bytes: number): Promise<Probe> {
  if (bytes > LIMITS.maxBytes) throw new ReviewRefused("size", `File is ${(bytes / 1e6).toFixed(0)} MB; the limit is ${LIMITS.maxBytes / 1e6} MB.`);
  let out: string;
  try {
    out = (await run(FFPROBE, ["-v", "error", ...SAFE_INPUT, "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", file], 20_000)).stdout;
  } catch {
    throw new ReviewRefused("format", "This file is not a video we can read (MP4, MOV, MKV or WebM).");
  }
  const j = JSON.parse(out) as { format?: { duration?: string }; streams?: { codec_type: string; codec_name: string; width?: number; height?: number }[] };
  const v = j.streams?.find((s) => s.codec_type === "video");
  if (!v || !v.width || !v.height) throw new ReviewRefused("format", "No video stream found in this file.");
  if (!LIMITS.codecs.includes(v.codec_name)) throw new ReviewRefused("codec", `Video codec ${v.codec_name} is not supported.`);
  if (v.width * v.height > LIMITS.maxPixels) throw new ReviewRefused("resolution", "Resolution above 4K is not supported.");
  const duration = Number(j.format?.duration ?? 0);
  if (!Number.isFinite(duration) || duration < LIMITS.minSeconds) throw new ReviewRefused("duration", "The video is too short to review.");
  if (duration > LIMITS.maxSeconds) throw new ReviewRefused("duration", `The video is ${Math.round(duration)} s; the limit is ${LIMITS.maxSeconds / 60} minutes.`);
  return { duration, width: v.width, height: v.height, bytes, hasAudio: !!j.streams?.some((s) => s.codec_type === "audio"), codec: v.codec_name };
}

const bar = (offset = 0, size = 26) =>
  `drawtext=fontfile='${FONT.replace(/'/g, "")}':text='%{pts\\:hms\\:${offset.toFixed(3)}}':x=8:y=9:fontsize=${size}:fontcolor=white`;

export type Prep = { proxy: string; audio: string | null; signals: Signals };

// One decode: proxy for the model (360 px wide, timecode bar above the picture), scene scores, freezes,
// black frames, loudness and silences.
export async function prepare(file: string, p: Probe, dir: string): Promise<Prep> {
  const proxy = join(dir, "proxy.mp4");
  const scenes = join(dir, "scenes.txt");
  const audio = p.hasAudio ? join(dir, "audio.mp3") : null;
  const H = SHAPE.barHeight;
  let graph =
    `[0:v]split=2[a][b];` +
    `[a]scale=${SHAPE.proxyWidth}:-2,pad=iw:ih+${H}:0:${H}:black,${bar()}[px];` +
    `[b]scale=160:-2:flags=fast_bilinear,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file='${scenes}',freezedetect=n=0.003:d=0.5,blackdetect=d=0.2:pix_th=0.10,nullsink`;
  const maps = ["-map", "[px]"];
  if (p.hasAudio) {
    graph += `;[0:a]asplit=3[ax][ay][az];[ay]ebur128=peak=true,silencedetect=noise=-38dB:d=0.3,anullsink`;
    maps.push("-map", "[ax]");
  }
  // Speed on one slow vCPU: skip the deblocking filter while decoding (invisible at 360 px and below) and
  // encode the proxy with the fastest preset; together about 35% less CPU than a default decode.
  const args = ["-nostdin", "-hide_banner", "-y", ...SAFE_INPUT, "-skip_loop_filter", "all", "-flags2", "+fast", "-i", file, "-t", String(Math.min(LIMITS.maxSeconds, p.duration + 3)), "-filter_complex", graph,
    ...maps, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "32", "-force_key_frames", "expr:gte(t,n_forced*2)", "-pix_fmt", "yuv420p", ...(p.hasAudio ? ["-c:a", "aac", "-b:a", "48k", "-ac", "1"] : []), "-movflags", "+faststart", proxy];
  if (audio) args.push("-map", "[az]", "-ac", "1", "-ar", "16000", "-b:a", "32k", audio);
  const { stderr } = await run(FFMPEG, args, 180_000);
  const sceneLog = await readFile(scenes, "utf8").catch(() => "");
  // The header's duration is a claim; the decode is the truth. The decode stops 3 s past the claim, so a file
  // whose header lies about its length costs at most that much work before it is refused.
  const lastFrame = Math.max(0, ...[...sceneLog.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])));
  if (lastFrame > p.duration + 2) throw new ReviewRefused("duration", `The file's header says ${Math.round(p.duration)} s, but the picture runs longer. Re-export the file and upload it again.`);
  return { proxy, audio, signals: parseSignals(stderr, sceneLog, p.duration) };
}

export function parseSignals(log: string, sceneFile: string, duration: number): Signals {
  // scene scores per frame
  const scores: { t: number; s: number }[] = [];
  let t = 0;
  for (const line of sceneFile.split("\n")) {
    const m = line.match(/pts_time:([\d.]+)/);
    if (m) t = Number(m[1]);
    const s = line.match(/lavfi\.scene_score=([\d.]+)/);
    if (s) scores.push({ t, s: Number(s[1]) });
  }
  const shots: number[] = [];
  for (const f of scores) if (f.s > 0.28 && f.t > 0.2 && (!shots.length || f.t - shots[shots.length - 1] > 0.4)) shots.push(Number(f.t.toFixed(3)));
  // glitch candidates: a spike inside a shot (not at a cut) that is a local maximum
  const nearCut = (x: number) => shots.some((c) => Math.abs(c - x) < 0.4);
  const cands = scores.filter((f, i) => f.s >= 0.06 && f.s <= 0.28 && !nearCut(f.t) && f.s >= (scores[i - 1]?.s ?? 0) && f.s >= (scores[i + 1]?.s ?? 0) && f.s > 3 * median(scores.slice(Math.max(0, i - 12), i + 12).map((x) => x.s)));
  const glitchWindows: Signals["glitchWindows"] = [];
  for (const c of cands.sort((a, b) => b.s - a.s)) {
    if (glitchWindows.some((w) => Math.abs(w.start + 1 - c.t) < 2.5)) continue;
    glitchWindows.push({ start: Math.max(0, c.t - 1), end: Math.min(duration, c.t + 1.5), score: Number(c.s.toFixed(3)) });
    if (glitchWindows.length >= SHAPE.slowedWindows) break;
  }
  glitchWindows.sort((a, b) => a.start - b.start);

  // loudness: ebur128 momentary every 100 ms, averaged per 0.5 s
  const buckets = new Map<number, number[]>();
  for (const m of log.matchAll(/t:\s*([\d.]+)\s+TARGET.*?M:\s*(-?[\d.]+|-inf)/g)) {
    const at = Number(m[1]) - 0.4; // M is a 400 ms window ending at t
    if (at < 0) continue;
    const v = m[2] === "-inf" ? -70 : Math.max(-70, Number(m[2]));
    const k = Math.floor(at * 2) / 2;
    (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(v);
  }
  const loudness = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, xs]) => ({ t: k, lufs: Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1)) }));
  const spans = (startRe: RegExp, endRe: RegExp) => {
    const out: { start: number; end: number }[] = [];
    let open: number | null = null;
    for (const line of log.split("\n")) {
      const s = line.match(startRe);
      if (s) open = Math.max(0, Number(s[1]));
      const e = line.match(endRe);
      if (e && open != null) { out.push({ start: open, end: Number(e[1]) }); open = null; }
    }
    if (open != null) out.push({ start: open, end: duration });
    return out;
  };
  const silences = spans(/silence_start: (-?[\d.]+)/, /silence_end: (-?[\d.]+)/);
  const freezes = spans(/freeze_start: ([\d.]+)/, /freeze_end: ([\d.]+)/);
  const blacks: { start: number; end: number }[] = [];
  for (const m of log.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) blacks.push({ start: Number(m[1]), end: Number(m[2]) });
  return { duration, shots, loudness, silences, freezes, blacks, glitchWindows };
}

function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// Overlapping chunks of the proxy. The timecode bar keeps the original time, so the model reads it from pixels.
export function chunkPlan(duration: number) {
  if (!SHAPE.chunked || duration <= SHAPE.chunkSeconds * 1.25) return [{ start: 0, end: duration }];
  const n = Math.ceil(duration / SHAPE.chunkSeconds);
  const len = duration / n;
  return Array.from({ length: n }, (_, i) => ({ start: Math.max(0, i * len - SHAPE.chunkOverlap), end: Math.min(duration, (i + 1) * len + SHAPE.chunkOverlap) }));
}

// Stream copy, no re-encode: the proxy has a keyframe every 2 s, so a chunk starts at most 2 s early, and the
// model reads the time from the burnt-in bar rather than from the chunk's own clock.
export async function cutChunk(proxy: string, start: number, end: number, out: string) {
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-i", proxy, "-t", (end - start).toFixed(3), "-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", out], 30_000);
  return out;
}

// A window of the original at quarter speed, 540 px wide, with the original time burnt in.
export async function slowedClip(file: string, start: number, end: number, out: string) {
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", ...SAFE_INPUT, "-ss", start.toFixed(3), "-i", file, "-t", (end - start).toFixed(3), "-an",
    "-vf", `scale=540:-2,pad=iw:ih+${SHAPE.barHeight}:0:${SHAPE.barHeight}:black,${bar(start, 30)},setpts=4*PTS`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-movflags", "+faststart", out], 60_000);
  return out;
}

export const dataUrl = async (p: string, mime: string) => `data:${mime};base64,${(await readFile(p)).toString("base64")}`;

// A small copy for the list of reviews: 480 px wide, a keyframe every second so a click on a note lands at once.
// The original is never kept. Runs while the model views are out, so it adds no time to a review.
export async function playbackCopy(file: string, out: string, p: Probe) {
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", ...SAFE_INPUT, "-i", file, "-map", "0:v:0", ...(p.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", "scale=480:-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", "-force_key_frames", "expr:gte(t,n_forced*1)",
    ...(p.hasAudio ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2"] : []), "-movflags", "+faststart", "-f", "mp4", out], 240_000);
}
export async function poster(file: string, at: number, out: string) {
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", "-ss", at.toFixed(2), ...SAFE_INPUT, "-i", file, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "5", "-f", "mjpeg", out], 30_000);
}

// Synthetic defect benchmark with exact ground truth.
// Takes clean 25-35 s stretches of the example cuts (spread over the 4 series, away from strategist notes),
// injects ONE known defect each with ffmpeg at a known time, plus 3 untouched controls.
// Usage: node scripts/bench/make.ts [--only <id>] [--force]
// Writes .cache/bench/<id>.mp4 (720x1280; scratch files in .cache/bench/_src) and evals/bench.json.
// Deterministic (one seeded RNG per case id) and idempotent (cases with a file and a truth row are skipped).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type { Category, Kind } from "../../src/review/schema.ts";

// ---------- shared tooling (cases-make.ts and evals/cases.ts import these) ----------
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DATA = join(ROOT, "..", "data", "microdrama-review-examples");
export const FFMPEG = join(ROOT, "node_modules", "ffmpeg-static", "ffmpeg");
export const FONT = "src/review/assets/Geist-Regular.ttf"; // relative: ffmpeg runs with cwd = ROOT, so no ':' escaping
// ffprobe-static ships an x86_64 binary even under darwin/arm64; without Rosetta it cannot run, so fall back to PATH.
export const FFPROBE = (() => {
  const p: string = createRequire(import.meta.url)("ffprobe-static").path;
  return spawnSync(p, ["-version"]).status === 0 ? p : "ffprobe";
})();

export function ff(args: string[], opts: { capture?: boolean } = {}): string {
  const r = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-y", ...(opts.capture ? [] : ["-loglevel", "error"]), ...args], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28,
  });
  if (r.status !== 0) throw new Error(`ffmpeg failed (${r.status}): ${args.join(" ")}\n${(r.stderr || "").slice(-2000)}`);
  return (r.stdout || "") + (r.stderr || "");
}
export function probe(file: string) {
  const r = spawnSync(FFPROBE, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate", "-of", "json", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffprobe failed: ${file}\n${r.stderr}`);
  const j = JSON.parse(r.stdout) as { format: { duration?: string }; streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[] };
  const v = j.streams.find((s) => s.codec_type === "video");
  const [n, d] = (v?.r_frame_rate ?? "0/1").split("/").map(Number);
  return { duration: Number(j.format.duration ?? 0), width: v?.width ?? 0, height: v?.height ?? 0, fps: d ? n / d : 0, audio: j.streams.some((s) => s.codec_type === "audio") };
}
export function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { // mulberry32
    h = (h + 0x6d2b79f5) | 0;
    let x = Math.imul(h ^ (h >>> 15), 1 | h);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
export const ENC_V = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
export const ENC_A = ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"];
export const r3 = (x: number) => Math.round(x * 1000) / 1000;

// ---------- sources ----------
export type Src = { series: string; episode: string; v: number; path: string; duration: number; fps: number; notes: number[] };
export function sources(): Src[] {
  const out: Src[] = [];
  for (const series of readdirSync(DATA).filter((s) => existsSync(join(DATA, s, "series.json"))).sort())
    for (const episode of readdirSync(join(DATA, series)).filter((e) => existsSync(join(DATA, series, e, "notes.json"))).sort()) {
      const ep = JSON.parse(readFileSync(join(DATA, series, episode, "notes.json"), "utf8")) as { versions: { version: number; video: string; notes: { time: number }[] }[] };
      for (const ver of ep.versions) {
        const path = join(DATA, series, episode, ver.video);
        const p = probe(path);
        out.push({ series, episode, v: ver.version, path, duration: p.duration, fps: p.fps, notes: ver.notes.map((n) => n.time) });
      }
    }
  return out;
}
// Start times where [start, start+len] keeps >= 3 s from every note of that version (and from both ends).
// Versions a strategist reviewed (>= 1 note) are preferred: their gaps were watched and passed.
export function pickStretch(all: Src[], series: string, len: number, rand: () => number) {
  const M = 3;
  const free = (s: Src) => {
    const marks = [-Infinity, ...s.notes.slice().sort((a, b) => a - b), Infinity];
    const spans: { lo: number; hi: number }[] = [];
    for (let i = 0; i + 1 < marks.length; i++) {
      const lo = Math.max(M, marks[i] + M), hi = Math.min(s.duration - M, marks[i + 1] - M) - len;
      if (hi > lo) spans.push({ lo, hi });
    }
    return spans.map((sp) => ({ src: s, ...sp }));
  };
  const mine = all.filter((s) => s.series === series);
  let spans = mine.filter((s) => s.notes.length).flatMap(free);
  if (!spans.length) spans = mine.flatMap(free);
  if (!spans.length) throw new Error(`no clean ${len}s stretch in ${series}`);
  const total = spans.reduce((a, s) => a + (s.hi - s.lo), 0);
  let x = rand() * total;
  for (const sp of spans) {
    if (x <= sp.hi - sp.lo) return { src: sp.src, start: Math.round((sp.lo + x) * 10) / 10 };
    x -= sp.hi - sp.lo;
  }
  return { src: spans[0].src, start: Math.round(spans[0].lo * 10) / 10 };
}
export function extract(src: Src, start: number, len: number, out: string) {
  mkdirSync(dirname(out), { recursive: true });
  ff(["-ss", String(start), "-i", src.path, "-t", String(len), "-vf", "scale=720:1280:flags=lanczos", ...ENC_V, ...ENC_A, out]);
}

// ---------- benchmark definition ----------
const DEFECTS = {
  "volume-jump": { category: "Audio", kind: "voice-audio" },
  "audio-cut": { category: "Audio", kind: "voice-audio" },
  clipping: { category: "Audio", kind: "voice-audio" },
  freeze: { category: "Visual defects", kind: "ai-artifact" },
  black: { category: "Visual defects", kind: "ai-artifact" }, // a render/edit glitch, not a shot to cut
  "foreign-shot": { category: "Continuity", kind: "continuity" },
  "colour-shift": { category: "Continuity", kind: "continuity" },
  "blurred-text": { category: "Visual defects", kind: "on-screen-text" },
  hflip: { category: "Continuity", kind: "continuity" },
  repeat: { category: "Editing", kind: "dead-frame" },
  warp: { category: "Visual defects", kind: "ai-artifact" },
} as const satisfies Record<string, { category: Category; kind: Kind }>;
type Defect = keyof typeof DEFECTS | "none";

export type Truth = {
  id: string; file: string; source: { series: string; episode: string; v: number; start: number; end: number };
  defect: Defect; t: number | null; tEnd: number | null; expectCategory: Category | null; expectKind: Kind | null;
  duration: number; detail: string;
};

const BENCH = join(ROOT, ".cache", "bench");
const TRUTH = join(ROOT, "evals", "bench.json");
const SERIES = ["Bound to the Demon King", "Everyone But Her", "The Haunted Crew", "The Villain's Therapist"];
const CASES: { id: string; defect: Defect }[] = [
  ...(Object.keys(DEFECTS) as (keyof typeof DEFECTS)[]).flatMap((d) => [1, 2].map((k) => ({ id: `${d}-${k}`, defect: d }))),
  ...[1, 2, 3].map((k) => ({ id: `control-${k}`, defect: "none" as const })),
];

// ---------- analysis of a clean stretch ----------
type Analysis = { fps: number; duration: number; cuts: number[]; motion: { t: number; s: number }[]; loud: { t: number; m: number }[]; dirty: string[] };
function analyse(file: string): Analysis {
  const p = probe(file);
  const meta = (flag: "-vf" | "-af", filter: string, key: string) => {
    const txt = ff(["-i", file, flag, filter, "-f", "null", "-"], { capture: true });
    const rows: { t: number; x: number }[] = [];
    let t = NaN;
    for (const line of txt.split("\n")) {
      const a = line.match(/pts_time:([\d.]+)/);
      if (a) t = Number(a[1]);
      const b = line.match(new RegExp(`${key.replace(/\./g, "\\.")}=(-?[\\d.]+|-inf)`));
      if (b && !Number.isNaN(t)) rows.push({ t, x: b[1] === "-inf" ? -120 : Number(b[1]) });
    }
    return { rows, txt };
  };
  // The same pass looks for black or frozen stretches already in the source: a "clean" stretch must have none.
  const { rows: scene, txt } = meta("-vf", "select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-,blackdetect=d=0.1,freezedetect=n=0.001:d=0.6", "lavfi.scene_score");
  const dirty = [...txt.matchAll(/(black_start|freeze_start): ?([\d.]+)/g)].map((m) => `${m[1].split("_")[0]}@${m[2]}`);
  const loud = meta("-af", "ebur128=metadata=1,ametadata=print:key=lavfi.r128.M:file=-", "lavfi.r128.M").rows.map((r) => ({ t: r.t, m: r.x }));
  const cuts: number[] = [];
  for (const r of scene) if (r.x > 0.22 && r.t > 0.2 && r.t - (cuts.at(-1) ?? -1) > 0.5) cuts.push(r.t);
  return { fps: p.fps, duration: p.duration, cuts, motion: scene.map((r) => ({ t: r.t, s: r.x })), loud, dirty };
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
// Momentary loudness is a 400 ms window ending at t, so shift by 0.2 s to centre it.
const loudAt = (a: Analysis, lo: number, hi: number) => mean(a.loud.filter((r) => r.t - 0.2 >= lo && r.t - 0.2 <= hi).map((r) => r.m));
const motionAt = (a: Analysis, lo: number, hi: number) => mean(a.motion.filter((r) => r.t >= lo && r.t <= hi).map((r) => r.s));
const nearCut = (a: Analysis, lo: number, hi: number) => a.cuts.some((c) => c >= lo && c <= hi);

type Choice = { t: number; tEnd: number; n?: number; detail: string };
function choose(defect: Exclude<Defect, "none">, a: Analysis, rand: () => number): Choice | null {
  const snap = (x: number) => Math.round(x * a.fps) / a.fps;
  const pick = <T>(xs: T[]) => (xs.length ? xs[Math.floor(rand() * xs.length)] : null);
  const grid = (lo: number, hi: number) => Array.from({ length: Math.max(0, Math.floor((hi - lo) * 10)) }, (_, i) => snap(lo + i / 10));
  const D = a.duration;
  const speech = (lo: number, hi: number) => loudAt(a, lo, hi) > -28;
  const span = (len: number, ok: (t: number) => boolean, detail: string) => {
    const t = pick(grid(4, D - 4 - len).filter(ok));
    return t === null ? null : { t, tEnd: snap(t + len), n: Math.round(t * a.fps), detail };
  };
  const shots = a.cuts.map((c, i) => ({ c1: c, c2: a.cuts[i + 1] ?? D, prev: c - (a.cuts[i - 1] ?? 0) }));
  switch (defect) {
    case "volume-jump": return span(3, (t) => speech(t - 0.5, t + 1.5), "+10 dB for 3 s");
    case "audio-cut": return span(2, (t) => speech(t - 0.6, t) && speech(t, t + 1), "audio muted for 2 s mid-line");
    case "clipping": return span(3, (t) => speech(t, t + 2), "audio driven +24 dB into a hard clipper, -22 dB after (distortion at about the same loudness), 3 s");
    case "black": return span(0.5, () => true, "0.5 s of black frames over continuing audio");
    case "freeze": return span(1, (t) => !nearCut(a, t - 0.5, t + 1.5) && motionAt(a, t, t + 1) > 0.003, "1 s freeze frame (duration unchanged)");
    case "warp": return span(3 / a.fps, (t) => !nearCut(a, t - 0.5, t + 0.6) && motionAt(a, t - 0.5, t + 0.5) > 0.002, "3-frame lens warp");
    case "foreign-shot": return span(1.5, (t) => !nearCut(a, t - 0.5, t + 2), "1.5 s of another series cut in over the same audio");
    case "blurred-text": return span(3, () => true, "burnt-in caption, blurred illegible, 3 s");
    case "colour-shift": {
      const s = pick(shots.filter((s) => s.c1 >= 4 && s.c1 <= D - 5 && s.prev >= 1.5 && s.c2 - s.c1 >= 1.5));
      return s && { t: snap(s.c1), tEnd: snap(s.c2), detail: "warmer, brighter grade on one shot of the scene" };
    }
    case "hflip": {
      const s = pick(shots.filter((s) => s.c1 >= 4 && s.c1 <= D - 5 && s.c2 - s.c1 >= 1.5 && s.c2 - s.c1 <= 8));
      return s && { t: snap(s.c1), tEnd: snap(s.c2), detail: "one shot mirrored" };
    }
    case "repeat": {
      const s = pick(shots.filter((s) => s.c1 >= 3 && s.c2 <= D - 5 && s.c2 - s.c1 >= 1 && s.c2 - s.c1 <= 5));
      // the copy starts where the original ends; the clip gets longer by one shot
      return s && { t: snap(s.c2), tEnd: snap(s.c2 + (s.c2 - s.c1)), n: Math.round(s.c1 * a.fps), detail: `shot ${r3(s.c1)}-${r3(s.c2)} played twice` };
    }
  }
}

const CAPTIONS = ["3 NEW MESSAGES FROM MOM", "ST. MARY'S HOSPITAL - WEST WING", "UNKNOWN NUMBER CALLING", "ONE WEEK LATER"];
function inject(defect: Exclude<Defect, "none">, base: string, out: string, c: Choice, fps: number, rand: () => number, all: Src[], self: Src) {
  const w = `gte(t\\,${r3(c.t - 0.001)})*lt(t\\,${r3(c.tEnd - 0.001)})`;
  const rel = (p: string) => relative(ROOT, p);
  switch (defect) {
    case "volume-jump": return ff(["-i", base, "-af", `volume=10dB:enable='${w}'`, "-c:v", "copy", ...ENC_A, out]);
    case "audio-cut": return ff(["-i", base, "-af", `volume=0:enable='${w}'`, "-c:v", "copy", ...ENC_A, out]);
    case "clipping": return ff(["-i", base, "-af", `volume=24dB:enable='${w}',asoftclip=type=hard:enable='${w}',volume=-22dB:enable='${w}'`, "-c:v", "copy", ...ENC_A, out]);
    case "black": return ff(["-i", base, "-vf", `drawbox=c=black:t=fill:enable='${w}'`, ...ENC_V, "-c:a", "copy", out]);
    case "freeze": {
      const n = c.n!, last = n + Math.round(fps) - 1;
      return ff(["-i", base, "-filter_complex", `[0:v]split[a][b];[a][b]freezeframes=first=${n + 1}:last=${last}:replace=${n}[v]`, "-map", "[v]", "-map", "0:a", ...ENC_V, "-c:a", "copy", out]);
    }
    case "warp": return ff(["-i", base, "-vf", `lenscorrection=k1=0.9:k2=0.6:enable='between(n\\,${c.n}\\,${c.n! + 2})'`, ...ENC_V, "-c:a", "copy", out]);
    case "hflip": return ff(["-i", base, "-vf", `hflip=enable='${w}'`, ...ENC_V, "-c:a", "copy", out]);
    case "colour-shift": return ff(["-i", base, "-vf", `colorbalance=rs=0.25:gs=0.05:bs=-0.25:enable='${w}',eq=brightness=0.07:saturation=1.35:enable='${w}'`, ...ENC_V, "-c:a", "copy", out]);
    case "blurred-text": {
      const tf = join(BENCH, "_src", `${relative(BENCH, out).replace(".mp4", "")}.txt`);
      writeFileSync(tf, CAPTIONS[Math.floor(rand() * CAPTIONS.length)]);
      const g = `[0:v]drawtext=fontfile=${FONT}:textfile=${rel(tf)}:fontsize=46:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=18:x=(w-tw)/2:y=220:enable='${w}',split[a][b];` +
        `[b]crop=720:200:0:160,boxblur=12:2[bl];[a][bl]overlay=0:160:enable='${w}'[v]`; // upper third: clear of dialogue subtitles
      return ff(["-i", base, "-filter_complex", g, "-map", "[v]", "-map", "0:a", ...ENC_V, "-c:a", "copy", out]);
    }
    case "foreign-shot": {
      const others = all.filter((s) => s.series !== self.series);
      const o = others[Math.floor(rand() * others.length)];
      const at = Math.round((5 + rand() * (o.duration - 15)) * 10) / 10;
      c.detail += ` (${o.series} ${o.episode} v${o.v} @${at}s)`;
      const g = `[1:v]scale=720:1280,fps=${fps},setpts=PTS-STARTPTS+${r3(c.t)}/TB[f];[0:v][f]overlay=eof_action=pass:enable='${w}'[v]`;
      return ff(["-i", base, "-ss", String(at), "-t", "1.6", "-i", o.path, "-filter_complex", g, "-map", "[v]", "-map", "0:a", ...ENC_V, "-c:a", "copy", out]);
    }
    case "repeat": {
      const c2 = c.t, c1 = c.n! / fps;
      const g = `[0:v]split=3[v0][v1][v2];[0:a]asplit=3[a0][a1][a2];` +
        `[v0]trim=end=${r3(c2)},setpts=PTS-STARTPTS[x0];[a0]atrim=end=${r3(c2)},asetpts=PTS-STARTPTS[y0];` +
        `[v1]trim=start=${r3(c1)}:end=${r3(c2)},setpts=PTS-STARTPTS[x1];[a1]atrim=start=${r3(c1)}:end=${r3(c2)},asetpts=PTS-STARTPTS[y1];` +
        `[v2]trim=start=${r3(c2)},setpts=PTS-STARTPTS[x2];[a2]atrim=start=${r3(c2)},asetpts=PTS-STARTPTS[y2];` +
        `[x0][y0][x1][y1][x2][y2]concat=n=3:v=1:a=1[v][a]`;
      return ff(["-i", base, "-filter_complex", g, "-map", "[v]", "-map", "[a]", ...ENC_V, ...ENC_A, out]);
    }
  }
}

function main() {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const only = arg("only"), force = process.argv.includes("--force");
  mkdirSync(join(BENCH, "_src"), { recursive: true });
  const prev = new Map<string, Truth>(existsSync(TRUTH) ? (JSON.parse(readFileSync(TRUTH, "utf8")) as Truth[]).map((t) => [t.id, t]) : []);
  const all = sources();
  const rows: Truth[] = [];
  CASES.forEach(({ id, defect }, i) => {
    const out = join(BENCH, `${id}.mp4`);
    const old = prev.get(id);
    if ((only && only !== id) || (!force && old && existsSync(out))) {
      if (old) rows.push(defect === "none" ? old : { ...old, expectCategory: DEFECTS[defect].category, expectKind: DEFECTS[defect].kind });
      return;
    }
    const rand = rng(`bench:${id}`);
    const series = SERIES[i % SERIES.length];
    for (let attempt = 0; attempt < 12; attempt++) {
      const len = 25 + Math.floor(rand() * 11);
      const { src, start } = pickStretch(all, series, len, rand);
      const base = join(BENCH, "_src", `${id}.mp4`);
      extract(src, start, len, base);
      const a = analyse(base);
      const source = { series: src.series, episode: src.episode, v: src.v, start, end: r3(start + len) };
      if (a.dirty.length) { console.log(`  ${id}: ${src.series} v${src.v} @${start} already has ${a.dirty.join(", ")}, retrying`); continue; }
      const common = { id, file: relative(ROOT, out), source, defect };
      if (defect === "none") {
        copyFileSync(base, out);
        rows.push({ ...common, t: null, tEnd: null, expectCategory: null, expectKind: null, duration: r3(a.duration), detail: "untouched control" });
        break;
      }
      const c = choose(defect, a, rand);
      if (!c) { console.log(`  ${id}: no spot for ${defect} in ${src.series} v${src.v} @${start}, retrying`); continue; }
      inject(defect, base, out, c, a.fps, rand, all, src);
      rows.push({ ...common, t: r3(c.t), tEnd: r3(c.tEnd), expectCategory: DEFECTS[defect].category, expectKind: DEFECTS[defect].kind, duration: r3(probe(out).duration), detail: c.detail });
      break;
    }
    rmSync(join(BENCH, "_src", `${id}.mp4`), { force: true });
    const r = rows.at(-1);
    if (r?.id === id) console.log(`${id.padEnd(16)} ${r.source.series} ${r.source.episode} v${r.source.v} ${r.source.start}-${r.source.end}  t=${r.t ?? "-"}  ${r.detail}`);
    else console.log(`${id}: FAILED to place ${defect}`);
  });
  const order = new Map(CASES.map((c, i) => [c.id, i]));
  rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  writeFileSync(TRUTH, JSON.stringify(rows, null, 2) + "\n");
  console.log(`\n${rows.length} cases (${rows.filter((r) => r.defect === "none").length} controls) -> ${relative(ROOT, TRUTH)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

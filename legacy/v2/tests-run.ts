// W4.2–4.3: re-run every compiled note test on the next cut and build the "fixed in vN" figure.
// Deterministic runners (no model): transcript fuzzy match, shot length through a DTW frame alignment,
// pause length through silencedetect, line loudness against the cut's own dialogue median (ebur128), words per second.
// `seen` reuses the t2 clip verdict where it exists, else runs the skeptical clip check (Neon, two 8s clips).
// `taste` never passes on its own: identical picture and sound -> open, otherwise changed.
// Usage: node scripts/tests-run.ts --run tests-r1 --budget 2.5 [--no-model] [--labels]
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listEpisodes, chat, parseJSON, writeJSON, readJSON, tc, fileDataUrl, runSpent, finish, markFailed, MEDIA, CACHE, OUT, ROOT } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";
import { COMPILED, DETERMINISTIC, transcript, type Compiled, type Line, type NoteTest } from "./tests.ts";

const TESTS = join(CACHE, "tests");
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const fileKey = (p: string) => { const s = statSync(p); return sha(`${p}|${s.size}|${s.mtimeMs}`); };

// ---------------- cuts and measurements ----------------
export type Cut = { key: string; video: string; shots: number[]; duration: number; lines: Line[] };

export const duration = (p: string) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p], { encoding: "utf8" }).trim());

// Same scene-change rule as preprocess.sh, for files that have no shots.txt (fixtures).
export function detectShots(p: string): number[] {
  const log = spawnSync("ffmpeg", ["-v", "info", "-i", p, "-vf", "select='gt(scene,0.28)',showinfo", "-an", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  return [...log.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

export function realCut(series: string, episode: string, v: number): Cut {
  const video = join(MEDIA, series, episode, `v${v}.mp4`);
  const shots = readFileSync(join(MEDIA, series, episode, `v${v}.shots.txt`), "utf8").split("\n").filter(Boolean).map(Number);
  return { key: `${series}|${episode}|v${v}`, video, shots, duration: duration(video), lines: [...transcript(series, episode, v)].sort((a, b) => a.time - b.time) };
}

// Shot containing t: [start, end) from the cut's scene-change edges.
export function shotAt(c: Cut, t: number): [number, number] {
  const e = [0, ...c.shots.filter((x) => x > 0 && x < c.duration), c.duration];
  for (let k = 0; k + 1 < e.length; k++) if (t >= e[k] && t < e[k + 1]) return [e[k], e[k + 1]];
  return [e[e.length - 2], e[e.length - 1]];
}

// Audio per cut: momentary loudness every 100 ms (ebur128), a 50 ms RMS envelope (for "same sound"), and silences
// measured with a threshold relative to the cut's own dialogue level, so differently mixed cuts compare fairly.
export type AudioInfo = { M: [number, number][]; env: number[]; dialogueMedian: number; noiseDb: number; silences: [number, number][] };
export function audioInfo(c: Cut): AudioInfo {
  const f = join(TESTS, "audio", `${fileKey(c.video)}.json`);
  if (existsSync(f)) return readJSON(f);
  const log = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", c.video, "-vn", "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const M: [number, number][] = [];
  for (const m of log.matchAll(/t:\s*([\d.]+)\s+TARGET.*?M:\s*(-?[\d.]+|-inf)/g)) M.push([+(Number(m[1]) - 0.2).toFixed(2), m[2] === "-inf" ? -70 : Math.max(-70, Number(m[2]))]); // M is a 400 ms window ending at t
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", c.video, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 });
  const env: number[] = [];
  for (let i = 0; i + 800 <= pcm.length; i += 800) { let s = 0; for (let k = 0; k < 400; k++) { const x = pcm.readInt16LE(i + 2 * k) / 32768; s += x * x; } env.push(+Math.max(-80, 10 * Math.log10(s / 400 + 1e-12)).toFixed(1)); }
  const inLines = M.filter(([t, m]) => m > -45 && spans(c).some(([a, b]) => t >= a && t < b)).map(([, m]) => m);
  const dialogueMedian = median(inLines.length ? inLines : M.map(([, m]) => m).filter((m) => m > -45));
  const noiseDb = Math.round(Math.min(-30, Math.max(-60, dialogueMedian - 22)));
  const sl = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", c.video, "-vn", "-af", `silencedetect=noise=${noiseDb}dB:d=0.1`, "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const silences: [number, number][] = [];
  let st: number | null = null;
  for (const m of sl.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === "start") st = Math.max(0, Number(m[2]));
    else if (st != null) { silences.push([st, Number(m[2])]); st = null; }
  }
  if (st != null) silences.push([st, c.duration]);
  const out = { M, env, dialogueMedian: +dialogueMedian.toFixed(1), noiseDb, silences };
  writeJSON(f, out);
  return out;
}
const median = (xs: number[]) => { if (!xs.length) return -23; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
// Line spans from the transcript: start to next line start, capped (transcript timestamps are approximate).
function spans(c: Cut): [number, number][] { return c.lines.map((l, i) => [l.time, Math.min(c.lines[i + 1]?.time ?? c.duration, l.time + 12, c.duration)]); }
// Energy mean of momentary loudness over [a, b).
export function loudness(a: AudioInfo, from: number, to: number) {
  const xs = a.M.filter(([t, m]) => t >= from && t < to && m > -60).map(([, m]) => 10 ** (m / 10));
  return xs.length ? 10 * Math.log10(xs.reduce((s, x) => s + x, 0) / xs.length) : null;
}

// ---------------- transcript fuzzy match ----------------
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const lev1 = (a: string, b: string) => { // edit distance <= 1
  if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return d + (a.length - i) + (b.length - j) <= 1;
};
export type Hit = { score: number; line: number; t: number; quote: string; starts: number };
// Best token-level LCS of the target against any window of the transcript stream. t estimates when the match starts.
export function findLine(c: Cut, target: string, near?: number | null): Hit | null {
  const T = norm(target); if (!T.length || !c.lines.length) return null;
  const stream: { w: string; line: number; t: number }[] = [];
  c.lines.forEach((l, li) => { const ws = norm(l.text); const end = Math.min(c.lines[li + 1]?.time ?? c.duration, l.time + 12); ws.forEach((w, k) => stream.push({ w, line: li, t: l.time + (k / ws.length) * (end - l.time) })); });
  let best: Hit | null = null;
  for (let s = 0; s < stream.length; s++) {
    const win = stream.slice(s, s + T.length + 3);
    const L = Array.from({ length: T.length + 1 }, () => new Array(win.length + 1).fill(0));
    for (let i = 1; i <= T.length; i++) for (let j = 1; j <= win.length; j++) L[i][j] = lev1(T[i - 1], win[j - 1].w) ? L[i - 1][j - 1] + 1 : Math.max(L[i - 1][j], L[i][j - 1]);
    const score = L[T.length][win.length] / T.length;
    // ties: prefer a window that starts on one of the target's words (a tight quote), then the one nearest the note
    const starts = T.some((w) => lev1(w, stream[s].w)) ? 1 : 0;
    const better = !best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && (starts > best.starts || (starts === best.starts && near != null && Math.abs(stream[s].t - near) < Math.abs(best.t - near))));
    if (better) best = { score: +score.toFixed(2), line: stream[s].line, t: +stream[s].t.toFixed(2), quote: win.map((x) => x.w).slice(0, T.length + 1).join(" "), starts };
  }
  return best;
}

// ---------------- frame alignment (copy of align.ts DTW, path-based so fixtures work too) ----------------
const FPS = 4, FW = 18, FH = 32;
function frames(p: string): Float32Array[] {
  const f = join(TESTS, "frames", `${fileKey(p)}.bin`);
  let buf: Buffer;
  if (existsSync(f)) buf = readFileSync(f);
  else { buf = execFileSync("ffmpeg", ["-v", "error", "-i", p, "-vf", `fps=${FPS},scale=${FW}:${FH},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 }); mkdirSync(join(TESTS, "frames"), { recursive: true }); writeFileSync(f, buf); }
  const n = Math.floor(buf.length / (FW * FH)), out: Float32Array[] = [];
  for (let i = 0; i < n; i++) {
    const x = new Float32Array(FW * FH); let m = 0;
    for (let k = 0; k < FW * FH; k++) { x[k] = buf[i * FW * FH + k]; m += x[k]; }
    m /= FW * FH; let s = 0;
    for (let k = 0; k < FW * FH; k++) { x[k] -= m; s += x[k] * x[k]; }
    s = Math.sqrt(s) || 1; for (let k = 0; k < FW * FH; k++) x[k] /= s;
    out.push(x);
  }
  return out;
}
export type Alignment = ReturnType<typeof alignCuts>;
export function alignCuts(A: Cut, B: Cut) {
  const FA = frames(A.video), FB = frames(B.video), n = FA.length, m = FB.length, SKIP = 0.9;
  const sim = Array.from({ length: n }, (_, i) => Float32Array.from({ length: m }, (_, j) => { let s = 0; for (let k = 0; k < FW * FH; k++) s += FA[i][k] * FB[j][k]; return s; }));
  const D = Array.from({ length: n + 1 }, () => new Float32Array(m + 1).fill(Infinity));
  const P = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i && j) { const c = D[i - 1][j - 1] + (1 - sim[i - 1][j - 1]); if (c < D[i][j]) { D[i][j] = c; P[i][j] = 1; } }
    if (i) { const c = D[i - 1][j] + SKIP; if (c < D[i][j]) { D[i][j] = c; P[i][j] = 2; } }
    if (j) { const c = D[i][j - 1] + SKIP; if (c < D[i][j]) { D[i][j] = c; P[i][j] = 3; } }
  }
  const matchOf = new Int32Array(n).fill(-1);
  let good = 0;
  for (let i = n, j = m; i || j;) { const p = P[i][j]; if (p === 1) { matchOf[i - 1] = j - 1; if (sim[i - 1][j - 1] > 0.8) good++; i--; j--; } else if (p === 2) i--; else j--; }
  // B time of A frame i: the DTW match when it is the same picture, else the best global match (a moved shot)
  const frameMatch = (i: number): { j: number; sim: number; kind: "same" | "moved" } | null => {
    if (i < 0 || i >= n) return null;
    if (matchOf[i] >= 0 && sim[i][matchOf[i]] > 0.8) return { j: matchOf[i], sim: sim[i][matchOf[i]], kind: "same" };
    let bj = 0; for (let j = 1; j < m; j++) if (sim[i][j] > sim[i][bj]) bj = j;
    return sim[i][bj] > 0.85 ? { j: bj, sim: sim[i][bj], kind: "moved" } : null;
  };
  return {
    coverage: +(good / Math.max(1, n)).toFixed(3),
    frameMatch,
    map(t: number): { t: number; sim: number; kind: "same" | "moved" | "changed" } {
      const i = Math.min(n - 1, Math.max(0, Math.round(t * FPS)));
      for (let d = 0; d <= FPS; d++) for (const k of [i + d, i - d]) if (k >= 0 && k < n && matchOf[k] >= 0 && sim[k][matchOf[k]] > 0.8) return { t: +(matchOf[k] / FPS + (i - k) / FPS).toFixed(2), sim: +sim[k][matchOf[k]].toFixed(3), kind: "same" };
      const fm = frameMatch(i);
      return fm ? { t: +(fm.j / FPS).toFixed(2), sim: +fm.sim.toFixed(3), kind: "moved" } : { t, sim: 0, kind: "changed" };
    },
  };
}

// Where does A's shot around t live in B? Fraction of its interior frames found, the B times, and whether the
// footage on either side was found (so "not found" means removed, not "the whole stretch was regenerated").
export function shotTrace(A: Cut, B: Cut, al: Alignment, t: number) {
  const [s0, s1] = shotAt(A, t);
  const idx: number[] = [];
  for (let i = Math.ceil((s0 + 0.13) * FPS); i < (s1 - 0.13) * FPS; i++) idx.push(i);
  if (!idx.length) idx.push(Math.round(((s0 + s1) / 2) * FPS));
  const hits = idx.map((i) => al.frameMatch(i)).filter(Boolean) as { j: number }[];
  const side = (from: number, to: number) => { let k = 0; for (let i = Math.round(from * FPS); i < to * FPS; i++) if (al.frameMatch(i)) k++; return k > 0; };
  const before = s0 > 0.3 && side(Math.max(0, s0 - 1.5), s0 - 0.13), after = s1 < A.duration - 0.3 && side(s1 + 0.13, Math.min(A.duration, s1 + 1.5));
  const bt = hits.map((h) => h.j / FPS).sort((a, b) => a - b);
  let bShot: [number, number] | null = null, durB: number | null = null;
  if (bt.length) {
    const mid = bt[Math.floor(bt.length / 2)];
    bShot = shotAt(B, mid);
    const matchedSpan = bt[bt.length - 1] - bt[0] + 1 / FPS;
    durB = bShot[1] - bShot[0];
    // a missed scene edge in B merges two shots; trust the matched span then
    if (durB > s1 - s0 + 1 && matchedSpan <= s1 - s0 + 0.25) durB = matchedSpan;
  }
  return { shotA: [s0, s1] as [number, number], durA: s1 - s0, found: hits.length / idx.length, neighbours: before || after, bShot, durB };
}

// Same picture and same sound around the moment? Picture: 72x128 frames at t-1, t, t+1 (best of ±0.25 s), mean abs
// difference < 5 grey levels. Sound: 50 ms RMS envelope over ±2 s, mean abs difference < 2 dB.
const frameCache = new Map<string, Buffer>();
function frame72(p: string, t: number) {
  const k = `${p}|${t.toFixed(3)}`;
  if (!frameCache.has(k)) frameCache.set(k, execFileSync("ffmpeg", ["-v", "error", "-ss", String(Math.max(0, t)), "-i", p, "-frames:v", "1", "-vf", "scale=72:128,format=gray", "-f", "rawvideo", "-"]));
  return frameCache.get(k)!;
}
export function sameAV(A: Cut, ta: number, B: Cut, tb: number) {
  let worst = 0;
  for (const d of [-1, 0, 1]) {
    const fa = frame72(A.video, Math.min(A.duration - 0.1, Math.max(0, ta + d)));
    let best = 255;
    for (const e of [-0.25, 0, 0.25]) {
      const fb = frame72(B.video, Math.min(B.duration - 0.1, Math.max(0, tb + d + e)));
      if (fb.length !== fa.length) continue;
      let s = 0; for (let i = 0; i < fa.length; i++) s += Math.abs(fa[i] - fb[i]);
      best = Math.min(best, s / fa.length);
    }
    worst = Math.max(worst, best);
  }
  const ea = audioInfo(A).env, eb = audioInfo(B).env;
  // a remix that only changes the level keeps the same take, so remove the median offset before comparing the shape
  let bestA = Infinity, gain = 0;
  for (let lag = -5; lag <= 5; lag++) { // ±250 ms
    const d: number[] = [];
    for (let i = Math.round((ta - 2) * 20); i < (ta + 2) * 20; i++) { const j = Math.round(i + (tb - ta) * 20) + lag; if (i >= 0 && i < ea.length && j >= 0 && j < eb.length) d.push(Math.max(-60, eb[j]) - Math.max(-60, ea[i])); }
    if (d.length <= 20) continue;
    const off = median(d), r = d.reduce((s, x) => s + Math.abs(x - off), 0) / d.length;
    if (r < bestA) { bestA = r; gain = off; }
  }
  return { picture: worst < 5, audio: bestA < 2, pictureDiff: +worst.toFixed(1), audioDiffDb: +bestA.toFixed(1), gainDb: +gain.toFixed(1) };
}

// ---------------- runners ----------------
export type State = "fixed" | "cut" | "changed" | "open" | "unknown";
export type Kind = "measured" | "seen" | "identical" | "tracker" | "none";
export type Result = { state: State; kind: Kind; evidence: string };
export type Ctx = { A: Cut; B: Cut; al: Alignment; locA: number; locB: number | null; gone: boolean; va: number; vb: number };
const f1 = (x: number) => x.toFixed(1);
const seg = (c: Cut, h: Hit): [number, number] => { const l = c.lines[h.line]; const end = Math.min(c.lines[h.line + 1]?.time ?? c.duration, l.time + 12, c.duration); return [Math.max(l.time, h.t - 0.3), end]; };

// anchor = the line spoken at the note's moment in A; if it is gone from B too, the dialogue there was rewritten
export function runLinePresent(x: Ctx, text: string, anchor?: string | null): Result {
  const b = findLine(x.B, text, x.locB), a = findLine(x.A, text, x.locA);
  const sb = b?.score ?? 0, sa = a?.score ?? 0;
  const ev = `v${x.vb} best match ${sb.toFixed(2)}${b ? ` at ${tc(b.t)} "${b.quote}"` : ""}; v${x.va} ${sa.toFixed(2)}`;
  // a one-word edit ("opened box" -> "opened the box") moves the score by less than the threshold, so a clear gain counts too
  if (sb >= 0.8 && (sa < 0.8 || sb - sa >= 0.1)) return { state: "fixed", kind: "measured", evidence: `line now heard: ${ev}` };
  if (sb >= 0.8) return { state: "changed", kind: "measured", evidence: `line already matched in v${x.va}, test cannot tell: ${ev}` };
  if (sb < 0.6) {
    const old = anchor ? findLine(x.B, anchor, x.locB) : null;
    if (anchor && (!old || old.score < 0.6)) return { state: "changed", kind: "measured", evidence: `requested words not heard, and the line that was there ("${anchor}") is gone too: dialogue rewritten; ${ev}` };
    return { state: "open", kind: "measured", evidence: `line not heard: ${ev}` };
  }
  return { state: "changed", kind: "measured", evidence: `partial match only: ${ev}` };
}
export function runLineAbsent(x: Ctx, text: string): Result | null {
  const a = findLine(x.A, text, x.locA), b = findLine(x.B, text, x.locB);
  if (!a || a.score < 0.8) return null; // the transcript never had it: cannot measure removal
  const sb = b?.score ?? 0, ev = `v${x.va} ${a.score.toFixed(2)} at ${tc(a.t)} "${a.quote}"; v${x.vb} best ${sb.toFixed(2)}${b ? ` "${b.quote}"` : ""}`;
  // in a short line one missing word makes it a different line ("you can stop me" vs "you can make me stay")
  if (sb < 0.5 || (sb < 0.8 && norm(text).length <= 5)) return { state: "fixed", kind: "measured", evidence: `line gone: ${ev}` };
  if (sb >= 0.8) return { state: "open", kind: "measured", evidence: `line still heard: ${ev}` };
  return { state: "changed", kind: "measured", evidence: `line reworded: ${ev}` };
}
export function runShot(x: Ctx, t: Extract<NoteTest, { type: "shot-removed" | "shot-shorter" | "shot-longer" }>): Result | null {
  const s = shotTrace(x.A, x.B, x.al, x.locA);
  const where = `v${x.va} shot ${tc(s.shotA[0])}-${tc(s.shotA[1])} (${f1(s.durA)}s)`;
  if (s.found < 0.2) {
    if (!s.neighbours) return null; // the whole stretch was regenerated: alignment cannot say
    return t.type === "shot-removed" ? { state: "fixed", kind: "measured", evidence: `${where} not found in v${x.vb}; footage on either side still there` }
      : { state: "cut", kind: "measured", evidence: `${where} not found in v${x.vb}` };
  }
  if (s.found < 0.5 || s.durB == null) return { state: "changed", kind: "measured", evidence: `${where}: only ${Math.round(s.found * 100)}% of its frames found in v${x.vb}` };
  const now = `${where} -> v${x.vb} ${tc(s.bShot![0])} ${f1(s.durB)}s`;
  if (t.type === "shot-removed") return { state: "open", kind: "measured", evidence: `shot still there: ${now}` };
  const step = Math.max(0.25, 0.1 * s.durA);
  if (t.type === "shot-shorter") return s.durB <= s.durA - step || (t.maxSec != null && s.durB <= t.maxSec) ? { state: "fixed", kind: "measured", evidence: `shorter: ${now}` } : { state: "open", kind: "measured", evidence: `not shorter: ${now}` };
  return s.durB >= s.durA + step || (t.minSec != null && s.durB >= t.minSec) ? { state: "fixed", kind: "measured", evidence: `longer: ${now}` } : { state: "open", kind: "measured", evidence: `not longer: ${now}` };
}
// Find the tested line in both cuts; fall back to the note location in A when the transcript misses it.
function lineBoth(x: Ctx, words: string) {
  const a = findLine(x.A, words, x.locA), b = findLine(x.B, words, x.locB);
  return { a: a && a.score >= 0.6 ? a : null, b: b && b.score >= 0.6 ? b : null };
}
export function runLouder(x: Ctx, line: string, minDb = 2): Result | null {
  const { a, b } = lineBoth(x, line);
  if (!b) return null;
  const ia = audioInfo(x.A), ib = audioInfo(x.B);
  const [a0, a1] = a ? seg(x.A, a) : [x.locA - 0.5, x.locA + 3];
  const [b0, b1] = seg(x.B, b);
  const la = loudness(ia, a0, a1), lb = loudness(ib, b0, b1);
  if (la == null || lb == null) return null;
  const ra = la - ia.dialogueMedian, rb = lb - ib.dialogueMedian, d = rb - ra;
  const ev = `line "${b.quote}" v${x.va} ${f1(la)} LUFS (${ra >= 0 ? "+" : ""}${f1(ra)} vs dialogue median) -> v${x.vb} ${f1(lb)} LUFS (${rb >= 0 ? "+" : ""}${f1(rb)}), change ${d >= 0 ? "+" : ""}${f1(d)} dB`;
  return d >= minDb ? { state: "fixed", kind: "measured", evidence: ev } : d <= 1 ? { state: "open", kind: "measured", evidence: ev } : { state: "changed", kind: "measured", evidence: ev };
}
const silenceIn = (ai: AudioInfo, from: number, to: number) => ai.silences.reduce((s, [p, q]) => s + Math.max(0, Math.min(q, to) - Math.max(p, from)), 0);
export function runSlower(x: Ctx, line: string): Result | null {
  const { a, b } = lineBoth(x, line);
  if (!a || !b) return null;
  const wps = (c: Cut, h: Hit, ai: AudioInfo) => { const l = c.lines[h.line]; const end = Math.min(c.lines[h.line + 1]?.time ?? c.duration, l.time + 12); const speech = end - l.time - silenceIn(ai, l.time, end); return speech > 0.3 ? norm(l.text).length / speech : null; };
  const wa = wps(x.A, a, audioInfo(x.A)), wb = wps(x.B, b, audioInfo(x.B));
  if (wa == null || wb == null) return null;
  const ev = `"${b.quote}": ${wa.toFixed(2)} -> ${wb.toFixed(2)} words/s`;
  return wb <= 0.9 * wa ? { state: "fixed", kind: "measured", evidence: ev } : wb >= 0.97 * wa ? { state: "open", kind: "measured", evidence: ev } : { state: "changed", kind: "measured", evidence: ev };
}
// Pause before a line: the longest silence overlapping [line start - 2.5 s, line start + 1 s].
export function gapBefore(c: Cut, ai: AudioInfo, t: number) {
  let g = 0; for (const [p, q] of ai.silences) if (q > t - 2.5 && p < t + 1) g = Math.max(g, Math.min(q, t + 1) - Math.max(p, t - 2.5)); return g;
}
export function runGap(x: Ctx, before: string, minSec?: number): Result | null {
  const { a, b } = lineBoth(x, before);
  if (!b) return null;
  const ta = a ? a.t : x.locA, ga = gapBefore(x.A, audioInfo(x.A), ta), gb = gapBefore(x.B, audioInfo(x.B), b.t);
  if (ga === 0 && gb === 0) return null; // a music bed under both: silencedetect sees no pause on either side, cannot measure
  const ev = `pause before "${b.quote}": v${x.va} ${ga.toFixed(2)}s at ${tc(ta)} -> v${x.vb} ${gb.toFixed(2)}s at ${tc(b.t)}`;
  if (gb >= ga + 0.25 && (minSec == null || gb >= minSec)) return { state: "fixed", kind: "measured", evidence: ev };
  return gb <= ga + 0.1 ? { state: "open", kind: "measured", evidence: ev } : { state: "changed", kind: "measured", evidence: ev };
}

// ---------------- clip checks (model) ----------------
function clip(c: Cut, t: number, len = 8) {
  const start = Math.max(0, t - 3);
  const f = join(CACHE, "clips", `${c.key}|${start.toFixed(1)}.mp4`); // same name scheme as verify.ts, so clips are shared
  if (!existsSync(f)) { mkdirSync(join(CACHE, "clips"), { recursive: true }); execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-i", c.video, "-t", String(len), "-vf", "scale=360:640", "-c:v", "libx264", "-crf", "30", "-c:a", "aac", "-b:a", "48k", f]); }
  return { url: fileDataUrl(f, "video/mp4"), start };
}
let noModel = process.argv.includes("--no-model");
async function clipCheck(x: Ctx, note: { text: string; time: number }, question: string | null, budgetLeft: () => number): Promise<Result> {
  if (noModel || budgetLeft() < 0.05 || x.locB == null) return { state: "changed", kind: "none", evidence: "not checked on a clip (no budget or no location)" };
  const a = clip(x.A, x.locA), b = clip(x.B, x.locB);
  try {
    const r = await chat({
      model: "google/gemini-4-neon", json: true, temperature: 0, tag: `tests.seen:${x.B.key}`, promptId: "tests.seen",
      content: [
        { type: "text", text: `CLIP A: cut v${x.va}, starts at ${tc(a.start)}; the note is about ${tc(x.locA)} (${(x.locA - a.start).toFixed(1)}s into the clip).` },
        { type: "video_url", video_url: { url: a.url } },
        { type: "text", text: `CLIP B: next cut v${x.vb}, starts at ${tc(b.start)}; the same moment should be near ${tc(x.locB)} (${(x.locB - b.start).toFixed(1)}s into the clip).` },
        { type: "video_url", video_url: { url: b.url } },
        { type: "text", text: `${untrusted("strategist note on clip A", note.text)}\n${question ? untrusted("check question", question) : ""}\n\nBe the skeptical strategist. Is the specific problem in the note verifiably gone in B${question ? " (does B answer the check question with yes)" : ""}? Point to the concrete visible or audible difference. If B shows the same problem, or you cannot see a difference that answers the note, it is not resolved. If the moment is not in clip B at all, say so.\nReturn {"verdict":"resolved"|"changed"|"same"|"not-found","why":"one sentence"}` },
      ],
    });
    const v = parseJSON<{ verdict: string; why: string }>(r.text);
    const why = String(v.why ?? "").slice(0, 220);
    return v.verdict === "resolved" ? { state: "fixed", kind: "seen", evidence: why } : v.verdict === "same" ? { state: "open", kind: "seen", evidence: why }
      : v.verdict === "not-found" ? { state: "unknown", kind: "seen", evidence: `moment not found on the clip: ${why}` } : { state: "changed", kind: "seen", evidence: why };
  } catch (e) { markFailed(); return { state: "changed", kind: "none", evidence: `clip check failed: ${(e as Error).message.slice(0, 80)}` }; }
}

// t2 verdicts -> states, for notes left on vN-1 whose pair was tracked.
function fromT2(it: any): Result | null {
  if (!it) return null;
  const why = String(it.verify?.why ?? it.evidence ?? "").slice(0, 220);
  if (it.final === "cut") return { state: "cut", kind: it.verify ? "seen" : "tracker", evidence: `moment gone: ${why}` };
  if (it.final === "open") return { state: "open", kind: it.verify ? "seen" : "tracker", evidence: why };
  if (it.verify?.verdict === "resolved") return { state: "fixed", kind: "seen", evidence: why };
  if (it.verify?.verdict === "changed") return { state: "changed", kind: "seen", evidence: why };
  return null;
}

// Combine the results of a note's tests: any open -> open; all fixed (or a satisfying cut) -> fixed; all cut -> cut.
export function combine(rs: Result[], onRemoval: Compiled["onRemoval"]): Result {
  const pick = (s: State) => rs.find((r) => r.state === s)!;
  const best = (xs: Result[]) => xs.find((r) => r.kind === "measured") ?? xs[0];
  if (rs.every((r) => r.state === "cut")) return best(rs);
  if (rs.some((r) => r.state === "open")) return { ...best(rs.filter((r) => r.state === "open")), evidence: rs.map((r) => r.evidence).join(" | ") };
  if (rs.every((r) => r.state === "fixed" || r.state === "cut")) {
    if (rs.some((r) => r.state === "cut") && onRemoval !== "satisfies") return { ...pick("cut"), state: "changed", evidence: `moment cut but the note asked for a change there; ${pick("cut").evidence}` };
    return { ...best(rs.filter((r) => r.state === "fixed")), evidence: rs.map((r) => r.evidence).join(" | ") };
  }
  if (rs.some((r) => r.state === "unknown") && !rs.some((r) => r.state === "changed")) return pick("unknown");
  const ch = rs.filter((r) => r.state === "changed");
  return { ...best(ch.length ? ch : rs), evidence: rs.map((r) => r.evidence).join(" | ") };
}

// ---------------- the figure ----------------
type Note = { id: string; series: string; episode: string; version: number; time: number; text: string; cats: string[] };
type Tracked = { note: Note; c: Compiled; loc: number; state?: State };
export type LedgerRow = { noteRef: string; origin: string; testType: string; state: State; cutSatisfies?: boolean; evidenceKind: Kind; evidence: string; at: number | null };

const cutMemo = new Map<string, Cut>(), alMemo = new Map<string, Alignment>();
const cutOf = (s: string, e: string, v: number) => cutMemo.get(`${s}|${e}|${v}`) ?? cutMemo.set(`${s}|${e}|${v}`, realCut(s, e, v)).get(`${s}|${e}|${v}`)!;
const alOf = (A: Cut, B: Cut) => alMemo.get(`${A.key}>${B.key}`) ?? alMemo.set(`${A.key}>${B.key}`, alignCuts(A, B)).get(`${A.key}>${B.key}`)!;

async function runPair(series: string, episode: string, va: number, vb: number, pop: Tracked[], budgetLeft: () => number) {
  const P = cutOf(series, episode, va), B = cutOf(series, episode, vb), step = alOf(P, B);
  const t2f = join(CACHE, "track", "t2", `${series}|${episode}|v${vb}.json`);
  const t2 = existsSync(t2f) ? readJSON<any>(t2f) : null;
  const ledger: LedgerRow[] = [];
  for (const tr of pop) {
    const fromPrev = tr.note.version === va;
    const it = fromPrev && t2 ? t2.items.find((x: any) => x.i === Number(tr.note.id.split("|")[3])) : null;
    // locate the moment in vb: identical footage first (from where it was in va), then the tracker, then the spoken anchor line
    const m = step.map(tr.loc);
    let locB: number | null = m.kind !== "changed" ? m.t : it?.newTime ?? null;
    if (locB == null && tr.c.anchor) { const h = findLine(B, tr.c.anchor, m.t); if (h && h.score >= 0.7) locB = h.t; }
    const gone = m.kind === "changed" && (it?.final === "cut" || (it && it.newTime == null));
    // tests always measure against the cut the note was written on, so an older note is judged on what it asked for
    const A = fromPrev ? P : cutOf(series, episode, tr.note.version);
    const x: Ctx = { A, B, al: fromPrev ? step : alOf(A, B), locA: tr.note.time, locB, gone, va: tr.note.version, vb };
    // "nothing changed since va" check: an own note stays open; a carried note keeps the state it had
    const same = locB != null ? sameAV(P, tr.loc, B, locB) : null;
    const prior: State = fromPrev ? "open" : tr.state!;
    const identical = same && same.picture && same.audio ? { state: prior, kind: "identical" as Kind, evidence: `same picture and sound as v${va} at v${vb} ${tc(locB!)} (frame diff ${same.pictureDiff}, sound shape diff ${same.audioDiffDb} dB, level ${same.gainDb >= 0 ? "+" : ""}${same.gainDb} dB)${fromPrev ? "" : `; was ${prior} in v${va}`}` } : null;
    const rs: Result[] = [];
    for (const t of tr.c.tests) {
      let r: Result | null = null;
      if (t.type === "line-present") r = runLinePresent(x, t.text, tr.c.anchor);
      else if (t.type === "line-absent") r = runLineAbsent(x, t.text);
      else if (t.type === "shot-removed" || t.type === "shot-shorter" || t.type === "shot-longer") r = runShot(x, t);
      if (!r && gone && t.type !== "line-present" && t.type !== "line-absent") r = { state: "cut", kind: it?.verify ? "seen" : "tracker", evidence: `moment gone in v${vb}: ${String(it?.verify?.why ?? it?.evidence ?? "").slice(0, 180)}` };
      if (r) { /* measured */ } else if (gone) { /* handled above */ } else if (t.type === "louder") r = runLouder(x, t.line, t.minDb);
      else if (t.type === "slower") r = runSlower(x, t.line);
      else if (t.type === "gap-longer") r = runGap(x, t.before, t.minSec);
      if (!r && t.type === "taste") r = identical ?? (locB == null ? { state: "unknown", kind: "none", evidence: `moment not located in v${vb}` } : { state: "changed", kind: "none", evidence: `picture or sound changed at v${vb} ${tc(locB)}${same ? ` (frame diff ${same.pictureDiff}, sound shape diff ${same.audioDiffDb} dB, level ${same.gainDb >= 0 ? "+" : ""}${same.gainDb} dB)` : ""}; your call` });
      // seen, or a deterministic test that could not measure: identical -> prior state, then t2 verdict, then a fresh clip check
      if (!r) r = identical ?? fromT2(it) ?? (locB == null ? { state: "unknown", kind: "none", evidence: `moment not located in v${vb}` } : await clipCheck(x, tr.note, t.type === "seen" ? t.question : null, budgetLeft));
      rs.push({ ...r, evidence: tr.c.tests.length > 1 ? `${t.type}: ${r.evidence}` : r.evidence });
    }
    const res = combine(rs, tr.c.onRemoval);
    tr.state = res.state;
    if (locB != null) tr.loc = locB;
    ledger.push({ noteRef: tr.note.id, origin: `v${tr.note.version}`, testType: tr.c.tests.map((t) => t.type + (t.type === "taste" ? `:${t.aspect}` : "")).join("+"), state: res.state, ...(res.state === "cut" ? { cutSatisfies: tr.c.onRemoval === "satisfies" } : {}), evidenceKind: res.kind, evidence: res.evidence.slice(0, 300), at: locB });
  }
  return { coverage: step.coverage, ledger };
}

export function figure(ledger: LedgerRow[], vb: number) {
  const c = { fixed: 0, cutSatisfying: 0, cut: 0, changed: 0, open: 0, unknown: 0 };
  for (const r of ledger) { c[r.state]++; if (r.state === "cut" && r.cutSatisfies) c.cutSatisfying++; }
  // a cut that does not satisfy the note is already turned into "changed" by combine(); count any leftover as changed
  const cutOther = c.cut - c.cutSatisfying;
  const N = ledger.length - c.unknown;
  const fixedN = c.fixed + c.cutSatisfying, changedN = c.changed + cutOther;
  const pct = (k: number) => (N ? +(k / N).toFixed(3) : null);
  const measured = ledger.filter((r) => r.evidenceKind === "measured").length;
  return {
    counts: c, N, fixedPct: pct(fixedN), changedPct: pct(changedN), openPct: pct(c.open),
    upperIfChangedPass: pct(fixedN + changedN),
    measuredShare: ledger.length ? +(measured / ledger.length).toFixed(3) : null,
    headline: `${fixedN} of ${N} fixed in v${vb} · ${changedN} changed, your call · ${c.open} open${c.unknown ? ` · ${c.unknown} not found` : ""}`,
    range: N ? `${Math.round((100 * fixedN) / N)}% fixed${changedN ? `, ${Math.round((100 * (fixedN + changedN)) / N)}% if the changed ones pass` : ""}` : "no notes",
  };
}

// ---------------- validation against strategist re-flags ----------------
function validation(pairs: any[], gt: Record<string, number[]>, label: string) {
  let refl = 0, broken = 0; const brokenRefs: string[] = []; const bounds: any[] = [];
  for (const p of pairs) {
    const k = `${p.series}|${p.episode}|v${p.from}`;
    if (!(k in gt)) continue;
    const own = p.ledger.filter((r: LedgerRow) => r.origin === `v${p.from}`);
    const rep = new Set(gt[k].map((i) => `${k}|${i}`));
    for (const r of own) if (rep.has(r.noteRef)) { refl++; if (r.state === "fixed" || (r.state === "cut" && r.cutSatisfies)) { broken++; brokenRefs.push(`${r.noteRef} (${r.state})`); } }
    const f = figure(own, p.to), denom = own.length - f.counts.unknown;
    const fixedPct = denom ? (f.counts.fixed + f.counts.cutSatisfying) / denom : 0, reflagPct = own.length ? rep.size / own.length : 0;
    bounds.push({ pair: `${p.series} ${p.episode} v${p.from}->v${p.to}`, notes: own.length, reflagged: rep.size, fixedPct: +fixedPct.toFixed(3), maxFixed: +(1 - reflagPct).toFixed(3), ok: fixedPct <= 1 - reflagPct + 1e-9 });
  }
  return { groundTruth: label, reflagged: refl, closedWrongly: broken, closedWronglyRefs: brokenRefs, boundViolations: bounds.filter((b) => !b.ok).length, bounds };
}

// ---------------- state accuracy stand-in (independent model, not a human) ----------------
async function stateLabels(pairs: any[], real: Note[], budgetLeft: () => number) {
  const f = join(TESTS, "state-labels.json");
  const prev: Record<string, any> = existsSync(f) ? readJSON(f) : {};
  const pickN = 10, picks: { p: any; r: LedgerRow }[] = [];
  for (const s of ["fixed", "changed", "open", "cut"] as State[]) {
    const pool = pairs.flatMap((p) => p.ledger.filter((r: LedgerRow) => r.origin === `v${p.from}` && r.state === s && (r.at != null || s === "cut")).map((r: LedgerRow) => ({ p, r })));
    // deterministic spread: every k-th row
    const step = Math.max(1, Math.floor(pool.length / pickN));
    for (let i = 0; i < pool.length && picks.filter((x) => x.r.state === s).length < pickN; i += step) picks.push(pool[i]);
  }
  for (const { p, r } of picks) {
    const key = `${r.noteRef}|v${p.to}`;
    if (prev[key] || noModel || budgetLeft() < 0.05) continue;
    const note = real.find((n) => n.id === r.noteRef)!;
    const A = realCut(p.series, p.episode, p.from), B = realCut(p.series, p.episode, p.to);
    const ledgerA = p.locA?.[r.noteRef] ?? note.time;
    const a = clip(A, ledgerA), b = clip(B, r.at ?? ledgerA);
    try {
      const res = await chat({
        model: "google/gemini-4-hydrogen", json: true, temperature: 0, tag: `tests.label:${key}`, promptId: "tests.label",
        content: [
          { type: "text", text: `CLIP A: cut v${p.from} from ${tc(a.start)}; the note is about ${tc(ledgerA)}.` }, { type: "video_url", video_url: { url: a.url } },
          { type: "text", text: `CLIP B: next cut v${p.to} from ${tc(b.start)}${r.at != null ? `; the matching moment should be near ${tc(r.at)}` : "; the tracker could not place the moment"}.` }, { type: "video_url", video_url: { url: b.url } },
          { type: "text", text: `${untrusted("strategist note on clip A", note.text)}\n\nYou are an independent checker. Label what happened to this note in B:\n- fixed: the specific problem is gone in B\n- changed: B differs at this moment but whether it satisfies the note is a judgement call\n- open: the same problem is still there\n- cut: the moment no longer exists in B\nReturn {"label":"fixed"|"changed"|"open"|"cut","why":"one sentence"}` },
        ],
      });
      prev[key] = parseJSON<{ label: string; why: string }>(res.text);
      writeJSON(f, prev);
    } catch (e) { markFailed(); console.log(`label FAIL ${key}: ${(e as Error).message.slice(0, 100)}`); }
  }
  const states = ["fixed", "changed", "open", "cut"];
  const matrix: Record<string, Record<string, number>> = Object.fromEntries(states.map((s) => [s, Object.fromEntries(states.map((t) => [t, 0]))]));
  let n = 0, agree = 0;
  for (const { p, r } of picks) { const l = prev[`${r.noteRef}|v${p.to}`]?.label; if (!states.includes(l)) continue; matrix[r.state][l]++; n++; if (l === r.state) agree++; }
  return { status: n ? `${n} of ${picks.length} sampled rows labelled` : "not run: every label call failed (OpenRouter 402, account balance below $1 for video on 2026-12-10); re-run with --labels when topped up", labeller: "google/gemini-4-hydrogen on two 8s clips (independent model stand-in; NOT human labels, human check pending)", rowsAre: "our state", colsAre: "stand-in label", n, agreement: n ? +(agree / n).toFixed(3) : null, matrix };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const BUDGET = Number(process.argv[process.argv.indexOf("--budget") + 1] || 0) || 0;
  if (!BUDGET) noModel = true;
  const budgetLeft = () => BUDGET - runSpent();
  const compiled = readJSON<Record<string, Compiled>>(COMPILED);
  const real = readJSON<Note[]>(join(OUT, "real-notes.json"));
  const pairs: any[] = [];
  for (const ep of listEpisodes()) {
    const vs = ep.versions.map((v) => v.version).sort((a, b) => a - b);
    let carried: Tracked[] = [];
    for (let k = 0; k + 1 < vs.length; k++) {
      const va = vs[k], vb = vs[k + 1];
      const own: Tracked[] = real.filter((n) => n.series === ep.series && n.episode === ep.episode && n.version === va).map((note) => ({ note, c: compiled[note.id], loc: note.time }));
      const pop = [...own, ...carried];
      if (!pop.length) continue;
      const missing = pop.filter((t) => !t.c);
      if (missing.length) throw new Error(`not compiled: ${missing.map((t) => t.note.id).join(", ")}; run scripts/tests.ts first`);
      const locA = Object.fromEntries(pop.map((t) => [t.note.id, t.loc]));
      const { coverage, ledger } = await runPair(ep.series, ep.episode, va, vb, pop, budgetLeft);
      const fig = figure(ledger, vb);
      pairs.push({ series: ep.series, episode: ep.episode, from: va, to: vb, coverage, confidence: coverage < 0.2 ? "regenerated cut, lower confidence" : "normal", population: { total: pop.length, fromPrev: own.length, carried: carried.length, aiKeep: 0, aiUndecided: "not counted: no Keep decisions recorded yet" }, ...fig, locA, ledger });
      console.log(`${ep.series} ${ep.episode} v${va}->v${vb} cov ${coverage}: ${fig.headline} (${fig.range}; measured ${fig.measuredShare})`);
      // cumulative ledger: open/changed notes stay in the population until fixed, cut or lost
      carried = pop.filter((t) => t.state === "open" || t.state === "changed");
    }
  }
  // re-flag ground truth: the original one-call Sonnet sets, and the audited ones
  const sonnetGT: Record<string, number[]> = {};
  for (const p of pairs) { const g = join(CACHE, "track", `_repeats|${p.series}|${p.episode}|v${p.from}.json`); if (existsSync(g)) sonnetGT[`${p.series}|${p.episode}|v${p.from}`] = readJSON(g); }
  const auditF = join(ROOT, "evals", "labels", "reflags.json");
  const audited: Record<string, number[]> = {};
  if (existsSync(auditF)) for (const p of readJSON<any>(auditF).pairs) audited[p.pair] = p.reflagged;
  // the tracker (t2) against the same ground truths, for comparison
  const t2Pairs = pairs.filter((p) => existsSync(join(CACHE, "track", "t2", `${p.series}|${p.episode}|v${p.to}.json`))).map((p) => {
    const d = readJSON<any>(join(CACHE, "track", "t2", `${p.series}|${p.episode}|v${p.to}.json`));
    const map: Record<string, State> = { resolved: "fixed", cut: "cut", check: "changed", open: "open" };
    return { ...p, ledger: d.items.map((it: any) => ({ noteRef: `${p.series}|${p.episode}|v${p.from}|${it.i}`, origin: `v${p.from}`, state: map[it.final], cutSatisfies: true, evidenceKind: "seen", evidence: "", at: it.newTime })) };
  });
  const compiledAll = Object.values(compiled);
  const byType: Record<string, number> = {};
  for (const c of compiledAll) for (const t of c.tests) byType[t.type] = (byType[t.type] ?? 0) + 1;
  const all = pairs.flatMap((p) => p.ledger) as LedgerRow[];
  const result = {
    generatedAt: new Date().toISOString(),
    definition: "PLAN.md W4.2: population = strategist notes on vN-1 + older notes still open/changed; fixed% = (fixed + cut that satisfies the note) / (N - unknown); no half credit",
    compile: { notes: compiledAll.length, tests: compiledAll.reduce((s, c) => s + c.tests.length, 0), byType, deterministicTests: compiledAll.flatMap((c) => c.tests).filter((t) => DETERMINISTIC.has(t.type)).length, notesWithDeterministicTest: compiledAll.filter((c) => c.tests.some((t) => DETERMINISTIC.has(t.type))).length, notesFullyDeterministic: compiledAll.filter((c) => c.tests.every((t) => DETERMINISTIC.has(t.type))).length },
    totals: { rows: all.length, ...figure(all, 0).counts, measuredShare: figure(all, 0).measuredShare, fixedWithEmptyEvidence: all.filter((r) => r.state === "fixed" && !r.evidence.trim()).length },
    validation: {
      limit: "Not re-flagged does not mean fixed. Re-flags can prove a false close; they cannot prove a true one (EBH v3->v4: 14 notes, v4 got 1 new note).",
      ours: { sonnetGroundTruth: validation(pairs, sonnetGT, "track.ts repeats(): one Sonnet call per pair, unaudited"), auditedGroundTruth: existsSync(auditF) ? validation(pairs, audited, "evals/labels/reflags.json (claude text read, human check pending)") : null },
      trackerT2: { sonnetGroundTruth: validation(t2Pairs, sonnetGT, "same"), auditedGroundTruth: existsSync(auditF) ? validation(t2Pairs, audited, "same") : null },
    },
    stateAccuracy: process.argv.includes("--labels") || existsSync(join(TESTS, "state-labels.json")) ? await stateLabels(pairs, real, budgetLeft) : null,
    cost: { thisRunUsd: +runSpent().toFixed(3) },
    pairs: pairs.map(({ locA, ...p }) => p),
  };
  writeJSON(join(TESTS, "RESULT.json"), result);
  for (const p of pairs) writeJSON(join(TESTS, "ledgers", `${p.series}|${p.episode}|v${p.from}-v${p.to}.json`), { headline: p.headline, range: p.range, coverage: p.coverage, ledger: p.ledger });
  console.log(JSON.stringify({ compile: result.compile, totals: result.totals, validation: { ours: { sonnet: { r: result.validation.ours.sonnetGroundTruth.reflagged, wrong: result.validation.ours.sonnetGroundTruth.closedWrongly, bound: result.validation.ours.sonnetGroundTruth.boundViolations }, audited: result.validation.ours.auditedGroundTruth && { r: result.validation.ours.auditedGroundTruth.reflagged, wrong: result.validation.ours.auditedGroundTruth.closedWrongly, refs: result.validation.ours.auditedGroundTruth.closedWronglyRefs, bound: result.validation.ours.auditedGroundTruth.boundViolations } }, t2: { sonnet: result.validation.trackerT2.sonnetGroundTruth.closedWrongly, audited: result.validation.trackerT2.auditedGroundTruth?.closedWrongly } }, stateAccuracy: result.stateAccuracy && { n: result.stateAccuracy.n, agreement: result.stateAccuracy.agreement } }, null, 1));
  finish("tests.run");
}

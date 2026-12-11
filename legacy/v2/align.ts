// Deterministic time alignment between two cuts of the same episode.
// Frames at 4 fps, 18x32 grey, zero-mean/unit-norm; DTW with skip penalties for cut-out / new material.
// Returns map(t in vA) -> { t in vB, sim } where sim ~ 1 means the same picture, < ~0.6 means regenerated or gone.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MEDIA, CACHE } from "../../scripts/lib.ts";

const FPS = 4, W = 18, H = 32;

function frames(series: string, episode: string, v: number): Float32Array[] {
  const cache = join(CACHE, "frames", `${series}|${episode}|v${v}.bin`);
  let buf: Buffer;
  if (existsSync(cache)) buf = readFileSync(cache);
  else {
    buf = execFileSync("ffmpeg", ["-v", "error", "-i", join(MEDIA, series, episode, `v${v}.mp4`), "-vf", `fps=${FPS},scale=${W}:${H},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 });
    execFileSync("mkdir", ["-p", join(CACHE, "frames")]);
    writeFileSync(cache, buf);
  }
  const n = Math.floor(buf.length / (W * H)), out: Float32Array[] = [];
  for (let i = 0; i < n; i++) {
    const f = new Float32Array(W * H); let m = 0;
    for (let k = 0; k < W * H; k++) { f[k] = buf[i * W * H + k]; m += f[k]; }
    m /= W * H; let s = 0;
    for (let k = 0; k < W * H; k++) { f[k] -= m; s += f[k] * f[k]; }
    s = Math.sqrt(s) || 1; for (let k = 0; k < W * H; k++) f[k] /= s;
    out.push(f);
  }
  return out;
}
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k] * b[k]; return s; };

export function align(series: string, episode: string, va: number, vb: number) {
  const A = frames(series, episode, va), B = frames(series, episode, vb);
  const n = A.length, m = B.length, SKIP = 0.9;
  const sim = Array.from({ length: n }, (_, i) => Float32Array.from({ length: m }, (_, j) => dot(A[i], B[j])));
  // cost = 1 - sim on a match; SKIP on dropping a frame from either side
  const D = Array.from({ length: n + 1 }, () => new Float32Array(m + 1).fill(Infinity));
  const P = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i && j) { const c = D[i - 1][j - 1] + (1 - sim[i - 1][j - 1]); if (c < D[i][j]) { D[i][j] = c; P[i][j] = 1; } }
    if (i) { const c = D[i - 1][j] + SKIP; if (c < D[i][j]) { D[i][j] = c; P[i][j] = 2; } }
    if (j) { const c = D[i][j - 1] + SKIP; if (c < D[i][j]) { D[i][j] = c; P[i][j] = 3; } }
  }
  const pairs: [number, number][] = [];
  for (let i = n, j = m; i || j;) {
    const p = P[i][j];
    if (p === 1) { pairs.push([i - 1, j - 1]); i--; j--; } else if (p === 2) i--; else j--;
  }
  pairs.reverse();
  const matchOf = new Int32Array(n).fill(-1);
  for (const [i, j] of pairs) matchOf[i] = j;
  // best global match too, for moved shots (DTW is monotonic; a moved shot shows up here)
  return {
    map(t: number) {
      const i = Math.min(n - 1, Math.max(0, Math.round(t * FPS)));
      // nearest aligned frame within ±1s
      for (let d = 0; d <= FPS; d++) for (const k of [i + d, i - d]) if (k >= 0 && k < n && matchOf[k] >= 0) {
        const j = matchOf[k];
        if (sim[k][j] > 0.8) return { t: +(j / FPS + (i - k) / FPS).toFixed(2), sim: +sim[k][j].toFixed(3), kind: "same" as const };
      }
      let bj = 0; for (let j = 1; j < m; j++) if (sim[i][j] > sim[i][bj]) bj = j;
      return { t: +(bj / FPS).toFixed(2), sim: +sim[i][bj].toFixed(3), kind: sim[i][bj] > 0.8 ? ("moved" as const) : ("changed" as const) };
    },
    coverage: +(pairs.filter(([i, j]) => sim[i][j] > 0.8).length / n).toFixed(3),
    // runs of identical footage: [aStart, aEnd, bStart, bEnd] in seconds, >= 1s long
    segments() {
      const good = pairs.filter(([i, j]) => sim[i][j] > 0.8);
      const runs: [number, number, number, number][] = [];
      for (const [i, j] of good) {
        const r = runs[runs.length - 1];
        if (r && i - r[1] * FPS <= 2 && j - r[3] * FPS <= 2) { r[1] = i / FPS; r[3] = j / FPS; }
        else runs.push([i / FPS, i / FPS, j / FPS, j / FPS]);
      }
      return runs.filter((r) => r[1] - r[0] >= 1).map((r) => [r[0], r[1] + 1 / FPS, r[2], r[3] + 1 / FPS].map((x) => +x.toFixed(2)));
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [series, episode, va, vb, ...ts] = process.argv.slice(2);
  const a = align(series, episode, +va, +vb);
  console.log("coverage", a.coverage, JSON.stringify(a.segments()));
  for (const t of ts) console.log(t, a.map(+t));
}

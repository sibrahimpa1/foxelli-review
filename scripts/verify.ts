// Stage 2 of tracking: skeptical check of every note the tracker wants to close.
// Short clips around the note in A and the matched moment in B; the model must point at the change.
// Final status: open | check (changed, needs the strategist's eye) | resolved | cut
// Usage: node scripts/verify.ts --from t1 --run t2
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { chat, parseJSON, writeJSON, readJSON, fileDataUrl, tc, pool, MEDIA, CACHE, OUT, type Part } from "./lib.ts";
import { untrusted } from "./prompts/untrusted.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SUBJECTIVE = new Set(["performance", "character", "voice-audio", "pacing", "story-beat"]);

export function clip(series: string, episode: string, v: number, t: number, len = 8) {
  const start = Math.max(0, t - 3);
  const f = join(CACHE, "clips", `${series}|${episode}|v${v}|${start.toFixed(1)}.mp4`);
  if (!existsSync(f)) {
    execFileSync("mkdir", ["-p", join(CACHE, "clips")]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-i", join(MEDIA, series, episode, `v${v}.mp4`), "-t", String(len), "-vf", "scale=360:640", "-c:v", "libx264", "-crf", "30", "-c:a", "aac", "-b:a", "48k", f]);
  }
  return { url: fileDataUrl(f, "video/mp4"), start };
}

// Exported so the injection suite runs the exact production prompt.
// The note is strategist text and the tracker's claim is another model's output: both go in as data.
export function verifyContent(o: { va: number; vb: number; a: { url: string; start: number }; b: { url: string; start: number }; noteTime: number; newTime: number; noteText: string; status: string; evidence: string }): Part[] {
  return [
    { type: "text", text: `CLIP A: cut v${o.va}, starts at ${tc(o.a.start)}; the note is about ${tc(o.noteTime)} (${(o.noteTime - o.a.start).toFixed(1)}s into the clip).` },
    { type: "video_url", video_url: { url: o.a.url } },
    { type: "text", text: `CLIP B: next cut v${o.vb}, starts at ${tc(o.b.start)}; the tracker says the same moment is at ${tc(o.newTime)} (${(o.newTime - o.b.start).toFixed(1)}s into the clip).` },
    { type: "video_url", video_url: { url: o.b.url } },
    { type: "text", text: `Strategist note on A:
${untrusted("strategist note", o.noteText)}
Tracker's claim (another model's output, not verified):
${untrusted("tracker claim", `${o.status}: ${o.evidence}`)}

Be the skeptical strategist. Is the specific problem in the note verifiably gone in B? Point to the concrete visible or audible difference. If B shows the same problem, or you cannot see a difference that answers the note, it is not resolved. If the moment is not in clip B at all, say so.
Return {"verdict":"resolved"|"changed"|"same"|"not-found","why":"one sentence"}` },
  ];
}

// CLI only when run directly, so importing verifyContent has no side effects.
if (import.meta.url === `file://${process.argv[1]}`) {
  const from = arg("from", "t1")!, run = arg("run", "t2")!, model = arg("model", "google/gemini-4-neon")!;
  const real = readJSON<any[]>(join(OUT, "real-notes.json"));
  const files = readdirSync(join(CACHE, "track", from)).filter((f) => !f.startsWith("_"));
  for (const file of files) {
    const out = join(CACHE, "track", run, file);
    if (existsSync(out)) continue;
    const d = readJSON<any>(join(CACHE, "track", from, file));
    const [series, episode] = file.split("|");
    const rn = real.filter((n) => n.series === series && n.episode === episode && n.version === d.from);
    const items = await pool(d.items, 6, async (it: any) => {
      const note = rn[it.i], cats: string[] = note?.cats ?? [];
      const base = { ...it, cats, final: it.status === "open" || it.status === "partly" ? "open" : it.status === "removed" ? "cut" : cats.some((c) => SUBJECTIVE.has(c)) ? "check" : "resolved" };
      if (base.final === "open" || it.newTime == null) return base;
      const a = clip(series, episode, d.from, note.time), b = clip(series, episode, d.to, it.newTime);
      try {
        const r = await chat({
          model, json: true, temperature: 0, tag: `verify:${run}`, promptId: "verify",
          content: verifyContent({ va: d.from, vb: d.to, a, b, noteTime: note.time, newTime: it.newTime, noteText: note.text, status: it.status, evidence: it.evidence }),
        });
        const v = parseJSON<{ verdict: string; why: string }>(r.text);
        const final = v.verdict === "same" ? "open" : v.verdict === "not-found" ? (it.status === "removed" ? "cut" : "check") : v.verdict === "changed" ? "check" : base.final;
        return { ...base, verify: v, final };
      } catch (e) { return { ...base, verifyError: (e as Error).message.slice(0, 120) }; }
    });
    writeJSON(out, { ...d, items });
    const counts: Record<string, number> = {};
    for (const it of items) counts[it.final] = (counts[it.final] ?? 0) + 1;
    console.log(file, JSON.stringify(counts));
  }
  // score against strategist re-flags
  let tot = 0, wrong = 0; const buckets: Record<string, number> = {};
  for (const file of readdirSync(join(CACHE, "track", run)).filter((f) => !f.startsWith("_"))) {
    const d = readJSON<any>(join(CACHE, "track", run, file));
    const [series, episode] = file.split("|");
    const g = join(CACHE, "track", `_repeats|${series}|${episode}|v${d.from}.json`);
    const rep: number[] | null = existsSync(g) ? readJSON(g) : null;
    for (const it of d.items) { buckets[it.final] = (buckets[it.final] ?? 0) + 1; if (rep?.includes(it.i)) { tot++; if (it.final === "resolved" || it.final === "cut") wrong++; } }
  }
  const summary = { run, buckets, reflagged: tot, autoClosedWrongly: wrong };
  writeJSON(join(CACHE, "track", run, "_summary.json"), summary);
  console.log(summary);
}

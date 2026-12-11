// reviewEpisode(file) is the whole review, used by the web app and by the eval alike.
// A fixed workflow, not an agent: probe -> one ffmpeg decode -> detectors + parallel model views -> merge.
// Every view is independent; a failed view is named in the result and the rest still returns.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS, PIPELINE_VERSION, STEPS, TRANSCRIPT_CONTEXT } from "./config.ts";
import { detect } from "./detectors.ts";
import { Gateway, type CallCache, type Part } from "./gateway.ts";
import { chunkPlan, cutChunk, dataUrl, prepare, probe, slowedClip } from "./media.ts";
import { merge } from "./merge.ts";
import { audioTask, COMMON, guideBlock, PROMPT_IDS, shotsTask, slowedTask, watchTask } from "./prompts.ts";
import { AudioOutput, ViewOutput, type AudioLine, type Progress, type ReviewResult, type Source, type ViewNote, type ViewStatus } from "./schema.ts";
import { LIVE_GUIDE } from "./guides.ts";

export { ReviewRefused } from "./media.ts";

export type ReviewOptions = {
  onProgress?: (p: Progress) => void;
  guide?: string; // house guide; the eval passes the leave-one-series-out guide
  noModels?: boolean; // deterministic detectors only, $0
  cache?: CallCache;
  apiKey?: string;
  signal?: AbortSignal;
  id?: string; // precomputed sha256 of the file
};

export async function hashFile(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export async function reviewEpisode(file: string, opts: ReviewOptions = {}): Promise<ReviewResult> {
  const t0 = Date.now();
  const emit = opts.onProgress ?? (() => {});
  const bytes = (await stat(file)).size;
  emit({ type: "stage", stage: "probe", detail: "Checking the file" });
  const p = await probe(file, bytes);
  const id = opts.id ?? (await hashFile(file));
  const dir = await mkdtemp(join(tmpdir(), "review-"));
  try {
    emit({ type: "stage", stage: "prep", detail: "Measuring shots, sound and picture" });
    const { proxy, audio, signals } = await prepare(file, p, dir);
    const findings = detect(signals, p.hasAudio);
    const volumeJumps = findings.filter((f) => f.why.includes("LU")).length;
    emit({ type: "stage", stage: "measured", detail: `${signals.shots.length + 1} shots, ${volumeJumps} volume jumps, ${signals.freezes.length} freezes, ${signals.glitchWindows.length} sudden changes inside shots` });

    const gw = new Gateway({ reviewId: id.slice(0, 12), cache: opts.cache, apiKey: opts.noModels ? undefined : (opts.apiKey ?? process.env.OPENROUTER_API_KEY), deadline: t0 + LIMITS.deadlineMs, signal: opts.signal });
    const views: { source: Source; notes: ViewNote[] }[] = [];
    const statuses: ViewStatus[] = [];
    let lines: AudioLine[] = [];
    const guide = guideBlock(opts.guide ?? LIVE_GUIDE);

    const runView = async (name: string, source: Source, fn: () => Promise<ViewNote[]>) => {
      const s0 = Date.now();
      const c0 = gw.costUsd;
      try {
        // no key: fail every view at once instead of cutting clips no model will see
        if (!gw.hasKey) throw new Error("no model key configured");
        const notes = await fn();
        views.push({ source, notes });
        const st = { name, ok: true, ms: Date.now() - s0, costUsd: gw.costUsd - c0, notes: notes.length };
        statuses.push(st);
        emit({ type: "view", view: st });
      } catch (e) {
        const st = { name, ok: false, ms: Date.now() - s0, costUsd: gw.costUsd - c0, notes: 0, error: (e as Error).message.slice(0, 160) };
        statuses.push(st);
        emit({ type: "view", view: st });
      }
    };

    if (!opts.noModels) {
      emit({ type: "stage", stage: "views", detail: "Watching the episode" });
      const chunks = chunkPlan(p.duration);
      const jobs: Promise<void>[] = [];
      const heartbeat = setInterval(() => emit({ type: "heartbeat" }), 8000);
      let audioDone: Promise<void> = Promise.resolve();
      if (audio) {
        jobs.push(audioDone = runView("audio", "audio", async () => {
          const out = await gw.json({
            step: "audio", promptId: PROMPT_IDS.audio, cfg: STEPS.audio, schema: AudioOutput, mediaSeconds: p.duration,
            content: [{ type: "text", text: COMMON + "\n\nThis call has sound only, no picture." }, { type: "input_audio", input_audio: { data: (await dataUrl(audio, "audio/mpeg")).split(",")[1], format: "mp3" } }, { type: "text", text: audioTask({ duration: p.duration, silences: signals.silences }) }],
          });
          lines = out.lines;
          return out.notes;
        }));
      }
      for (const [i, c] of chunks.entries()) {
        const label = chunks.length > 1 ? ` ${i + 1}/${chunks.length}` : "";
        const clip = chunks.length > 1 ? cutChunk(proxy, c.start, c.end, join(dir, `chunk${i}.mp4`)) : Promise.resolve(proxy);
        for (const mode of ["watch", "shots"] as const) {
          jobs.push(runView(`${mode}${label}`, mode, async () => {
            const video: Part = { type: "video_url", video_url: { url: await dataUrl(await clip, "video/mp4") } };
            if (TRANSCRIPT_CONTEXT) await audioDone;
            const task = (mode === "watch" ? watchTask : shotsTask)({ from: c.start, to: c.end, duration: p.duration, shots: signals.shots, lines: TRANSCRIPT_CONTEXT ? lines : [] });
            const out = await gw.json({ step: `${mode}${label}`, promptId: PROMPT_IDS[mode], cfg: STEPS[mode], schema: ViewOutput, mediaSeconds: c.end - c.start, content: [{ type: "text", text: COMMON + "\n\n" + guide }, video, { type: "text", text: task }] });
            // a chunk reviews only its own part; drop notes the model placed outside it
            return out.notes.filter((n) => n.t >= c.start - 1 && n.t <= c.end + 1);
          }));
        }
      }
      if (signals.glitchWindows.length) {
        jobs.push(runView("slowed", "slowed", async () => {
          const ws = signals.glitchWindows;
          const clips = await Promise.all(ws.map((w, i) => slowedClip(file, w.start, w.end, join(dir, `slow${i}.mp4`))));
          const content: Part[] = [{ type: "text", text: COMMON }];
          for (const [i, c] of clips.entries()) content.push({ type: "text", text: `clip ${i + 1}` }, { type: "video_url", video_url: { url: await dataUrl(c, "video/mp4") } });
          content.push({ type: "text", text: slowedTask(ws) });
          const out = await gw.json({ step: "slowed", promptId: PROMPT_IDS.slowed, cfg: STEPS.slowed, schema: ViewOutput, mediaSeconds: ws.reduce((a, w) => a + 4 * (w.end - w.start), 0), content });
          return out.notes.filter((n) => ws.some((w) => n.t >= w.start - 0.5 && n.t <= w.end + 0.5));
        }));
      }
      await Promise.all(jobs);
      clearInterval(heartbeat);
    }

    emit({ type: "stage", stage: "merge", detail: "Merging and placing notes" });
    const { notes, more } = merge({ views, findings, shots: signals.shots, duration: p.duration });
    const partial = statuses.filter((s) => !s.ok).map((s) => s.name);
    if (opts.noModels) partial.push("model views (not run)");
    const result: ReviewResult = {
      id, version: PIPELINE_VERSION, createdAt: new Date().toISOString(),
      file: { duration: p.duration, width: p.width, height: p.height, bytes },
      notes, more, views: statuses.sort((a, b) => a.name.localeCompare(b.name)), partial, signals,
      counts: { shots: signals.shots.length + 1, dialogueLines: lines.length, volumeJumps, glitchWindows: signals.glitchWindows.length },
      costUsd: Number(gw.costUsd.toFixed(4)), ms: Date.now() - t0, trace: gw.trace,
    };
    emit({ type: "result", result });
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

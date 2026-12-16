// reviewEpisode(file) is the whole review, used by the web app and by the eval alike.
// A fixed workflow, not an agent: probe -> one ffmpeg decode -> detectors + parallel model views -> merge.
// Every view is independent; a failed view is named in the result and the rest still returns.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECK, COMBINE, EDIT, EDIT_VIDEO, GAP, LEDGER, LIMITS, OBSERVERS, PIPELINE_VERSION, SHAPE, STEPS, TRANSCRIPT_CONTEXT, VERIFY, VIEWS } from "./config.ts";
import { detect } from "./detectors.ts";
import { Gateway, type CallCache, type Part } from "./gateway.ts";
import { chunkPlan, cutChunk, dataUrl, prepare, probe, slowedClip } from "./media.ts";
import { applyEdit, maxNotes } from "./edit.ts";
import { applyCheck } from "./check.ts";
import { merge, oneSentence, plain } from "./merge.ts";
import { audioTask, combineTask, COMMON, compareTask, dialogueTask, editTask, gapTask, ledgerTask, guideBlock, OBSERVE_INTRO, observeTask, wholeTask, checkTask, PROMPT_IDS, shotsTask, slowedTask, verifyTask, visualTask, voiceTask, watchTask } from "./prompts.ts";
import { AudioOutput, CheckOutput, CombineOutput, EditOutput, ObserveOutput, WholeOutput, LedgerOutput, ShotsOutput, VerifyOutput, ViewOutput, type AudioLine, type Progress, type ReviewResult, type Source, type ViewNote, type ViewStatus } from "./schema.ts";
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
  name?: string; // the uploaded file's name: the editor reads it for the episode number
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
    const observed: (ObserveOutput | null)[][] = OBSERVERS.map(() => []);
    let whole: WholeOutput | null = null;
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

    let clips: Promise<string>[] = [];
    let chunkList: { start: number; end: number }[] = [];
    const clipPart = async (i: number): Promise<Part> => ({ type: "video_url", video_url: { url: await dataUrl(await clips[i], "video/mp4") } });
    if (!opts.noModels) {
      emit({ type: "stage", stage: "views", detail: "Watching the episode" });
      const chunks = chunkPlan(p.duration);
      clips = chunks.map((c, i) => (chunks.length > 1 ? cutChunk(proxy, c.start, c.end, join(dir, `chunk${i}.mp4`)) : Promise.resolve(proxy)));
      chunkList = chunks;
      const jobs: Promise<void>[] = [];
      const heartbeat = setInterval(() => emit({ type: "heartbeat" }), 8000);
      let audioDone: Promise<void> = Promise.resolve();
      let heard = false; // the sound-only pass finished, so an empty transcript means nobody speaks
      if (audio) {
        jobs.push(audioDone = runView("audio", "audio", async () => {
          const out = await gw.json({
            step: "audio", promptId: PROMPT_IDS.audio, cfg: STEPS.audio, schema: AudioOutput, mediaSeconds: p.duration,
            content: [{ type: "text", text: COMMON + "\n\nThis call has sound only, no picture." }, { type: "input_audio", input_audio: { data: (await dataUrl(audio, "audio/mpeg")).split(",")[1], format: "mp3" } }, { type: "text", text: audioTask({ duration: p.duration, silences: signals.silences }) }],
          });
          lines = out.lines;
          heard = true;
          return out.notes;
        }));
      }
      for (const [i, c] of chunks.entries()) {
        const label = chunks.length > 1 ? ` ${i + 1}/${chunks.length}` : "";
        const clip = clips[i];
        for (const mode of VIEWS) {
          if (mode === "dialogue" && !audio) continue; // nothing is said
          jobs.push(runView(`${mode}${label}`, mode === "shots2" ? "shots" : mode, async () => {
            const video: Part = { type: "video_url", video_url: { url: await dataUrl(await clip, "video/mp4") } };
            const withLines = TRANSCRIPT_CONTEXT || mode === "dialogue";
            if (withLines) await audioDone;
            if (mode === "dialogue" && heard && !lines.length) return []; // nobody speaks in this episode
            const task = { watch: watchTask, shots: shotsTask, shots2: shotsTask, voice: voiceTask, visual: visualTask, dialogue: dialogueTask }[mode]({ from: c.start, to: c.end, duration: p.duration, shots: signals.shots, lines: withLines ? lines : [] });
            const content: Part[] = [{ type: "text", text: COMMON + "\n\n" + guide }, video, { type: "text", text: task }];
            const base = { step: `${mode}${label}`, promptId: PROMPT_IDS[mode], cfg: STEPS[mode], mediaSeconds: c.end - c.start, content };
            const notes = mode === "shots" || mode === "shots2"
              ? await gw.json({ ...base, schema: ShotsOutput }).then((o) => [...o.shots.filter((v) => v.fails && v.text.trim()).map((v) => ({ t: v.t, kind: v.kind, severity: v.severity, text: v.text, fix: v.fix })), ...o.extra])
              : (await gw.json({ ...base, schema: ViewOutput })).notes;
            // a chunk reviews only its own part; drop notes the model placed outside it
            return notes.filter((n) => n.t >= c.start - 1 && n.t <= c.end + 1);
          }));
        }
      }
      // The observers: each piece described with sound by two different models that see no note and no guide, and
      // one neutral summary of the whole episode. They run beside the passes; the check after the editor reads them.
      if (CHECK && EDIT) {
        for (const [k, model] of OBSERVERS.entries()) for (const [i, c] of chunks.entries()) {
          jobs.push((async () => {
            const describe = async () => gw.json({
                step: `observe ${k + 1}${chunks.length > 1 ? ` ${i + 1}/${chunks.length}` : ""}`, promptId: PROMPT_IDS.observe, cfg: { ...STEPS.observe, model }, schema: ObserveOutput, mediaSeconds: c.end - c.start,
                content: [{ type: "text", text: OBSERVE_INTRO }, { type: "video_url", video_url: { url: await dataUrl(await clips[i], "video/mp4") } }, { type: "text", text: observeTask({ from: c.start, to: c.end, duration: p.duration }) }],
              });
            // one more try when the first times out or fails and there is time: a piece with one observer is checked
            // on that observer's word alone
            try { observed[k][i] = await describe(); } catch {
              try { observed[k][i] = t0 + LIMITS.deadlineMs - Date.now() > 300_000 ? await describe() : null; } catch { observed[k][i] = null; } // a piece nobody described is simply not checked
            }
          })());
        }
        jobs.push((async () => {
          try {
            whole = await gw.json({
              step: "whole", promptId: PROMPT_IDS.whole, cfg: STEPS.whole, schema: WholeOutput, mediaSeconds: p.duration,
              content: [{ type: "text", text: OBSERVE_INTRO }, { type: "video_url", video_url: { url: await dataUrl(proxy, "video/mp4") } }, { type: "text", text: wholeTask({ duration: p.duration }) }],
            });
          } catch { whole = null; }
        })());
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
      if (LEDGER) {
        // one ledger per piece, in parallel with the views; the compare step reads them all at once
        jobs.push(runView("character and continuity", "visual", async () => {
          const parts = await Promise.all(chunkList.map(async (c, i) => {
            const label = chunkList.length > 1 ? ` ${i + 1}/${chunkList.length}` : "";
            const out = await gw.json({ step: `ledger${label}`, promptId: PROMPT_IDS.ledger, cfg: STEPS.ledger, schema: LedgerOutput, mediaSeconds: c.end - c.start, content: [{ type: "text", text: COMMON }, await clipPart(i), { type: "text", text: ledgerTask({ from: c.start, to: c.end, duration: p.duration, shots: signals.shots }) }] });
            // overlapping pieces describe the same seconds twice; keep each piece's own middle
            const lo = i === 0 ? 0 : c.start + SHAPE.chunkOverlap / 2, hi = i === chunkList.length - 1 ? p.duration : c.end - SHAPE.chunkOverlap / 2;
            return out.shots.filter((r) => r.t >= lo && r.t < hi);
          }));
          const rows = parts.flat().sort((a, b) => a.t - b.t);
          if (!rows.length) return [];
          const out = await gw.json({ step: "compare", promptId: PROMPT_IDS.compare, cfg: STEPS.compare, schema: ViewOutput, mediaSeconds: 0, content: [{ type: "text", text: COMMON }, { type: "text", text: compareTask({ duration: p.duration, rows }) }] });
          return out.notes.filter((n) => n.kind === "character" || n.kind === "continuity");
        }));
      }
      await Promise.all(jobs);
      if (GAP && gw.hasKey) {
        emit({ type: "stage", stage: "views", detail: "Looking again for what the first round missed" });
        const first = views.flatMap((v) => v.notes);
        await Promise.all(chunkList.map((c, i) => {
          const label = chunkList.length > 1 ? ` ${i + 1}/${chunkList.length}` : "";
          return runView(`gap${label}`, "shots", async () => {
            const have = first.filter((n) => n.t >= c.start - 1 && n.t <= c.end + 1).sort((a, b) => a.t - b.t);
            const task = gapTask({ from: c.start, to: c.end, duration: p.duration, shots: signals.shots, lines: TRANSCRIPT_CONTEXT ? lines : [], have });
            const out = await gw.json({ step: `gap${label}`, promptId: PROMPT_IDS.gap, cfg: STEPS.gap, schema: ViewOutput, mediaSeconds: c.end - c.start, content: [{ type: "text", text: COMMON + "\n\n" + guide }, await clipPart(i), { type: "text", text: task }] });
            return out.notes.filter((n) => n.t >= c.start - 1 && n.t <= c.end + 1);
          });
        }));
      }
      clearInterval(heartbeat);
    }

    emit({ type: "stage", stage: "merge", detail: "Merging and placing notes" });
    let { notes, more } = merge({ views, findings, shots: signals.shots, duration: p.duration });
    if (COMBINE && !opts.noModels && gw.hasKey) {
      // Character, continuity, visual and audio notes each point at one checkable defect and stay as they are.
      const soft = new Set(["Story", "Editing", "Performance"]);
      const shotOf = (t: number) => signals.shots.filter((s) => s <= t + 0.05).length + 1;
      const byShot = new Map<number, typeof notes>();
      for (const n of notes) if (soft.has(n.category)) byShot.set(shotOf(n.t), [...(byShot.get(shotOf(n.t)) ?? []), n]);
      const groups = [...byShot].filter(([, l]) => l.length > 1).map(([shot, l]) => ({ shot, notes: l }));
      if (groups.length) {
        emit({ type: "stage", stage: "combine", detail: "Writing one note per shot" });
        try {
          const out = await gw.json({ step: "combine", promptId: PROMPT_IDS.combine, cfg: STEPS.combine, schema: CombineOutput, mediaSeconds: 0, content: [{ type: "text", text: COMMON }, { type: "text", text: combineTask(groups) }] });
          const gone = new Set<string>();
          for (const g of groups) {
            const v = out.shots.find((x) => x.shot === g.shot);
            const main = g.notes.find((n) => n.id === v?.main);
            if (!v || !main || !v.text.trim()) continue; // leave the shot as it was
            main.text = plain(oneSentence(v.text));
            main.fix = v.fix.trim();
            main.sources = [...new Set(g.notes.flatMap((n) => n.sources))];
            if (g.notes.some((n) => n.severity === "critical")) main.severity = "critical";
            for (const n of g.notes) if (n !== main) gone.add(n.id);
          }
          notes = notes.filter((n) => !gone.has(n.id));
        } catch { /* a failed rewrite keeps the separate notes */ }
      }
    }
    let verify: ReviewResult["verify"];
    if (VERIFY !== "off" && !opts.noModels && gw.hasKey && notes.length) {
      emit({ type: "stage", stage: "verify", detail: "Checking every note against the picture" });
      // each note goes to the piece whose middle is nearest
      const home = (t: number) => chunkList.reduce((b, c, i) => (Math.abs((c.start + c.end) / 2 - t) < Math.abs((chunkList[b].start + chunkList[b].end) / 2 - t) ? i : b), 0);
      const parts = await Promise.all(chunkList.map(async (c, i) => {
        const mine = notes.filter((n) => home(n.t) === i);
        if (!mine.length) return [];
        const label = chunkList.length > 1 ? ` ${i + 1}/${chunkList.length}` : "";
        try {
          const out = await gw.json({ step: `verify${label}`, promptId: PROMPT_IDS.verify, cfg: STEPS.verify, schema: VerifyOutput, mediaSeconds: c.end - c.start, content: [{ type: "text", text: COMMON }, await clipPart(i), { type: "text", text: verifyTask({ from: c.start, to: c.end, duration: p.duration, notes: mine }) }] });
          return out.verdicts.filter((v) => mine.some((n) => n.id === v.id));
        } catch { return []; }
      }));
      verify = parts.flat();
      if (VERIFY === "filter") {
        const out = new Set(verify.filter((v) => !v.real).map((v) => v.id));
        more = [...more, ...notes.filter((n) => out.has(n.id))].sort((a, b) => a.t - b.t);
        notes = notes.filter((n) => !out.has(n.id));
      }
    }
    // The editor. Every pass above looks for problems; none of them sees what the others wrote, so the merged list
    // repeats itself and carries notes a second look does not confirm. One call with the whole episode and the whole
    // list writes the review. When it fails, the unedited list is returned and the result says so.
    let edit: ReviewResult["edit"];
    if (EDIT && !opts.noModels && gw.hasKey && notes.length) {
      emit({ type: "stage", stage: "edit", detail: `Editing ${notes.length} candidate notes into the review` });
      const s0 = Date.now();
      // The editor watches the episode again (about a minute). With less than 110 s left before the deadline it works
      // from the notes, the shot list and the transcript alone, which takes half as long and still removes the repeats.
      // one more try when the first answer fails and there is time for it: an unedited list is the worst outcome
      for (let attempt = 0; attempt < 2 && !edit?.ok; attempt++) {
      if (attempt && t0 + LIMITS.deadlineMs - Date.now() < 150_000) break;
      const withVideo = EDIT_VIDEO && t0 + LIMITS.deadlineMs - Date.now() > 110_000;
      try {
        const out = await gw.json({
          step: "edit", promptId: PROMPT_IDS.edit, cfg: STEPS.edit, schema: EditOutput, mediaSeconds: p.duration,
          content: [{ type: "text", text: COMMON + "\n\n" + guide }, ...(withVideo ? [{ type: "video_url" as const, video_url: { url: await dataUrl(proxy, "video/mp4") } }] : []), { type: "text", text: editTask({ video: withVideo, duration: p.duration, max: maxNotes(p.duration), name: opts.name, shots: signals.shots, lines, notes }) }],
        });
        const candidates = notes.length;
        ({ notes, more } = applyEdit({ notes, more, out, duration: p.duration }));
        edit = { candidates, ok: true };
      } catch (e) {
        edit = { candidates: notes.length, ok: false, error: (e as Error).message.slice(0, 160) };
      }
      }
      const st = { name: "edit", ok: edit!.ok, ms: Date.now() - s0, costUsd: 0, notes: edit!.ok ? notes.length : 0, ...(edit!.error ? { error: edit!.error } : {}) };
      statuses.push(st);
      emit({ type: "view", view: st });
    }
    // The blind check. Every note of the two lists is compared with what the observers saw and heard in its piece.
    let check: ReviewResult["check"];
    if (CHECK && edit?.ok) {
      const listed = [...notes, ...more.filter((n) => n.left === "smaller")];
      emit({ type: "stage", stage: "check", detail: `Checking ${listed.length} notes against what two observers saw and heard` });
      const s0 = Date.now();
      try {
        const taken = new Set<string>();
        const parts = chunkList.map((c, i) => {
          const mine = listed.filter((n) => !taken.has(n.id) && n.t >= c.start - 0.01 && (n.t < c.end || i === chunkList.length - 1));
          mine.forEach((n) => taken.add(n.id));
          return { c, i, notes: mine, obs: observed.map((o) => o[i]).filter((x): x is ObserveOutput => Boolean(x)) };
        }).filter((x) => x.notes.length && x.obs.length);
        if (!parts.length) throw new Error("no observer description came back");
        const outs = await Promise.all(parts.map((x) => gw.json({
          step: `check${chunkList.length > 1 ? ` ${x.i + 1}/${chunkList.length}` : ""}`, promptId: PROMPT_IDS.check, cfg: STEPS.check, schema: CheckOutput, mediaSeconds: 0,
          content: [{ type: "text" as const, text: checkTask({ from: x.c.start, to: x.c.end, duration: p.duration, notes: x.notes, observers: x.obs, whole: whole ?? undefined }) }],
        }).catch(() => null)));
        if (!outs.some(Boolean)) throw new Error("the check did not answer");
        const r = applyCheck({ notes, more, verdicts: outs.flatMap((o) => o?.notes ?? []) });
        ({ notes, more } = r);
        check = { ok: true, checked: r.checked, contradicted: r.contradicted, amended: r.amended, observers: Math.max(...parts.map((x) => x.obs.length)) };
      } catch (e) {
        check = { ok: false, checked: 0, contradicted: 0, amended: 0, observers: 0, error: (e as Error).message.slice(0, 160) };
      }
      const st = { name: "check", ok: check.ok, ms: Date.now() - s0, costUsd: 0, notes: check.contradicted, ...(check.error ? { error: check.error } : {}) };
      statuses.push(st);
      emit({ type: "view", view: st });
    }
    // a pass costs what its own calls cost; the difference taken while it ran also counted the passes beside it
    for (const s of statuses) {
      const own = gw.trace.filter((r) => (s.name === "character and continuity" ? /^(?:ledger|compare)/.test(r.step) : s.name === "check" ? /^(?:check|observe|whole)/.test(r.step) : r.step === s.name));
      s.costUsd = Number(own.reduce((a, r) => a + r.costUsd, 0).toFixed(4));
    }
    const partial = statuses.filter((s) => !s.ok).map((s) => s.name);
    if (opts.noModels) partial.push("model views (not run)");
    const result: ReviewResult = {
      id, version: PIPELINE_VERSION, createdAt: new Date().toISOString(),
      file: { duration: p.duration, width: p.width, height: p.height, bytes },
      notes, more, views: statuses.sort((a, b) => a.name.localeCompare(b.name)), partial, signals,
      counts: { shots: signals.shots.length + 1, dialogueLines: lines.length, volumeJumps, glitchWindows: signals.glitchWindows.length },
      costUsd: Number(gw.costUsd.toFixed(4)), ms: Date.now() - t0, trace: gw.trace, verify, edit, check,
    };
    emit({ type: "result", result });
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

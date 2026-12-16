import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playbackCopy, poster, probe } from "@/review/media.ts";
import { reviewEpisode, ReviewRefused } from "@/review/pipeline.ts";
import { PIPELINE_VERSION } from "@/review/config.ts";
import { callCache, discardBlobUpload, fetchBlobUpload, getResult, hasMedia, KEEP_MEDIA, mediaToFile, putMedia, putResult, removeUpload, uploadPath, USE_BLOB } from "@/review/storage.ts";
import { addSpend, lock, sameOrigin, spendOk } from "@/review/guard.ts";
import { modelOutage, type Progress, type ReviewResult } from "@/review/schema.ts";

export const maxDuration = 800; // Vercel Pro maximum with Fluid compute; the pipeline stops itself at 600 s

// The uploaded file's name is shown in the list of reviews: keep the last path part, no control characters.
const cleanName = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").split(/[\\/]/).pop()!.trim().slice(0, 120);

// A 480 px playback copy and one poster frame, so the review can be reopened from the list without the file.
async function keepMedia(file: string, id: string) {
  const dir = await mkdtemp(join(tmpdir(), "media-"));
  try {
    const p = await probe(file, (await stat(file)).size);
    const mp4 = join(dir, "play.mp4"), jpg = join(dir, "poster.jpg");
    await playbackCopy(file, mp4, p);
    await poster(mp4, Math.min(p.duration * 0.2, 10), jpg).then(() => putMedia("thumbs", id, jpg)).catch(() => {});
    await putMedia("media", id, mp4);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// One request runs the review and streams progress as NDJSON, ending with the result.
// The id is the sha256 the server computed from the bytes it received, never a client value.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { upload?: string; id?: string; blob?: string; name?: string; again?: string };
  let name = cleanName(body.name);
  const t0 = Date.now();
  // "again": a stored review is made again by the current pipeline from its playback copy; nothing is uploaded
  const again = /^[a-f0-9]{64}$/.test(String(body.again ?? "")) ? String(body.again) : "";
  // local: an upload id from /api/upload; Vercel: the private Blob pathname the browser uploaded to
  const blob = USE_BLOB && !again ? String(body.blob ?? "") : "";
  let upload = USE_BLOB || again ? "" : String(body.upload ?? "");
  if (again) { /* checked below, against storage */ }
  else if (!USE_BLOB) { try { uploadPath(upload); } catch { return Response.json({ error: "Unknown upload." }, { status: 400 }); } }
  else if (!blob) return Response.json({ error: "Unknown upload." }, { status: 400 });
  let stored = ""; // the folder that holds the stored copy while it is reviewed again

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (p: Progress) => { try { ctrl.enqueue(enc.encode(JSON.stringify(p) + "\n")); } catch { /* client went away */ } };
      try {
        let sha: string;
        let file: string;
        if (again) {
          const old = await getResult(again);
          if (!old) throw new ReviewRefused("missing", "This review is no longer here. Upload the file again.");
          send({ type: "stage", stage: "fetch", detail: "Opening the stored copy of the episode" });
          stored = await mkdtemp(join(tmpdir(), "again-"));
          file = join(stored, "copy.mp4");
          if (!(await mediaToFile(again, file))) throw new ReviewRefused("missing", "The stored copy of this episode has expired. Upload the file again.");
          sha = again;
          name = old.name ?? name;
        } else if (USE_BLOB) {
          send({ type: "stage", stage: "fetch", detail: "Receiving the upload" });
          ({ upload, id: sha } = await fetchBlobUpload(blob));
        } else {
          const { hashFile } = await import("@/review/pipeline.ts");
          sha = await hashFile(uploadPath(upload));
          if (body.id && body.id !== sha) throw new Error("Upload changed during transfer.");
        }
        file ??= uploadPath(upload);
        const keep = KEEP_MEDIA && !again; // a review made again keeps the copy it was made from
        const cached = await getResult(sha);
        // an incomplete review (a view failed) or one made by an older pipeline is never served from storage
        if (cached && cached.partial.length === 0 && cached.version === PIPELINE_VERSION) {
          send({ type: "stage", stage: "cached", detail: "Reviewed before: returning the stored result" });
          if (name && !cached.name) { cached.name = name; await putResult(cached); }
          if (keep && !(await hasMedia(sha))) { send({ type: "stage", stage: "media", detail: "Saving a playback copy" }); await keepMedia(file, sha).catch(() => {}); }
          send({ type: "result", result: cached });
          return;
        }
        const running = lock.get(sha) as Promise<ReviewResult> | undefined;
        if (running) { send({ type: "stage", stage: "waiting", detail: "This file is already being reviewed" }); send({ type: "result", result: await running }); return; }
        if (!(await spendOk())) throw new Error("The daily review budget is spent. Try again tomorrow.");
        // the playback copy is encoded while the model views are out, so it adds no time
        let media: Promise<void> | undefined;
        const job = reviewEpisode(file, { id: sha, name: name || undefined, cache: callCache, signal: req.signal, onProgress: (p) => {
          if (p.type === "stage" && p.stage === "views" && keep) media ??= keepMedia(file, sha).catch(() => {});
          if (p.type !== "result") send(p);
        } });
        lock.set(sha, job);
        const result = await job;
        await addSpend(result.costUsd);
        // every pass failed: an empty list is not a review, so it is not stored and not shown as one
        const outage = modelOutage(result);
        if (outage) throw new ReviewRefused("models", outage);
        if (name) result.name = name;
        await putResult(result);
        if (keep) {
          media ??= keepMedia(file, sha).catch(() => {});
          // never past the function limit: a review without its playback copy is still a review
          await Promise.race([media, new Promise<void>((r) => setTimeout(r, Math.max(5_000, (maxDuration - 10) * 1000 - (Date.now() - t0))))]);
        }
        send({ type: "result", result });
      } catch (e) {
        send({ type: "error", message: e instanceof ReviewRefused ? e.message : `Review failed: ${(e as Error).message.slice(0, 200)}` });
      } finally {
        if (upload) await removeUpload(upload).catch(() => {});
        if (stored) await rm(stored, { recursive: true, force: true }).catch(() => {});
        if (blob) await discardBlobUpload(blob);
        ctrl.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}

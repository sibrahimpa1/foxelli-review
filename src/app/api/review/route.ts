import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { reviewEpisode, ReviewRefused } from "@/review/pipeline.ts";
import { PIPELINE_VERSION } from "@/review/config.ts";
import { callCache, discardBlobUpload, fetchBlobUpload, getResult, KEEP_MEDIA, mediaPath, putResult, removeUpload, uploadPath, USE_BLOB } from "@/review/storage.ts";
import { addSpend, lock, sameOrigin, spendOk } from "@/review/guard.ts";
import type { Progress, ReviewResult } from "@/review/schema.ts";

export const maxDuration = 300; // Vercel Hobby maximum; the pipeline stops itself at 270 s

// One request runs the review and streams progress as NDJSON, ending with the result.
// The id is the sha256 the server computed from the bytes it received, never a client value.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { upload?: string; id?: string; blob?: string };
  // local: an upload id from /api/upload; Vercel: the private Blob pathname the browser uploaded to
  const blob = USE_BLOB ? String(body.blob ?? "") : "";
  let upload = USE_BLOB ? "" : String(body.upload ?? "");
  if (!USE_BLOB) { try { uploadPath(upload); } catch { return Response.json({ error: "Unknown upload." }, { status: 400 }); } }
  else if (!blob) return Response.json({ error: "Unknown upload." }, { status: 400 });

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (p: Progress) => { try { ctrl.enqueue(enc.encode(JSON.stringify(p) + "\n")); } catch { /* client went away */ } };
      try {
        let sha: string;
        if (USE_BLOB) {
          send({ type: "stage", stage: "fetch", detail: "Receiving the upload" });
          ({ upload, id: sha } = await fetchBlobUpload(blob));
        } else {
          const { hashFile } = await import("@/review/pipeline.ts");
          sha = await hashFile(uploadPath(upload));
          if (body.id && body.id !== sha) throw new Error("Upload changed during transfer.");
        }
        const file = uploadPath(upload);
        const cached = await getResult(sha);
        // an incomplete review (a view failed) or one made by an older pipeline is never served from storage
        if (cached && cached.partial.length === 0 && cached.version === PIPELINE_VERSION) { send({ type: "stage", stage: "cached", detail: "Reviewed before: returning the stored result" }); send({ type: "result", result: cached }); return; }
        const running = lock.get(sha) as Promise<ReviewResult> | undefined;
        if (running) { send({ type: "stage", stage: "waiting", detail: "This file is already being reviewed" }); send({ type: "result", result: await running }); return; }
        if (!(await spendOk())) throw new Error("The daily review budget is spent. Try again tomorrow.");
        const job = reviewEpisode(file, { id: sha, cache: callCache, onProgress: (p) => p.type !== "result" && send(p), signal: req.signal });
        lock.set(sha, job);
        const result = await job;
        await addSpend(result.costUsd);
        await putResult(result);
        if (KEEP_MEDIA) { await mkdir(dirname(mediaPath(sha)), { recursive: true }); await copyFile(file, mediaPath(sha)); }
        send({ type: "result", result });
      } catch (e) {
        send({ type: "error", message: e instanceof ReviewRefused ? e.message : `Review failed: ${(e as Error).message.slice(0, 200)}` });
      } finally {
        if (upload) await removeUpload(upload).catch(() => {});
        if (blob) await discardBlobUpload(blob);
        ctrl.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}

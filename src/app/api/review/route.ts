import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { reviewEpisode, ReviewRefused } from "@/review/pipeline.ts";
import { fileCache, getResult, KEEP_MEDIA, mediaPath, putResult, removeUpload, uploadPath } from "@/review/storage.ts";
import { addSpend, lock, sameOrigin, spendOk } from "@/review/guard.ts";
import type { Progress, ReviewResult } from "@/review/schema.ts";

export const maxDuration = 800;

// One request runs the review and streams progress as NDJSON, ending with the result.
// The id is the sha256 the server computed from the bytes it received, never a client value.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const { upload, id } = (await req.json().catch(() => ({}))) as { upload?: string; id?: string };
  let file: string;
  try { file = uploadPath(String(upload)); } catch { return Response.json({ error: "Unknown upload." }, { status: 400 }); }

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (p: Progress) => { try { ctrl.enqueue(enc.encode(JSON.stringify(p) + "\n")); } catch { /* client went away */ } };
      try {
        const { hashFile } = await import("@/review/pipeline.ts");
        const sha = await hashFile(file);
        if (id && id !== sha) throw new Error("Upload changed during transfer.");
        const cached = await getResult(sha);
        // an incomplete review (a view failed) is never served from storage: the next upload tries again
        if (cached && cached.partial.length === 0) { send({ type: "stage", stage: "cached", detail: "Reviewed before: returning the stored result" }); send({ type: "result", result: cached }); return; }
        const running = lock.get(sha) as Promise<ReviewResult> | undefined;
        if (running) { send({ type: "stage", stage: "waiting", detail: "This file is already being reviewed" }); send({ type: "result", result: await running }); return; }
        if (!spendOk()) throw new Error("The daily review budget is spent. Try again tomorrow.");
        const job = reviewEpisode(file, { id: sha, cache: fileCache, onProgress: (p) => p.type !== "result" && send(p), signal: req.signal });
        lock.set(sha, job);
        const result = await job;
        addSpend(result.costUsd);
        await putResult(result);
        if (KEEP_MEDIA) { await mkdir(dirname(mediaPath(sha)), { recursive: true }); await copyFile(file, mediaPath(sha)); }
        send({ type: "result", result });
      } catch (e) {
        send({ type: "error", message: e instanceof ReviewRefused ? e.message : `Review failed: ${(e as Error).message.slice(0, 200)}` });
      } finally {
        await removeUpload(String(upload)).catch(() => {});
        ctrl.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}

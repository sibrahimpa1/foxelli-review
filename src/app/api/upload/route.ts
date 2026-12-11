import { removeUpload, saveUpload, USE_BLOB } from "@/review/storage.ts";
import { clientKey, sameOrigin, uploadAllowed } from "@/review/guard.ts";
import { LIMITS } from "@/review/config.ts";

// Local upload: the body streams to disk. Production uploads go straight to private Blob storage instead,
// because a function body is capped at 4.5 MB.
export async function POST(req: Request) {
  if (USE_BLOB) return Response.json({ error: "Upload through /api/upload/blob." }, { status: 404 });
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > LIMITS.maxBytes) return Response.json({ error: `File is over ${LIMITS.maxBytes / 1e6} MB.` }, { status: 413 });
  if (!(await uploadAllowed(clientKey(req)))) return Response.json({ error: "Upload limit reached for this hour." }, { status: 429 });
  if (!req.body) return Response.json({ error: "Empty upload." }, { status: 400 });
  try {
    const saved = await saveUpload(req.body);
    // a body cut short by any layer must never be reviewed as if it were the whole episode
    if (len && saved.bytes !== len) {
      await removeUpload(saved.upload);
      throw new Error(`Upload incomplete: received ${saved.bytes} of ${len} bytes.`);
    }
    return Response.json(saved);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 413 });
  }
}

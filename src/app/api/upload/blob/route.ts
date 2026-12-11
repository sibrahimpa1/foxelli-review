import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { BLOB_UPLOAD, USE_BLOB } from "@/review/storage.ts";
import { clientKey, sameOrigin, uploadAllowed } from "@/review/guard.ts";
import { LIMITS } from "@/review/config.ts";

// Issues a short-lived token so the browser uploads straight to private Blob storage (a function body is
// capped at 4.5 MB). The auth proxy has already checked the session cookie before this runs.
export async function POST(req: Request) {
  if (!USE_BLOB) return Response.json({ error: "Blob uploads are not configured here." }, { status: 404 });
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const key = clientKey(req);
  try {
    const body = (await req.json()) as HandleUploadBody;
    const json = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!BLOB_UPLOAD.test(pathname)) throw new Error("Unsupported file name.");
        if (!(await uploadAllowed(key))) throw new Error("Upload limit reached for this hour.");
        return {
          allowedContentTypes: ["video/mp4", "video/quicktime", "video/x-m4v", "video/x-matroska", "video/webm"],
          maximumSizeInBytes: LIMITS.maxBytes,
          addRandomSuffix: true,
          validUntil: Date.now() + 15 * 60_000,
          ttlDays: 1,
        };
      },
    });
    return Response.json(json);
  } catch (e) {
    return Response.json({ error: (e as Error).message.slice(0, 200) }, { status: 400 });
  }
}

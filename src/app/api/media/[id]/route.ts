import { open, stat } from "node:fs/promises";
import { KEEP_MEDIA, mediaPath } from "@/review/storage.ts";

// Local development only: plays a reviewed file again when a result page is reopened.
export async function GET(req: Request, ctx: RouteContext<"/api/media/[id]">) {
  if (!KEEP_MEDIA) return new Response("Not found", { status: 404 });
  const { id } = await ctx.params;
  let path: string, size: number;
  try { path = mediaPath(id); size = (await stat(path)).size; } catch { return new Response("Not found", { status: 404 }); }
  const m = req.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);
  const start = m?.[1] ? Number(m[1]) : 0;
  const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : Math.min(start + 4 * 1024 * 1024, size - 1);
  const fh = await open(path);
  const buf = Buffer.alloc(end - start + 1);
  await fh.read(buf, 0, buf.length, start);
  await fh.close();
  return new Response(buf, { status: m ? 206 : 200, headers: { "Content-Type": "video/mp4", "Content-Length": String(buf.length), "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" } });
}

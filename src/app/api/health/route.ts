import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { FFMPEG, FFPROBE, FONT, prepare, probe } from "@/review/media.ts";
import { PIPELINE_VERSION } from "@/review/config.ts";
import { USE_BLOB } from "@/review/storage.ts";
import { GUIDE_SOURCE } from "@/review/guides.ts";

const run = promisify(execFile);
let last: { at: number; body: Record<string, unknown> } | null = null;

// Public, no data: proves the deployed function can run the media step (ffmpeg, ffprobe, the font, /tmp)
// on a 2 s generated clip. Cached for 10 minutes per instance so it cannot be used to burn CPU.
export async function GET() {
  if (last && Date.now() - last.at < 600_000) return Response.json(last.body);
  const body: Record<string, unknown> = { version: PIPELINE_VERSION, storage: USE_BLOB ? "blob" : "disk", modelKey: Boolean(process.env.OPENROUTER_API_KEY), guide: GUIDE_SOURCE };
  const dir = await mkdtemp(join(tmpdir(), "health-"));
  try {
    await stat(FONT);
    const clip = join(dir, "t.mp4");
    await run(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=180x320:rate=25:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-shortest", "-c:v", "libx264", "-c:a", "aac", clip], { timeout: 20_000 });
    const t0 = Date.now();
    const p = await probe(clip, (await stat(clip)).size);
    const prep = await prepare(clip, p, dir);
    body.media = { ok: true, ms: Date.now() - t0, duration: p.duration, proxyBytes: (await stat(prep.proxy)).size, loudnessPoints: prep.signals.loudness.length };
    body.ok = true;
  } catch (e) {
    body.ok = false;
    body.media = { ok: false, error: (e as Error).message.slice(0, 400), ffmpeg: FFMPEG.split("/").slice(-2).join("/"), ffprobe: FFPROBE.split("/").slice(-2).join("/") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  last = { at: Date.now(), body };
  return Response.json(body, { status: body.ok ? 200 : 500, headers: { "Cache-Control": "no-store" } });
}

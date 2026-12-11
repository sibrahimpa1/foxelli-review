// Shared test helpers: a generated video (no internal footage) and a fake OpenRouter.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FFMPEG } from "../src/review/media.ts";

export const TMP = join(tmpdir(), "cut-review-tests");
mkdirSync(TMP, { recursive: true });

// 14 s, 9:16: cuts at 6 s and 11 s, a tone that jumps about +20 dB at 6 s, a 1 s freeze from 10 s.
export function testVideo(): string {
  const out = join(TMP, "episode.mp4");
  if (existsSync(out)) return out;
  execFileSync(FFMPEG, ["-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=25:duration=6",
    "-f", "lavfi", "-i", "mandelbrot=size=360x640:rate=25",
    "-f", "lavfi", "-i", "smptebars=size=360x640:rate=25:duration=3",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=6",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=8",
    "-filter_complex",
    "[1:v]trim=duration=4,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1[b];" +
    "[0:v][b][2:v]concat=n=3:v=1:a=0,format=yuv420p[v];" +
    "[3:a]volume=0.1[a1];[4:a]volume=0.6[a2];[a1][a2]concat=n=2:v=0:a=1[a]",
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", out]);
  return out;
}

export function longVideo(seconds: number): string {
  const out = join(TMP, `long-${seconds}.mp4`);
  if (!existsSync(out)) execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=gray:size=64x112:rate=1:duration=${seconds}`, "-c:v", "libx264", "-preset", "ultrafast", out]);
  return out;
}

type Handler = (body: { model: string; messages: { content: unknown }[]; response_format?: { json_schema?: { name: string } } }) => { status?: number; content?: string; cost?: number; delayMs?: number };

// Replaces global fetch for OpenRouter calls only; returns a restore function and the captured requests.
export function fakeOpenRouter(handler: Handler) {
  const real = globalThis.fetch;
  const calls: { name: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("openrouter.ai")) return real(url, init);
    const body = JSON.parse(String(init?.body));
    calls.push({ name: body.response_format?.json_schema?.name ?? "", body });
    const r = handler(body);
    if (r.delayMs) {
      await new Promise((res, rej) => {
        const t = setTimeout(res, r.delayMs);
        init?.signal?.addEventListener("abort", () => { clearTimeout(t); rej(Object.assign(new Error("aborted"), { name: init.signal?.reason?.name ?? "AbortError" })); });
      });
    }
    const status = r.status ?? 200;
    const json = status === 200
      ? { choices: [{ message: { content: r.content ?? '{"notes":[]}' } }], usage: { cost: r.cost ?? 0.01, prompt_tokens: 1000, completion_tokens: 200, completion_tokens_details: { reasoning_tokens: 50 } } }
      : { error: { message: `fake error ${status}, see https://openrouter.ai/settings/keys/abc` } };
    return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

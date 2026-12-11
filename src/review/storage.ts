// Local storage adapter: uploads, results and the content-addressed call cache on disk.
// The server adapter (Blob + Redis) implements the same functions; the pipeline only sees CallCache.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS } from "./config.ts";
import type { CallCache } from "./gateway.ts";
import type { ReviewResult } from "./schema.ts";

const ROOT = process.env.REVIEW_STORE || join(process.cwd(), ".cache", "v3");
const dir = (d: string) => join(ROOT, d);
const ID = /^[a-f0-9]{64}$/;
const UPLOAD = /^u_[a-f0-9]{24}$/;

export const fileCache: CallCache = {
  async get(key) {
    try { return JSON.parse(await readFile(join(dir("calls"), `${key}.json`), "utf8")); } catch { return undefined; }
  },
  async set(key, value) {
    await mkdir(dir("calls"), { recursive: true });
    await writeFile(join(dir("calls"), `${key}.json`), JSON.stringify(value));
  },
};

// Streams the request body to disk, hashing as it goes; stops at the size limit.
export async function saveUpload(body: ReadableStream<Uint8Array>): Promise<{ upload: string; id: string; bytes: number }> {
  await mkdir(dir("uploads"), { recursive: true });
  const upload = `u_${randomBytes(12).toString("hex")}`;
  const path = join(dir("uploads"), upload);
  const h = createHash("sha256");
  const out = createWriteStream(path);
  let bytes = 0;
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > LIMITS.maxBytes) throw new Error(`File is over ${LIMITS.maxBytes / 1e6} MB.`);
      h.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
  } catch (e) {
    out.destroy();
    await rm(path, { force: true });
    throw e;
  }
  return { upload, id: h.digest("hex"), bytes };
}

export function uploadPath(upload: string) {
  if (!UPLOAD.test(upload)) throw new Error("bad upload id");
  return join(dir("uploads"), upload);
}
export const removeUpload = (upload: string) => rm(uploadPath(upload), { force: true });

export async function getResult(id: string): Promise<ReviewResult | null> {
  if (!ID.test(id)) return null;
  try { return JSON.parse(await readFile(join(dir("results"), `${id}.json`), "utf8")); } catch { return null; }
}
export async function putResult(r: ReviewResult) {
  await mkdir(dir("results"), { recursive: true });
  await writeFile(join(dir("results"), `${r.id}.json`), JSON.stringify(r));
}

// Local-only: keep a playable copy of reviewed files so a result page can be reopened. Never in production.
export const KEEP_MEDIA = process.env.NODE_ENV !== "production" && process.env.REVIEW_KEEP_MEDIA !== "0";
export function mediaPath(id: string) {
  if (!ID.test(id)) throw new Error("bad id");
  return join(dir("media"), `${id}.mp4`);
}
export async function hasMedia(id: string) { try { await stat(mediaPath(id)); return true; } catch { return false; } }

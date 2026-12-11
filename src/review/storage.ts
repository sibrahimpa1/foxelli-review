// Storage for uploads, results, the content-addressed call cache and the shared counters.
// Two backends behind one set of functions:
//   disk  (local dev, Docker): everything under .cache/v3
//   blob  (Vercel): private Vercel Blob, chosen when BLOB_READ_WRITE_TOKEN is set. Functions only write to /tmp.
// Counters (spend, upload rate) are append-only markers whose names carry the value, so concurrent
// instances never overwrite each other and a sum is one list call.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { del, get, list, put } from "@vercel/blob";
import { LIMITS } from "./config.ts";
import type { CallCache } from "./gateway.ts";
import type { ReviewResult } from "./schema.ts";

export const USE_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN) && process.env.REVIEW_STORE_BACKEND !== "disk";
const ROOT = process.env.REVIEW_STORE || (process.env.VERCEL ? join(tmpdir(), "cut-review") : join(process.cwd(), ".cache", "v3"));
const dir = (d: string) => join(ROOT, d);
const ID = /^[a-f0-9]{64}$/;
const UPLOAD = /^u_[a-f0-9]{24}$/;
export const BLOB_UPLOAD = /^incoming\/[A-Za-z0-9_-]{1,80}\.(mp4|mov|m4v|mkv|webm)$/;

// ---- blob helpers ----
async function blobJson<T>(pathname: string): Promise<T | undefined> {
  try {
    const r = await get(pathname, { access: "private" });
    if (!r || r.statusCode !== 200) return undefined;
    return JSON.parse(await new Response(r.stream).text()) as T;
  } catch { return undefined; }
}
const blobPut = (pathname: string, body: string) =>
  put(pathname, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });

async function blobNames(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    out.push(...r.blobs.map((b) => b.pathname));
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}

// ---- call cache ----
export const callCache: CallCache = USE_BLOB
  ? { get: (key) => blobJson(`calls/${key}.json`), set: async (key, value) => { await blobPut(`calls/${key}.json`, JSON.stringify(value)); } }
  : {
      async get(key) { try { return JSON.parse(await readFile(join(dir("calls"), `${key}.json`), "utf8")); } catch { return undefined; } },
      async set(key, value) { await mkdir(dir("calls"), { recursive: true }); await writeFile(join(dir("calls"), `${key}.json`), JSON.stringify(value)); },
    };

// ---- results ----
export async function getResult(id: string): Promise<ReviewResult | null> {
  if (!ID.test(id)) return null;
  if (USE_BLOB) return (await blobJson<ReviewResult>(`results/${id}.json`)) ?? null;
  try { return JSON.parse(await readFile(join(dir("results"), `${id}.json`), "utf8")); } catch { return null; }
}
export async function putResult(r: ReviewResult) {
  if (USE_BLOB) { await blobPut(`results/${r.id}.json`, JSON.stringify(r)); return; }
  await mkdir(dir("results"), { recursive: true });
  await writeFile(join(dir("results"), `${r.id}.json`), JSON.stringify(r));
}

// ---- counters: markers named <value>_<random> under a prefix ----
async function addMarker(prefix: string, value: number) {
  const name = `${Math.round(value * 1e6)}_${randomBytes(6).toString("hex")}`;
  if (USE_BLOB) { await put(`${prefix}/${name}`, "1", { access: "private", addRandomSuffix: false }); return; }
  await mkdir(dir(prefix), { recursive: true });
  await writeFile(join(dir(prefix), name), "1");
}
async function markers(prefix: string): Promise<number[]> {
  const names = USE_BLOB ? (await blobNames(`${prefix}/`)).map((p) => p.slice(prefix.length + 1)) : await readdir(dir(prefix)).catch(() => [] as string[]);
  return names.map((n) => Number(n.split("_")[0]) / 1e6).filter(Number.isFinite);
}
const today = () => new Date().toISOString().slice(0, 10);
const hour = () => new Date().toISOString().slice(0, 13);
// IPs are never stored: only a keyed hash, which rotates with the session secret
const who = (key: string) => createHash("sha256").update(`${process.env.SESSION_SECRET ?? "local"}:${key}`).digest("hex").slice(0, 16);

export const spentToday = async () => (await markers(`spend/${today()}`)).reduce((a, b) => a + b, 0);
export const recordSpend = (usd: number) => (usd > 0 ? addMarker(`spend/${today()}`, usd) : Promise.resolve());
export const uploadsThisHour = async (key: string) => (await markers(`rate/${hour()}/${who(key)}`)).length;
export const recordUpload = (key: string) => addMarker(`rate/${hour()}/${who(key)}`, 1);

// ---- uploads ----
// Disk: the request body streams to a file, hashed on the way; stops at the size limit.
async function streamToFile(body: ReadableStream<Uint8Array>, path: string): Promise<{ id: string; bytes: number }> {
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
  return { id: h.digest("hex"), bytes };
}

export async function saveUpload(body: ReadableStream<Uint8Array>): Promise<{ upload: string; id: string; bytes: number }> {
  await mkdir(dir("uploads"), { recursive: true });
  const upload = `u_${randomBytes(12).toString("hex")}`;
  return { upload, ...(await streamToFile(body, join(dir("uploads"), upload))) };
}

// Blob: the browser uploaded straight to private storage; copy it to /tmp for ffmpeg, hashing on the way.
export async function fetchBlobUpload(pathname: string): Promise<{ upload: string; id: string; bytes: number }> {
  if (!BLOB_UPLOAD.test(pathname)) throw new Error("bad upload path");
  const r = await get(pathname, { access: "private" });
  if (!r || r.statusCode !== 200) throw new Error("Upload not found. It may have expired; upload the file again.");
  if (r.blob.size > LIMITS.maxBytes) throw new Error(`File is over ${LIMITS.maxBytes / 1e6} MB.`);
  await mkdir(dir("uploads"), { recursive: true });
  const upload = `u_${randomBytes(12).toString("hex")}`;
  const saved = await streamToFile(r.stream, join(dir("uploads"), upload));
  if (saved.bytes !== r.blob.size) { await rm(join(dir("uploads"), upload), { force: true }); throw new Error("Upload incomplete; upload the file again."); }
  return { upload, ...saved };
}
// Uploaded footage is deleted as soon as the review ends; the store's 1-day TTL catches anything missed.
export const discardBlobUpload = (pathname: string) => (BLOB_UPLOAD.test(pathname) ? del(pathname).catch(() => {}) : Promise.resolve());

export function uploadPath(upload: string) {
  if (!UPLOAD.test(upload)) throw new Error("bad upload id");
  return join(dir("uploads"), upload);
}
export const removeUpload = (upload: string) => rm(uploadPath(upload), { force: true });

// Local-only: keep a playable copy of reviewed files so a result page can be reopened. Never in production.
export const KEEP_MEDIA = process.env.NODE_ENV !== "production" && !process.env.VERCEL && process.env.REVIEW_KEEP_MEDIA !== "0";
export function mediaPath(id: string) {
  if (!ID.test(id)) throw new Error("bad id");
  return join(dir("media"), `${id}.mp4`);
}
export async function hasMedia(id: string) { try { await stat(mediaPath(id)); return true; } catch { return false; } }

// Storage for uploads, results, the content-addressed call cache and the shared counters.
// Two backends behind one set of functions:
//   disk  (local dev, Docker): everything under .cache/v3
//   blob  (Vercel): private Vercel Blob, chosen when BLOB_READ_WRITE_TOKEN is set. Functions only write to /tmp.
// Counters (spend, upload rate) are append-only markers whose names carry the value, so concurrent
// instances never overwrite each other and a sum is one list call.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { del, get, list, put } from "@vercel/blob";
import { LIMITS } from "./config.ts";
import type { CallCache } from "./gateway.ts";
import { summarize, type ReviewResult, type ReviewSummary } from "./schema.ts";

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
// The full result, plus a small summary so the list of reviews is one listing and a few tiny reads.
export async function putResult(r: ReviewResult) {
  const summary = JSON.stringify(summarize(r));
  if (USE_BLOB) { await Promise.all([blobPut(`results/${r.id}.json`, JSON.stringify(r)), blobPut(`history/${r.id}.json`, summary)]); return; }
  await mkdir(dir("results"), { recursive: true });
  await mkdir(dir("history"), { recursive: true });
  await writeFile(join(dir("results"), `${r.id}.json`), JSON.stringify(r));
  await writeFile(join(dir("history"), `${r.id}.json`), summary);
}

// ---- the list of reviews ----
const idsIn = async (d: string) => (USE_BLOB ? (await blobNames(`${d}/`)).map((p) => p.slice(d.length + 1)) : await readdir(dir(d)).catch(() => [] as string[]))
  .map((n) => n.replace(/\.json$/, "")).filter((n) => ID.test(n));
async function readSummary(id: string): Promise<ReviewSummary | undefined> {
  if (USE_BLOB) return blobJson<ReviewSummary>(`history/${id}.json`);
  try { return JSON.parse(await readFile(join(dir("history"), `${id}.json`), "utf8")); } catch { return undefined; }
}
export async function listReviews(limit = 60): Promise<ReviewSummary[]> {
  const [have, results] = await Promise.all([idsIn("history"), idsIn("results")]);
  // reviews stored before the list existed get their summary the first time the list is opened
  const missing = results.filter((id) => !have.includes(id)).slice(0, 40);
  await Promise.all(missing.map(async (id) => { const r = await getResult(id); if (r) await putResult(r); }));
  const rows = (await Promise.all([...new Set([...have, ...missing])].map(readSummary))).filter((x): x is ReviewSummary => !!x && ID.test(x.id));
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}
export async function deleteReview(id: string) {
  if (!ID.test(id)) return;
  if (USE_BLOB) { await del([`results/${id}.json`, `history/${id}.json`, `media/${id}.mp4`, `thumbs/${id}.jpg`]).catch(() => {}); return; }
  await Promise.all([join(dir("results"), `${id}.json`), join(dir("history"), `${id}.json`), join(dir("media"), `${id}.mp4`), join(dir("thumbs"), `${id}.jpg`)].map((p) => rm(p, { force: true })));
}

// ---- playback copy and poster ----
// A 480 px copy and one frame stay next to the notes so a review can be reopened from the list without the
// file. Private storage behind the password; the copy expires after MEDIA_DAYS. The original is never kept.
export const KEEP_MEDIA = process.env.REVIEW_KEEP_MEDIA !== "0";
export const MEDIA_DAYS = 30;
const mediaFile = (kind: "media" | "thumbs", id: string) => { if (!ID.test(id)) throw new Error("bad id"); return kind === "media" ? `media/${id}.mp4` : `thumbs/${id}.jpg`; };
export async function putMedia(kind: "media" | "thumbs", id: string, from: string) {
  const name = mediaFile(kind, id);
  if (!USE_BLOB) { await mkdir(dir(kind), { recursive: true }); await copyFile(from, join(ROOT, name)); return; }
  const opts = { access: "private" as const, addRandomSuffix: false, allowOverwrite: true, contentType: kind === "media" ? "video/mp4" : "image/jpeg" };
  const body = await readFile(from);
  try { await put(name, body, { ...opts, ttlDays: MEDIA_DAYS }); } catch { await put(name, body, opts); }
}
export async function hasMedia(id: string) {
  if (!ID.test(id)) return false;
  if (USE_BLOB) return (await blobNames(`media/${id}`)).length > 0;
  try { await stat(join(ROOT, mediaFile("media", id))); return true; } catch { return false; }
}
// The stored playback copy as a local file, so a review made by an older version can be made again without the original.
export async function mediaToFile(id: string, to: string) {
  const r = await readMedia("media", id, null);
  if (!r) return false;
  await writeFile(to, Buffer.from(await r.arrayBuffer()));
  return true;
}
// Serves a byte range, so the player can seek without downloading the whole copy.
export async function readMedia(kind: "media" | "thumbs", id: string, range: string | null): Promise<Response | null> {
  if (!ID.test(id)) return null;
  const type = kind === "media" ? "video/mp4" : "image/jpeg";
  const base = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600" };
  if (USE_BLOB) {
    const r = await get(mediaFile(kind, id), { access: "private", ...(range ? { headers: { range } } : {}) }).catch(() => null);
    if (!r || r.statusCode !== 200) return null;
    const cr = r.headers.get("content-range"), len = r.headers.get("content-length");
    return new Response(r.stream, { status: cr ? 206 : 200, headers: { ...base, ...(cr ? { "Content-Range": cr } : {}), ...(len ? { "Content-Length": len } : {}) } });
  }
  const path = join(ROOT, mediaFile(kind, id));
  let size: number;
  try { size = (await stat(path)).size; } catch { return null; }
  const m = range?.match(/bytes=(\d*)-(\d*)/);
  const start = m?.[1] ? Math.min(Number(m[1]), size - 1) : 0;
  const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : m ? Math.min(start + 4 * 1024 * 1024, size - 1) : size - 1;
  const fh = await open(path);
  const buf = Buffer.alloc(end - start + 1);
  await fh.read(buf, 0, buf.length, start);
  await fh.close();
  return new Response(buf, { status: m ? 206 : 200, headers: { ...base, "Content-Length": String(buf.length), ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) } });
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

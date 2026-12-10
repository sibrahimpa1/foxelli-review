// Shared helpers for the offline pipeline (run with plain `node scripts/x.ts`).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = join(ROOT, "..", "data", "microdrama-review-examples");
export const MEDIA = join(ROOT, "public", "media");
export const CACHE = join(ROOT, ".cache");
export const OUT = join(ROOT, "src", "data"); // generated JSON the app reads
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });

for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

export type Note = { time: number; timecode: string; text: string; replies?: string[] };
export type Version = { version: number; video: string; notes: Note[] };
export type Episode = { series: string; episode: string; versions: Version[] };
export type Series = {
  series: string;
  bible: Record<string, string>;
  characters: { name: string; description: string }[];
  reference_images: { character: string; image: string }[];
};

export const readJSON = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8"));
export const writeJSON = (p: string, v: unknown) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(v, null, 2));
};

export function listEpisodes(): Episode[] {
  const eps: Episode[] = [];
  for (const s of readdirSync(DATA, { withFileTypes: true })) {
    if (!s.isDirectory()) continue;
    for (const e of readdirSync(join(DATA, s.name), { withFileTypes: true })) {
      const f = join(DATA, s.name, e.name, "notes.json");
      if (e.isDirectory() && existsSync(f)) eps.push(readJSON<Episode>(f));
    }
  }
  return eps.sort((a, b) => (a.series + a.episode).localeCompare(b.series + b.episode));
}
export const loadSeries = (name: string) => readJSON<Series>(join(DATA, name, "series.json"));
export const epKey = (e: { series: string; episode: string }) => `${e.series} / ${e.episode}`;

export function shots(series: string, episode: string, v: number): number[] {
  const f = join(MEDIA, series, episode, `v${v}.shots.txt`);
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map(Number);
}
export const tc = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

// ---------- OpenRouter with a spend ledger ----------
const LEDGER = join(CACHE, "spend.json");
const BUDGET = 29; // account credit is the real limit: keep headroom for other projects (raised for the audio pass, user approved)
export function spent(): number {
  return existsSync(LEDGER) ? readJSON<{ total: number }>(LEDGER).total : 0;
}
function record(model: string, cost: number, tag: string) {
  const l = existsSync(LEDGER) ? readJSON<{ total: number; runs: unknown[] }>(LEDGER) : { total: 0, runs: [] };
  l.total += cost;
  l.runs.push({ at: new Date().toISOString(), model, cost, tag });
  writeJSON(LEDGER, l);
}

export type Part =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: "mp3" | "wav" } };

export const fileDataUrl = (p: string, mime: string) =>
  `data:${mime};base64,${readFileSync(p).toString("base64")}`;

export async function chat(opts: {
  model: string;
  system?: string;
  content: Part[] | string;
  json?: boolean;
  temperature?: number;
  tag: string;
  reasoning?: "low" | "medium" | "high";
}): Promise<{ text: string; cost: number }> {
  if (spent() > BUDGET) throw new Error(`budget stop: $${spent().toFixed(2)} spent`);
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.content },
    ],
    temperature: opts.temperature ?? 0.4,
    usage: { include: true },
  };
  if (opts.json) body.response_format = { type: "json_object" };
  if (opts.reasoning) body.reasoning = { effort: opts.reasoning };
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    let j: any;
    try { j = JSON.parse(raw); } catch { j = { error: { message: raw.slice(0, 300) } }; }
    if (res.ok && j.choices?.[0]?.message) {
      const cost = j.usage?.cost ?? 0;
      record(opts.model, cost, opts.tag);
      return { text: j.choices[0].message.content ?? "", cost };
    }
    if (attempt >= 3) throw new Error(`${opts.model}: ${res.status} ${JSON.stringify(j.error ?? j).slice(0, 400)}`);
    await new Promise((r) => setTimeout(r, 4000 * attempt));
  }
}

export function parseJSON<T>(s: string): T {
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (m ? m[1] : s).trim();
  const start = body.search(/[[{]/);
  // take the first balanced JSON value; models sometimes add prose after it
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") { depth--; if (depth === 0) return JSON.parse(body.slice(start, i + 1)); }
  }
  return JSON.parse(body.slice(start));
}

export async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

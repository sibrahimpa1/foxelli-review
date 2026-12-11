// Shared helpers for the offline pipeline (run with plain `node scripts/x.ts`).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = join(ROOT, "..", "data", "microdrama-review-examples");
export const MEDIA = join(ROOT, "public", "media");
export const CACHE = join(ROOT, ".cache");
export const OUT = join(ROOT, "evals"); // eval inputs and outputs that are committed (numbers and the strategist notes)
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

// ---------- OpenRouter: ledger, budgets, cache, provenance ----------
// Ledger: append-only JSONL so parallel scripts never lose a row (the legacy spend.json total is still counted).
const LEDGER_OLD = join(CACHE, "spend.json");
const LEDGER = join(CACHE, "spend.jsonl");
const FAILURES = join(CACHE, "failures.jsonl");
const CALLS = join(CACHE, "calls");
mkdirSync(CALLS, { recursive: true });
const argv = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
// Global hard stop for the whole project (SPEND_CAP_USD in .env.local) and a per-process run budget (--budget, default $2).
const GLOBAL_CAP = Number(process.env.SPEND_CAP_USD ?? 80);
const RUN_BUDGET = Number(argv("budget") ?? 2);
let runSpend = 0;
export const RUN_ID = argv("run") ?? argv("tag") ?? "adhoc";

export function spent(): number {
  const old = existsSync(LEDGER_OLD) ? readJSON<{ total: number }>(LEDGER_OLD).total : 0;
  const rows = existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).cost as number) : [];
  return old + rows.reduce((a, b) => a + b, 0);
}
export const runSpent = () => runSpend;
export function ledgerRows(): any[] {
  const old = existsSync(LEDGER_OLD) ? readJSON<{ runs: any[] }>(LEDGER_OLD).runs : [];
  const rows = existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return [...old, ...rows];
}
function record(row: Record<string, unknown>) {
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), run: RUN_ID, ...row }) + "\n");
}

export type Part =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: "mp3" | "wav" } };

export const fileDataUrl = (p: string, mime: string) =>
  `data:${mime};base64,${readFileSync(p).toString("base64")}`;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// Prompt hash = the text parts only (media is hashed separately into the cache key).
export function promptHash(content: Part[] | string, system?: string) {
  const text = typeof content === "string" ? content : content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
  return sha((system ?? "") + "\n" + text).slice(0, 12);
}
const PROMPT_LOCK = join(CACHE, "prompts.lock.json");
function lockPrompt(id: string, hash: string) {
  const l = existsSync(PROMPT_LOCK) ? readJSON<Record<string, string[]>>(PROMPT_LOCK) : {};
  if (!(l[id] ??= []).includes(hash)) { l[id].push(hash); writeJSON(PROMPT_LOCK, l); }
}

export type Provenance = { promptId: string; promptHash: string; model: string; at: string; costUsd: number; ms: number; cacheHit: boolean };

export async function chat(opts: {
  model: string;
  system?: string;
  content: Part[] | string;
  json?: boolean;
  temperature?: number;
  tag: string;
  promptId?: string;
  reasoning?: "low" | "medium" | "high";
  timeoutMs?: number;
  noCache?: boolean;
}): Promise<{ text: string; cost: number; provenance: Provenance }> {
  const promptId = opts.promptId ?? opts.tag.split(":")[0];
  const ph = promptHash(opts.content, opts.system);
  lockPrompt(promptId, ph);
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.content },
    ],
    temperature: opts.temperature ?? 0.4,
    usage: { include: true },
    // Internal footage: only route to providers that do not keep prompts for training.
    provider: { data_collection: "deny" },
  };
  if (opts.json) body.response_format = { type: "json_object" };
  if (opts.reasoning) body.reasoning = { effort: opts.reasoning };
  const payload = JSON.stringify(body);
  const key = sha(payload);
  const cf = join(CALLS, `${key}.json`);
  if (!opts.noCache && existsSync(cf)) {
    const c = readJSON<{ text: string; provenance: Provenance }>(cf);
    // cost 0: nothing was billed; savedUsd keeps what the original call cost so reports can show both
    record({ model: opts.model, cost: 0, savedUsd: c.provenance?.costUsd ?? 0, tag: opts.tag, promptId, promptHash: ph, cacheHit: true, key: key.slice(0, 16) });
    return { text: c.text, cost: 0, provenance: { ...c.provenance, cacheHit: true } };
  }
  if (spent() > GLOBAL_CAP) throw new Error(`budget stop: project spend $${spent().toFixed(2)} > cap $${GLOBAL_CAP}`);
  if (runSpend > RUN_BUDGET) throw new Error(`budget stop: this run spent $${runSpend.toFixed(2)} > --budget ${RUN_BUDGET}`);
  const hasVideo = typeof opts.content !== "string" && opts.content.some((p) => p.type === "video_url");
  const timeout = opts.timeoutMs ?? (hasVideo ? 240_000 : 120_000);
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now();
    let status = 0, err = "";
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(timeout),
      });
      status = res.status;
      const raw = await res.text();
      let j: any;
      try { j = JSON.parse(raw); } catch { j = { error: { message: raw.slice(0, 300) } }; }
      if (res.ok && j.choices?.[0]?.message) {
        const cost = j.usage?.cost ?? 0;
        const ms = Date.now() - t0;
        runSpend += cost;
        const provenance: Provenance = { promptId, promptHash: ph, model: opts.model, at: new Date().toISOString(), costUsd: cost, ms, cacheHit: false };
        record({ model: opts.model, cost, tag: opts.tag, promptId, promptHash: ph, inTokens: j.usage?.prompt_tokens, outTokens: j.usage?.completion_tokens, ms, attempt, provider: j.provider, cacheHit: false, key: key.slice(0, 16) });
        const text = j.choices[0].message.content ?? "";
        writeJSON(cf, { text, provenance });
        return { text, cost, provenance };
      }
      err = JSON.stringify(j.error ?? j).slice(0, 400);
    } catch (e) { err = (e as Error).message; }
    appendFileSync(FAILURES, JSON.stringify({ at: new Date().toISOString(), run: RUN_ID, tag: opts.tag, model: opts.model, status, attempt, err }) + "\n");
    // 4xx other than 408/429 will not get better by retrying
    if (attempt >= 3 || (status >= 400 && status < 500 && status !== 408 && status !== 429)) throw new Error(`${opts.model}: ${status} ${err}`);
    const base = status === 429 ? 8000 : 3000;
    await new Promise((r) => setTimeout(r, base * 2 ** (attempt - 1) + Math.random() * 1000));
  }
}

// Scripts call this at the end: a run with failed items exits non-zero instead of looking complete.
let failedItems = 0;
export const markFailed = () => { failedItems++; };
export function finish(label = RUN_ID) {
  console.log(`${label}: run spend $${runSpend.toFixed(3)}, project $${spent().toFixed(2)}${failedItems ? `, ${failedItems} FAILED` : ""}`);
  if (failedItems) process.exitCode = 1;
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

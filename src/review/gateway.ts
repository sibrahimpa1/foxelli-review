// The only place that talks to a model. Strict JSON schema output, explicit parameters, a budget reserved
// before each call, a call cap, retries with exponential backoff on transient errors, one repair attempt on a
// schema miss, and a trace row for every call. No retries after a timeout, no free-text JSON digging.
import { createHash } from "node:crypto";
import { z } from "zod";
import { FALLBACK_MODEL, LIMITS, PRICES, VIDEO_TOKENS_PER_SECOND, type StepConfig } from "./config.ts";
import type { TraceRow } from "./schema.ts";

export type Part =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: "mp3" | "wav" } };

export interface CallCache {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export class BudgetError extends Error {}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export class Gateway {
  readonly trace: TraceRow[] = [];
  private reserved = 0;
  private spent = 0;
  private calls = 0;
  private o: { reviewId: string; cache?: CallCache; apiKey?: string; deadline: number; signal?: AbortSignal };
  constructor(o: { reviewId: string; cache?: CallCache; apiKey?: string; deadline: number; signal?: AbortSignal }) { this.o = o; }

  get costUsd() { return this.spent; }
  get callCount() { return this.calls; }
  get hasKey() { return Boolean(this.o.apiKey); }

  private estimate(step: StepConfig, content: Part[], mediaSeconds: number) {
    const chars = content.reduce((a, p) => a + (p.type === "text" ? p.text.length : 0), 0);
    const images = content.filter((p) => p.type === "image_url").length;
    const inTok = mediaSeconds * VIDEO_TOKENS_PER_SECOND + images * 260 + chars / 4;
    const price = PRICES[step.model] ?? { in: 5, out: 20 };
    return (inTok * price.in + step.maxTokens * price.out) / 1e6;
  }

  async json<T>(o: {
    step: string;
    promptId: string;
    cfg: StepConfig;
    schema: z.ZodType<T>;
    content: Part[];
    mediaSeconds: number; // video/audio seconds in the request, for the reservation
  }): Promise<T> {
    const promptText = o.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
    const promptHash = sha(promptText).slice(0, 12);
    const jsonSchema = z.toJSONSchema(o.schema);
    const body = {
      model: o.cfg.model,
      messages: [{ role: "user", content: o.content }],
      temperature: o.cfg.temperature,
      max_tokens: o.cfg.maxTokens,
      reasoning: { effort: o.cfg.reasoning },
      response_format: { type: "json_schema", json_schema: { name: o.promptId.replace(/\W/g, "_"), strict: true, schema: jsonSchema } },
      usage: { include: true },
      // Uploaded footage is someone's internal material: no training, zero retention, and never a provider that ignores the schema.
      provider: { data_collection: "deny", zdr: true, require_parameters: true },
    };
    const key = sha(JSON.stringify(body));
    const row = (r: Partial<TraceRow>): TraceRow => ({
      reviewId: this.o.reviewId, step: o.step, model: o.cfg.model, promptId: o.promptId, promptHash,
      inTokens: 0, outTokens: 0, reasoningTokens: 0, costUsd: 0, ms: 0, cacheHit: false, ok: true, ...r,
    });

    const cached = await this.o.cache?.get(key);
    if (cached !== undefined) {
      const parsed = o.schema.safeParse(cached);
      if (parsed.success) { this.trace.push(row({ cacheHit: true })); return parsed.data; }
    }

    let messages = body.messages as unknown[];
    for (let repair = 0; repair < 2; repair++) {
      const text = await this.post({ ...body, messages }, o, row);
      let value: unknown;
      let problem = "";
      try { value = JSON.parse(text); } catch { problem = "response was not valid JSON"; }
      if (!problem) {
        const parsed = o.schema.safeParse(value);
        if (parsed.success) { await this.o.cache?.set(key, parsed.data); return parsed.data; }
        problem = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      }
      // one repair attempt that names the validation error; then the step fails
      messages = [...(body.messages as unknown[]), { role: "assistant", content: text.slice(0, 4000) }, { role: "user", content: `That output did not match the schema (${problem}). Return the corrected JSON only.` }];
    }
    throw new Error(`${o.step}: output failed the schema twice`);
  }

  private async post(body: Record<string, unknown>, o: { step: string; cfg: StepConfig; content: Part[]; mediaSeconds: number }, row: (r: Partial<TraceRow>) => TraceRow): Promise<string> {
    if (++this.calls > LIMITS.maxCalls) throw new BudgetError(`call cap of ${LIMITS.maxCalls} reached`);
    const est = this.estimate(o.cfg, o.content, o.mediaSeconds);
    if (this.spent + this.reserved + est > LIMITS.maxCostUsd) throw new BudgetError(`cost cap $${LIMITS.maxCostUsd} would be passed`);
    if (this.o.deadline - Date.now() < 15_000) throw new BudgetError("review deadline reached");
    if (!this.o.apiKey) throw new BudgetError("no model key configured");
    this.reserved += est;
    try {
      for (let attempt = 1; ; attempt++) {
        const t0 = Date.now();
        let status = 0;
        let err = "";
        let timedOut = false;
        try {
          // the time left is read on every attempt: a call that waited through retries has less of it
          const signals = [AbortSignal.timeout(Math.max(1_000, Math.min(o.cfg.timeoutMs, this.o.deadline - Date.now() - 5_000)))];
          if (this.o.signal) signals.push(this.o.signal);
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${this.o.apiKey}`, "Content-Type": "application/json", "X-Title": "cut-review" },
            // from the third try the router may also answer with the fallback model (same schema, same privacy routing)
            body: JSON.stringify(attempt >= 3 && FALLBACK_MODEL && FALLBACK_MODEL !== o.cfg.model ? { ...body, models: [FALLBACK_MODEL] } : body),
            signal: AbortSignal.any(signals),
          });
          status = res.status;
          const j = (await res.json().catch(() => ({}))) as {
            model?: string;
            choices?: { message?: { content?: string | null }; finish_reason?: string; error?: { message?: string } }[];
            usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
            error?: { message?: string };
          };
          const content = j.choices?.[0]?.message?.content;
          if (res.ok && typeof content === "string") {
            const cost = j.usage?.cost ?? 0;
            this.spent += cost;
            this.trace.push(row({
              ...(j.model && j.model !== o.cfg.model ? { model: j.model } : {}), // the fallback answered
              inTokens: j.usage?.prompt_tokens ?? 0, outTokens: j.usage?.completion_tokens ?? 0,
              reasoningTokens: j.usage?.completion_tokens_details?.reasoning_tokens ?? 0, costUsd: cost, ms: Date.now() - t0,
            }));
            return content;
          }
          // a 200 with no content still costs money: count it, and say why it was empty
          if (res.ok) this.spent += j.usage?.cost ?? 0;
          const c0 = j.choices?.[0];
          // provider messages can carry account URLs and key ids: keep the gist, drop links
          err = (j.error?.message ?? c0?.error?.message ?? (res.ok ? `empty answer (finish: ${c0?.finish_reason ?? "none"}, ${j.usage?.completion_tokens ?? 0} tokens)` : `HTTP ${status}`)).replace(/https?:\/\/\S+/g, "").replace(/\s*To increase, visit\s*/i, " ").replace(/\s+/g, " ").trim().slice(0, 160);
          if (status === 402) err = `out of model credit (${err})`;
          else if (status >= 400 && !err.includes(`HTTP ${status}`)) err = `${err} (HTTP ${status})`;
        } catch (e) {
          timedOut = (e as Error).name === "TimeoutError";
          err = timedOut ? "timeout" : (e as Error).message.slice(0, 200);
        }
        this.trace.push(row({ ok: false, error: `${status || ""} ${err}`.trim(), ms: Date.now() - t0 }));
        const transient = status === 429 || status >= 500 || (status === 0 && !timedOut);
        if (attempt >= LIMITS.attempts || !transient || this.o.signal?.aborted) throw new Error(`${o.step}: ${err}`);
        // exponential backoff with jitter; give up when the wait would leave no time for the call itself
        const wait = Math.min(LIMITS.retryBaseMs * 2 ** (attempt - 1), 30_000) * (1 + Math.random() * 0.25);
        if (this.o.deadline - Date.now() - wait < 20_000) throw new Error(`${o.step}: ${err}`);
        await new Promise((r) => setTimeout(r, wait));
      }
    } finally {
      this.reserved -= est;
    }
  }
}

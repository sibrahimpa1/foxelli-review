// Request guards shared by the API routes: same-origin check and in-memory limits.
// In-memory is per instance, which is enough locally; production keeps the same counters in Redis.
const hits = new Map<string, number[]>();
let day = new Date().toISOString().slice(0, 10);
let spentToday = 0;

export const DAILY_CAP_USD = Number(process.env.REVIEW_DAILY_CAP_USD ?? 5);
export const UPLOADS_PER_HOUR = Number(process.env.REVIEW_UPLOADS_PER_HOUR ?? 10);

export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers; the session cookie is SameSite=Lax anyway
  try { return new URL(origin).host === req.headers.get("host"); } catch { return false; }
}

export function rateLimited(key: string, perHour = UPLOADS_PER_HOUR) {
  const now = Date.now();
  const xs = (hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (xs.length >= perHour) { hits.set(key, xs); return true; }
  xs.push(now);
  hits.set(key, xs);
  return false;
}

export function spendOk() {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== day) { day = d; spentToday = 0; }
  return spentToday < DAILY_CAP_USD;
}
export const addSpend = (usd: number) => { spentToday += usd; };

// One review per file at a time: a double click or a second viewer waits for the same result.
const running = new Map<string, Promise<unknown>>();
export const lock = { get: (id: string) => running.get(id), set: (id: string, p: Promise<unknown>) => { running.set(id, p); p.finally(() => running.delete(id)); } };

export const clientKey = (req: Request) => req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "local";

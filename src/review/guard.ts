// Request guards shared by the API routes. The counters live in storage (disk locally, private Blob on
// Vercel), so every instance sees the same daily spend and upload rate.
import { recordSpend, recordUpload, spentToday, uploadsThisHour } from "./storage.ts";

export const DAILY_CAP_USD = Number(process.env.REVIEW_DAILY_CAP_USD ?? 30);
export const UPLOADS_PER_HOUR = Number(process.env.REVIEW_UPLOADS_PER_HOUR ?? 10);

export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers; the session cookie is SameSite=Lax anyway
  try { return new URL(origin).host === req.headers.get("host"); } catch { return false; }
}

// Counts and records in one step; a refused attempt is not recorded.
export async function uploadAllowed(key: string) {
  if ((await uploadsThisHour(key)) >= UPLOADS_PER_HOUR) return false;
  await recordUpload(key);
  return true;
}

export const spendOk = async () => (await spentToday()) < DAILY_CAP_USD;
export const addSpend = recordSpend;

// One review per file at a time on an instance: a double click or a second tab waits for the same result.
const running = new Map<string, Promise<unknown>>();
export const lock = { get: (id: string) => running.get(id), set: (id: string, p: Promise<unknown>) => { running.set(id, p); p.finally(() => running.delete(id)).catch(() => {}); } }; // the caller handles a failed review; this chain must not surface it again as an unhandled rejection

// Vercel sets x-real-ip; behind other proxies the last x-forwarded-for hop is the one our edge saw.
export const clientKey = (req: Request) => req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "local";

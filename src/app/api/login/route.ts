import { NextResponse } from "next/server";
import { COOKIE, SESSION_DAYS, checkPassword, issueSession } from "@/lib/auth";

// Brute-force brake: a fixed delay on every attempt plus 5 attempts per 10 minutes per IP.
// Serverless memory is per instance, so this is a brake, not a wall; a platform firewall rule on this path is the stronger control.
const WINDOW_MS = 10 * 60_000;
const MAX_TRIES = 5;
const tries = new Map<string, number[]>();

export async function POST(req: Request) {
  await new Promise((r) => setTimeout(r, 600));
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  const recent = (tries.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  const form = await req.formData();
  const password = String(form.get("password") ?? "").trim();
  const next = String(form.get("next") ?? "/");
  const safeNext = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
  const base = new URL(req.url);
  if (recent.length >= MAX_TRIES) {
    tries.set(ip, recent);
    return NextResponse.redirect(new URL(`/login?error=wait&next=${encodeURIComponent(safeNext)}`, base), 303);
  }
  const secret = process.env.SESSION_SECRET;
  if (!secret || !(await checkPassword(password, process.env.SITE_PASSWORD_HASH))) {
    tries.set(ip, [...recent, now]);
    return NextResponse.redirect(new URL(`/login?error=1&next=${encodeURIComponent(safeNext)}`, base), 303);
  }
  tries.delete(ip);
  const res = NextResponse.redirect(new URL(safeNext, base), 303);
  res.cookies.set(COOKIE, await issueSession(secret), { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86_400 });
  return res;
}

// Shared-password gate. Nothing secret lives in the repo:
// SITE_PASSWORD_HASH = "pbkdf2$<iterations>$<salt b64>$<hash b64>" and SESSION_SECRET come from the environment.
// The session cookie is "<issuedAt>.<HMAC-SHA256(issuedAt, SESSION_SECRET)>", valid 7 days; rotating the secret logs everyone out.
// Web Crypto only, so the same code runs in the proxy and in route handlers.
export const COOKIE = "cr_session";
export const SESSION_DAYS = 7;

const enc = new TextEncoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// Constant-time comparison of two strings of possibly different length.
export function safeEqual(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function hmac(msg: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

export async function issueSession(secret: string, now = Date.now()) {
  const at = String(now);
  return `${at}.${await hmac(at, secret)}`;
}

export async function verifySession(value: string | undefined, secret: string | undefined, now = Date.now()) {
  if (!value || !secret) return false;
  const [at, sig] = value.split(".");
  if (!at || !sig || !/^\d{13}$/.test(at)) return false;
  const age = now - Number(at);
  if (age < 0 || age > SESSION_DAYS * 86_400_000) return false;
  return safeEqual(sig, await hmac(at, secret));
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256));
}

export async function hashPassword(password: string, iterations = 210_000) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(await pbkdf2(password, salt, iterations))}`;
}

export async function checkPassword(password: string, stored: string | undefined) {
  if (!stored) return false;
  const [kind, it, salt, hash] = stored.split("$");
  if (kind !== "pbkdf2" || !it || !salt || !hash) return false;
  return safeEqual(b64(await pbkdf2(password, unb64(salt), Number(it))), hash);
}

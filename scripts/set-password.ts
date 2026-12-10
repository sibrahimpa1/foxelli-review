// Generates a new site password, its PBKDF2 hash and a new session secret.
// Writes them to the git-ignored ACCESS.md one folder up and prints only the env values to pipe into `vercel env add`.
// Usage: node scripts/set-password.ts   (then: see the printed commands)
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import { hashPassword } from "../src/lib/auth.ts";
import { ROOT } from "./lib.ts";

const WORDS = ["amber", "slate", "reel", "frame", "dolly", "matte", "grain", "focus", "splice", "gaffer", "boom", "lens", "fader", "tally", "slug", "cue", "proxy", "jib", "iris", "tripod"];
const pick = () => WORDS[randomInt(WORDS.length)];
const password = `${pick()}-${pick()}-${pick()}-${randomInt(10, 99)}`;
const hash = await hashPassword(password);
const secret = randomBytes(32).toString("base64url");
const access = join(ROOT, "..", "ACCESS.md");
const prev = existsSync(access) ? readFileSync(access, "utf8") : "";
const url = prev.match(/URL: (\S+)/)?.[1] ?? "https://foxelli-review.vercel.app";
writeFileSync(access, `# Cut review access\n\nPassword for the deployed app (share only with Foxelli): ${password}\n\nURL: ${url}\nRotated: ${new Date().toISOString().slice(0, 10)}. Sessions last 7 days.\nLocal dev (pnpm dev) needs no password.\n`);
writeFileSync(join(ROOT, ".cache", "env.prod"), `SITE_PASSWORD_HASH=${hash}\nSESSION_SECRET=${secret}\n`);
console.log("new password written to ../ACCESS.md; env values in .cache/env.prod (git-ignored)");

// The house review guide: what the strategists check, how they write and what they leave alone, distilled
// from the example notes.
//
// Two versions exist. The guides the numbers were measured with quote the strategists' notes, which are
// Foxelli's internal material, so they stay out of the repo in guides/private (one per series, each built from
// the other three, so the eval scores a series with a guide that never saw its notes). house-guide.md is the
// guide the live app uses with every quote and example reworded; a fresh clone runs on it. A deploy built from
// git has no private folder, so the live guide can also come from REVIEW_GUIDE_B64 (the file, base64).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "src/review/guides");
const LIVE = "The Haunted Crew"; // the guide built without this series, so it holds no notes from the cut the app may be shown
const privateFile = (series: string) => join(DIR, "private", `${series}.md`);

export const PUBLIC_GUIDE = readFileSync(join(DIR, "house-guide.md"), "utf8");
export const guideFor = (series: string) => (existsSync(privateFile(series)) ? readFileSync(privateFile(series), "utf8") : PUBLIC_GUIDE);
const fromEnv = process.env.REVIEW_GUIDE_B64 ? Buffer.from(process.env.REVIEW_GUIDE_B64, "base64").toString("utf8") : "";
const measured = existsSync(privateFile(LIVE)) ? readFileSync(privateFile(LIVE), "utf8") : fromEnv.includes("What they check") ? fromEnv : "";
export const LIVE_GUIDE = measured || PUBLIC_GUIDE;
export const GUIDE_SOURCE: "measured" | "public" = measured ? "measured" : "public";

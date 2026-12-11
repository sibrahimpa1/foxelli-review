// House review guides distilled from the example strategist notes. Each file was built from the other three
// series only, so the eval scores a series with a guide that never saw its notes. The live app uses the guide
// built without The Haunted Crew (from three series), so it carries no notes from the cut it may be shown.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "src/review/guides");
export const guideFor = (series: string) => readFileSync(join(DIR, `${series}.md`), "utf8");
export const LIVE_GUIDE = guideFor("The Haunted Crew");

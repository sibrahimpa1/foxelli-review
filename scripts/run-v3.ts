// Runs the live pipeline (src/review) on every example cut that has strategist notes, with the leave-one-series-out
// guide, and writes one ReviewResult per cut for the scorers. Identical model calls come from the call cache at $0,
// so a re-run after a merge or detector change costs nothing.
//
//   node scripts/run-v3.ts --run v3-a [--budget 10] [--only "The Haunted Crew"] [--cut "Episode 01|v1"] [--noModels] [--concurrency 2]
//
// Then: node scripts/evals/v3adapter.ts --run v3-a --in .cache/v3/runs/v3-a
//       node scripts/eval.ts --run v3-a --repeats 3 --shuffle --budget 1      (paid judge)
//       node scripts/evals/brief.ts --run v3-a
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./lib.ts"; // also loads .env.local
import { reviewEpisode } from "../src/review/pipeline.ts";
import { callCache } from "../src/review/storage.ts";
import { guideFor } from "../src/review/guides.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k: string) => process.argv.includes(`--${k}`);
const run = arg("run");
if (!run || !/^[\w.-]+$/.test(run)) { console.error("usage: node scripts/run-v3.ts --run <name> [--budget 10] [--only <series>] [--noModels]"); process.exit(1); }
const budget = Number(arg("budget", "10"));
const only = arg("only");
const cutFilter = arg("cut"); // substring of "<Series>|<Episode>|v<N>"
const noModels = flag("noModels");
const concurrency = Number(arg("concurrency", "2"));
const out = join(process.cwd(), ".cache", "v3", "runs", run);
mkdirSync(out, { recursive: true });

type Cut = { series: string; episode: string; v: number; file: string };
const cuts: Cut[] = [];
for (const series of readdirSync(DATA).filter((s) => !s.includes(".") && (!only || s === only))) {
  for (const episode of readdirSync(join(DATA, series))) {
    const nf = join(DATA, series, episode, "notes.json");
    if (!existsSync(nf)) continue;
    for (const ver of JSON.parse(readFileSync(nf, "utf8")).versions as { version: number; video: string; notes: unknown[] }[]) {
      if (ver.notes.length && (!cutFilter || `${series}|${episode}|v${ver.version}`.includes(cutFilter))) cuts.push({ series, episode, v: ver.version, file: join(DATA, series, episode, ver.video) });
    }
  }
}

let spent = 0;
let stopped = false;
const queue = [...cuts];
async function worker() {
  for (let c = queue.shift(); c && !stopped; c = queue.shift()) {
    const name = `${c.series}|${c.episode}|v${c.v}`;
    const dest = join(out, `${name}.json`);
    if (existsSync(dest) && !flag("force")) { console.log(`skip ${name} (exists)`); continue; }
    if (spent >= budget) { stopped = true; console.log(`budget $${budget} reached, stopping`); break; }
    // the file name a studio would give the cut: the episode number, no series title
    const r = await reviewEpisode(c.file, { guide: guideFor(c.series), cache: callCache, noModels, name: `${c.episode} v${c.v}.mp4` });
    spent += r.costUsd;
    writeFileSync(dest, JSON.stringify(r));
    const failed = r.partial.length ? `, incomplete: ${r.partial.join(", ")}` : "";
    console.log(`${name}: ${r.notes.length} notes (+${r.more.length} more), $${r.costUsd.toFixed(3)}, ${(r.ms / 1000).toFixed(0)} s${failed}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
console.log(`${cuts.length} cuts, spent $${spent.toFixed(2)} of $${budget}; results in ${out}`);

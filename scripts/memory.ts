// Series memory: turn strategist notes from earlier episodes into durable rules for later ones.
// Usage: node scripts/memory.ts --run m1            (builds memory per series from all but the last episode)
//        node scripts/memory.ts --run m1 --test     (reviews Demon King Ep06 with the Ep04 memory, writes run r-mem)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listEpisodes, chat, parseJSON, writeJSON, readJSON, pool, CACHE } from "./lib.ts";
import { reviewCut } from "./review.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
export type Memory = { series: string; fromEpisodes: string[]; rules: { rule: string; kind: "character" | "look" | "storytelling" | "audio" | "format"; who?: string; source: string }[] };

export async function buildMemory(series: string, episodes: ReturnType<typeof listEpisodes>, tag: string): Promise<Memory> {
  const notes = episodes.flatMap((ep) => ep.versions.flatMap((v) => v.notes.map((n) => `[${ep.episode} v${v.version}] ${n.text.replace(/\n/g, " / ")}${n.replies?.length ? ` (reply: ${n.replies.join(" / ")})` : ""}`)));
  const r = await chat({
    model: "anthropic/claude-sonnet-5.5", json: true, temperature: 0.2, tag,
    content: `These are strategist notes on earlier episodes of the series "${series}". Extract the durable rules a reviewer must check on FUTURE episodes of this series: how a character must look, move and speak; recurring storytelling standards; audio/VO standards; on-screen text format.
Skip one-off fixes that only make sense for that scene (a specific line change, a specific prop). Merge duplicates. Each rule is a checkable sentence. 6-15 rules.
Return {"rules":[{"rule":"...","kind":"character|look|storytelling|audio|format","who":"character name if any","source":"the note it came from, verbatim, shortened"}]}

Notes:\n${notes.join("\n")}`,
  });
  return { series, fromEpisodes: episodes.map((e) => e.episode), rules: parseJSON<{ rules: Memory["rules"] }>(r.text).rules };
}

export const memoryText = (m: Memory) => m.rules.map((r) => `- ${r.who ? `${r.who}: ` : ""}${r.rule} (from ${m.fromEpisodes.join(", ")}: "${r.source}")`).join("\n");

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run", "m1")!;
  const eps = listEpisodes();
  for (const series of [...new Set(eps.map((e) => e.series))]) {
    const mine = eps.filter((e) => e.series === series);
    const f = join(CACHE, "memory", run, `${series}.json`);
    if (existsSync(f)) continue;
    // memory a NEW episode would get: built from every episode we have (for the app);
    // the eval below uses only episodes before the one under test.
    const m = await buildMemory(series, mine, `memory:${run}`);
    writeJSON(f, m);
    console.log(`${series}: ${m.rules.length} rules from ${m.fromEpisodes.join(", ")}`);
  }
  if (process.argv.includes("--test")) {
    const dk = eps.filter((e) => e.series === "Bound to the Demon King");
    const ep4 = dk.find((e) => e.episode === "Episode 04")!, ep6 = dk.find((e) => e.episode === "Episode 06")!;
    const f = join(CACHE, "memory", run, "_test-ep04-only.json");
    const mem = existsSync(f) ? readJSON<Memory>(f) : await buildMemory(ep4.series, [ep4], `memory:${run}`);
    writeJSON(f, mem);
    const model = arg("model", "google/gemini-4-neon")!, out = arg("out", "r-mem")!;
    const guide = readFileSync(join(CACHE, "guides", `${ep6.series}.md`), "utf8");
    await pool(ep6.versions.filter((v) => v.notes.length), 3, async (v) => {
      const of = join(CACHE, "runs", out, `${ep6.series}|${ep6.episode}|v${v.version}.json`);
      if (existsSync(of)) return;
      const r = await reviewCut({ model, series: ep6.series, episode: ep6.episode, v: v.version, guide, memory: memoryText(mem), tag: `review:${out}` });
      writeJSON(of, { model, run: out, series: ep6.series, episode: ep6.episode, v: v.version, ...r });
      console.log(`Ep06 v${v.version} with memory: ${r.notes.length} notes`);
    });
  }
}

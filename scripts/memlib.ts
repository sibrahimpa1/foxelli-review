// Series memory helpers (separate module: review.ts and memory.ts both import it, so no import cycle).
import { chat, parseJSON, listEpisodes } from "./lib.ts";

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


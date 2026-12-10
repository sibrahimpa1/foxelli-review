// Output validation for model notes: no new dependency, hand-written checks.
// Every model-produced note passes through validateNotes before it is stored.
import { CATEGORIES } from "./style.ts";

export type Sev = "must" | "should" | "nit";
export type ValidNote = { time: number; end?: number; cats: string[]; sev: Sev; text: string; fix?: string; [k: string]: unknown };
export type ValidationReport = { kept: number; dropped: number; repaired: number; errors: string[]; unknownCats: Record<string, number> };

const CATS = new Set(Object.keys(CATEGORIES));
// Aliases the models use for categories that exist under another name.
const CAT_ALIAS: Record<string, string> = { staging: "composition", tone: "story-beat", audio: "voice-audio", voice: "voice-audio", acting: "performance", logic: "clarity", "ai-look": "ai-artifact", text: "on-screen-text" };
const URL_RE = /(https?:\/\/|www\.)\S+|\[[^\]]*\]\([^)]*\)/i;

export function validateNotes(raw: unknown, o: { duration: number }): { notes: ValidNote[]; report: ValidationReport } {
  const report: ValidationReport = { kept: 0, dropped: 0, repaired: 0, errors: [], unknownCats: {} };
  const list = Array.isArray(raw) ? raw : [];
  const notes: ValidNote[] = [];
  list.forEach((n: any, i) => {
    const err = (m: string) => { report.errors.push(`#${i}: ${m}`); report.dropped++; };
    if (!n || typeof n !== "object") return err("not an object");
    const time = Number(n.time);
    if (!Number.isFinite(time)) return err("time missing");
    if (typeof n.text !== "string" || n.text.trim().length < 8) return err("text missing or too short");
    if (URL_RE.test(n.text) || (n.fix && URL_RE.test(String(n.fix)))) return err("contains a URL or link");
    let repaired = false;
    const t = Math.min(Math.max(0, time), Math.max(0, o.duration - 0.05));
    if (t !== time) repaired = true;
    let end = n.end != null ? Number(n.end) : undefined;
    if (end != null && (!Number.isFinite(end) || end < t)) { end = undefined; repaired = true; }
    if (end != null && end > o.duration) { end = o.duration; repaired = true; }
    const cats: string[] = [];
    for (const c0 of Array.isArray(n.cats) ? n.cats : []) {
      const c = CAT_ALIAS[String(c0)] ?? String(c0);
      if (CATS.has(c)) { if (!cats.includes(c)) cats.push(c); if (c !== c0) repaired = true; }
      else { report.unknownCats[String(c0)] = (report.unknownCats[String(c0)] ?? 0) + 1; repaired = true; }
    }
    if (!cats.length) { cats.push("clarity"); repaired = true; }
    const sev: Sev = n.sev === "must" || n.sev === "should" || n.sev === "nit" ? n.sev : (repaired = true, "should");
    const text = n.text.trim().slice(0, 400);
    const fix = typeof n.fix === "string" && n.fix.trim() ? n.fix.trim().slice(0, 300) : undefined;
    if (repaired) report.repaired++;
    report.kept++;
    notes.push({ ...n, time: +t.toFixed(2), ...(end != null ? { end: +end.toFixed(2) } : { end: undefined }), cats, sev, text, fix });
  });
  return { notes: notes.sort((a, b) => a.time - b.time), report };
}

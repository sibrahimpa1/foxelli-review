// The blind check applied in code. Observers described the video without seeing any note; a text call compared each
// note with what they saw and heard, claim by claim. Here a note whose main claim was the opposite leaves the lists
// (it stays visible below them, with the observer's words), and a note with one contradicted side claim loses it.
import { oneSentence, plain } from "./merge.ts";
import type { CheckOutput, Note } from "./schema.ts";

type Verdict = CheckOutput["notes"][number];
// A check that would remove more than this share of what it looked at is not believed: an observer that described
// the wrong scene contradicts everything, and then the review is better left as the editor wrote it.
export const CHECK_MAX_REMOVED = 0.4;

export function applyCheck(o: { notes: Note[]; more: Note[]; verdicts: Verdict[] }) {
  const by = new Map(o.verdicts.map((v) => [v.id, v]));
  // the observer's own words are the evidence; a verdict without a quoted opposite changes nothing
  const quote = (id: string) => (by.get(id)?.claims.find((c) => c.status === "opposite")?.quote ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const checkable = (n: Note) => !n.sources.includes("detector"); // a measured note is a measurement, not a reading
  const listed = [...o.notes, ...o.more.filter((n) => n.left === "smaller")];
  const checked = listed.filter((n) => checkable(n) && by.has(n.id));
  const gone = new Set(checked.filter((n) => by.get(n.id)!.verdict === "contradicted" && quote(n.id)).map((n) => n.id));
  if (gone.size > Math.max(2, checked.length * CHECK_MAX_REMOVED)) throw new Error(`the check contradicted ${gone.size} of ${checked.length} notes, which is not believable`);
  let amended = 0;
  const fix = (n: Note): Note => {
    const v = by.get(n.id);
    if (!v || v.verdict !== "partly" || !checkable(n) || !quote(n.id)) return n;
    const text = plain(oneSentence(v.text.trim()));
    if (text.length < 20 || text.length >= n.text.length) return n; // the check only ever takes a claim out
    amended++;
    return { ...n, text, was: n.text, check: quote(n.id) };
  };
  return {
    notes: o.notes.filter((n) => !gone.has(n.id)).map(fix),
    more: [
      ...o.more.filter((n) => !gone.has(n.id)).map((n) => (n.left === "smaller" ? fix(n) : n)),
      ...listed.filter((n) => gone.has(n.id)).map((n) => ({ ...n, left: "contradicted" as const, check: quote(n.id) })),
    ].sort((a, b) => a.t - b.t),
    checked: checked.length, contradicted: gone.size, amended,
  };
}

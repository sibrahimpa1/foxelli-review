// The editor's answer applied to the merged list, in code: which candidates become the review, which the second
// list of smaller notes, which are left out and why. The model chooses and words the notes; times, categories, sources and evidence stay those of the
// candidates, so a note's timecode is still the one a pass read from the bar.
import { SHAPE } from "./config.ts";
import { LABEL, PRIORITY, oneSentence, plain } from "./merge.ts";
import type { EditOutput, Note } from "./schema.ts";

// The most notes in the review, and again in the second list. The editor is told to stop earlier.
export const maxNotes = (duration: number) => Math.min(SHAPE.editMax, Math.max(SHAPE.editMin, Math.ceil(duration / SHAPE.editSecondsPerNote)));

export function applyEdit(o: { notes: Note[]; more: Note[]; out: EditOutput; duration: number }): { notes: Note[]; more: Note[] } {
  const byId = new Map(o.notes.map((n) => [n.id, n]));
  const used = new Set<string>();
  const kept: Note[] = [];
  const left: Note[] = [];
  const smaller: Note[] = [];
  const max = maxNotes(o.duration);
  // the review first, then the second list; what the review has no room for moves down to the second list
  for (const e of [...o.out.notes, ...o.out.smaller]) {
    const main = byId.get(e.main);
    const text = e.text.trim();
    if (!main || used.has(main.id) || !text) continue; // an id the model made up, or one it used twice
    const second = kept.length >= max || o.out.smaller.includes(e);
    if (second && smaller.length >= max) continue; // the rest stays out, as "not worth it"
    const members = [main, ...e.ids.filter((id) => id !== main.id && byId.has(id) && !used.has(id)).map((id) => byId.get(id)!)];
    members.forEach((m) => used.add(m.id));
    const sources = [...new Set(members.flatMap((m) => m.sources))].sort((a, b) => PRIORITY[a] - PRIORITY[b]);
    // the same problem again later in the episode: one time per 4 s, each at least 4 s from the note itself
    const later = [...members.slice(1).map((m) => ({ t: m.t, timecode: m.timecode })), ...members.flatMap((m) => m.also ?? [])]
      .sort((a, b) => a.t - b.t)
      .reduce<{ t: number; timecode: string }[]>((a, x) => (Math.abs(x.t - main.t) >= 4 && (!a.length || x.t - a[a.length - 1].t >= 4) ? [...a, x] : a), []);
    const note: Note = {
      ...main, severity: second ? "minor" : e.severity, text: plain(oneSentence(text)), fix: e.fix.trim(), sources,
      why: members.find((m) => m.sources.includes("detector"))?.why ?? (sources.length > 1 ? `${sources.length} views agree` : LABEL[sources[0]]),
      also: later.length ? later : undefined, replaces: members.map((m) => m.id), rank: kept.length + smaller.length + 1,
    };
    if (second) smaller.push({ ...note, left: "smaller" });
    else kept.push(note);
    for (const m of members.slice(1)) left.push({ ...m, left: "repeat" });
  }
  if (!kept.length) throw new Error("the editor returned no usable notes");
  // about one note in four is critical at most; past that the later ones in the editor's order are minor
  const allowed = Math.max(1, Math.ceil(kept.length * SHAPE.editCriticalShare));
  let crit = 0;
  for (const n of kept) if (n.severity === "critical" && ++crit > allowed) n.severity = "minor";
  const gone = new Set(o.out.notThere);
  for (const n of o.notes) if (!used.has(n.id)) left.push({ ...n, left: gone.has(n.id) ? "not-there" : "not-worth-it" });
  return {
    notes: kept.sort((a, b) => a.t - b.t),
    more: [...smaller, ...left, ...o.more.map((n) => ({ ...n, left: n.left ?? ("unconfirmed" as const) }))].sort((a, b) => a.t - b.t),
  };
}

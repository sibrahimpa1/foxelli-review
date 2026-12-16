// Formatting and labels shared by the upload, result and list screens. Client-safe: no data imports.
import type { Note } from "@/review/schema";

export const CATS = ["Character consistency", "Continuity", "Visual defects", "Audio", "Story", "Editing", "Performance"];

export const tc = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
export const money = (x: number) => `$${x.toFixed(x < 0.1 ? 3 : 2)}`;
export const secs = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

const one = new Intl.PluralRules("en");
export const count = (n: number, noun: string) => `${n} ${one.select(n) === "one" ? noun : `${noun}${/(?:s|x|ch|sh)$/.test(noun) ? "es" : "s"}`}`;

// What one pass cost: the sum of its own model calls in the trace. (The pipeline used to store the change in the
// running total while the pass ran, which also counted the passes running beside it.)
export function passCost(trace: { step: string; costUsd: number }[], name: string, stored: number) {
  const rows = trace.filter((r) => (name === "character and continuity" ? /^(?:ledger|compare)/.test(r.step) : r.step === name));
  return rows.length ? rows.reduce((a, r) => a + r.costUsd, 0) : stored;
}

const stamp = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : stamp.format(d); };

// The passes of the pipeline, in the words a strategist would use. Server names look like "shots2 1/2".
const PASS: Record<string, string> = {
  watch: "Viewer pass",
  shots: "Shot by shot",
  shots2: "Shot by shot, second look",
  voice: "Voice and acting",
  dialogue: "Dialogue",
  visual: "Picture check",
  audio: "Sound only",
  slowed: "Slow motion",
  "character and continuity": "Characters and continuity",
  gap: "Second look",
  edit: "Editor",
  verify: "Verification",
};
export function passLabel(name: string) {
  const m = name.match(/^(.*?)(?: (\d+)\/(\d+))?$/);
  const base = PASS[m?.[1] ?? name] ?? name;
  return m?.[2] ? `${base}, part ${m[2]} of ${m[3]}` : base;
}

// Why a note can be trusted, shown only when it adds something: a measurement, or several passes agreeing.
export function backing(n: Note): string | null {
  if (n.sources.includes("detector")) return n.why.replace(/^measured\s*/i, "Measured: ");
  const passes = n.sources.length;
  return passes > 1 ? `${passes} passes agree` : null;
}

// "Start here": the notes most like what a strategist writes. On the 12 example cuts, story notes were the kind
// most likely to match a strategist note in each of the four series (learned from the other three), so they come
// first, critical ones before the rest. The first 15 per cut hold 18 of the 57 matches; a random 15 hold 12.
// Nothing leaves the review: this only says where to begin. Returned in the order of the video.
const FIRST = ["Story", "Editing", "Continuity", "Visual defects", "Character consistency", "Performance", "Audio"];
export function startHere<T extends Pick<Note, "category" | "severity" | "t">>(notes: T[], k = 15): T[] {
  if (notes.length < k + 5) return []; // a short list needs no shortlist
  const rank = (n: T) => { const i = FIRST.indexOf(n.category); return (i < 0 ? FIRST.length : i) * 2 + (n.severity === "critical" ? 0 : 1); };
  return [...notes].sort((a, b) => rank(a) - rank(b) || a.t - b.t).slice(0, k).sort((a, b) => a.t - b.t);
}

// What the editor left out of the review, by reason. Reviews made before the editor have one unnamed group.
const LEFT: { left: NonNullable<Note["left"]>; title: (n: number) => string; note: string }[] = [
  { left: "contradicted", title: (n) => `${count(n, "note")} contradicted by a second look`, note: "Two observers described the video with sound without seeing any note. What they saw or heard at these moments was the opposite of the note, so it was taken out." },
  { left: "repeat", title: (n) => `${count(n, "repeat")} of a note in the review`, note: "The same problem written again by another pass, or at another moment. The review keeps one note for it." },
  { left: "not-worth-it", title: (n) => `${n} too small to act on`, note: "The editor found these true but would not stop the video for them." },
  { left: "not-there", title: (n) => `${n} not found in the video`, note: "The editor watched for these and could not see or hear them." },
  { left: "unconfirmed", title: (n) => `${count(n, "measurement")} no pass confirmed`, note: "Volume jumps, freezes and character changes that code measured and no viewing pass noticed." },
];
// The editor's second list: true, distinct notes it would not send first. Shown under the review and in the export.
export const smallerNotes = (more: Note[]) => more.filter((n) => n.left === "smaller");
export function leftOut(more: Note[]) {
  const groups = LEFT.map((g) => ({ ...g, notes: more.filter((n) => n.left === g.left) })).filter((g) => g.notes.length).map((g) => ({ key: g.left, title: g.title(g.notes.length), note: g.note, notes: g.notes }));
  const old = more.filter((n) => !n.left);
  return { groups, old, dropped: groups.reduce((a, g) => a + g.notes.length, 0) };
}

// Spreadsheet-safe CSV: a cell starting with = + - @ is prefixed so it cannot run as a formula.
export function toCsv(notes: Note[], smaller: Note[] = []) {
  const cell = (s: string) => { const v = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return `"${v.replace(/"/g, '""')}"`; };
  const first = new Set(startHere(notes));
  const row = (n: Note, list: string) => [n.timecode, n.category, n.severity, n.text, n.fix ?? "", (n.also ?? []).map((a) => a.timecode).join(" "), first.has(n) ? "yes" : "", list].map(cell).join(",");
  return ["timecode,category,severity,description,fix,also_at,start_here,list", ...notes.map((n) => row(n, "review")), ...smaller.map((n) => row(n, "smaller"))].join("\n");
}
export function download(name: string, body: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

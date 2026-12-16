// Deterministic merge: no model call. Same-category notes within 2 s are one note; agreement between views
// is kept as a vote count. A fixed time-based ceiling, a timecode clamp into the shot, and a cap on critical.
// A measurement no view confirmed stays out of the review, and the same problem at several moments is one note
// that lists the later moments.
// Our labels show no signal that could rank notes better than this (a trained ranker scored AUC 0.43), so the
// ordering is simple on purpose: agreement between views, then severity, then source.
import { SHAPE } from "./config.ts";
// Off by default: merging every same-category note inside a shot dropped notes strategists had written.
const SAME_SHOT = process.env.REVIEW_SAME_SHOT === "on";
// Off by default: on the test cut the rules took 8 notes out of 63 and the judge then matched 13-14 strategist notes
// instead of 16 (three judgings each), so they cut found issues as fast as they cut notes.
const RULES = process.env.REVIEW_NOTE_RULES === "on";
import { KIND_TO_CATEGORY, tc, type Kind, type Note, type Severity, type Source, type ViewNote } from "./schema.ts";
import type { Finding } from "./detectors.ts";

type Cand = { t: number; kind: Kind; severity: Severity; text: string; fix: string; source: Source; why?: string; frames?: number[] };
type Cluster = { rep: Cand; sources: Set<Source>; severity: Severity; members: Cand[] };

// which note represents a cluster, and which wins under the ceiling when agreement and severity tie
export const PRIORITY: Record<Source, number> = { detector: 0, slowed: 1, shots: 2, watch: 3, visual: 4, voice: 5, dialogue: 6, audio: 7 };
export const LABEL: Record<Source, string> = { detector: "measured", slowed: "slowed view", shots: "shot-by-shot view", watch: "watch view", voice: "voice and acting view", dialogue: "dialogue view", visual: "picture and character view", audio: "audio view" };

export function merge(o: {
  views: { source: Source; notes: ViewNote[] }[];
  findings: Finding[];
  shots: number[];
  duration: number;
}): { notes: Note[]; more: Note[] } {
  const cands: Cand[] = [
    ...o.findings.map((f): Cand => ({ ...f, source: "detector" })),
    ...o.views.flatMap((v) => v.notes.filter((n) => Number.isFinite(n.t) && n.text.trim()).map((n): Cand => ({ ...n, t: Math.min(Math.max(0, n.t), o.duration - 0.05), source: v.source }))),
  ].sort((a, b) => a.t - b.t || PRIORITY[a.source] - PRIORITY[b.source] || a.text.localeCompare(b.text));

  // Every view's notes compete for the review on equal terms. An earlier gate held back audio-view notes without a
  // second source; on the 12 example cuts the held notes matched a strategist note more often (13.5%) than the
  // notes it kept (6%), so it was removed.
  const pool = cands;

  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z']{4,}/g) ?? []);
  const overlap = (a: string, b: string) => { const A = words(a), B = words(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.max(1, Math.min(A.size, B.size)); };
  // one note per problem: same category and either within 2 s or inside the same shot
  const shotOf = (t: number) => o.shots.filter((s) => s <= t + 0.05).length;
  const cluster = (list: Cand[]) => {
    const out: Cluster[] = [];
    for (const c of list) {
      const cat = KIND_TO_CATEGORY[c.kind];
      // A note on the words of a line is its own problem even when another pass has a story note at the same
      // moment. Merged by time alone, 64 of the dialogue pass's 90 notes on the 12 example cuts disappeared into
      // such notes and 3 of its 5 new matches went with them. It joins another pass's note only when both say
      // the same thing.
      const apart = (k: Cluster) => (c.source === "dialogue") !== k.members.every((m) => m.source === "dialogue");
      const hit = out.find((k) => (!apart(k) && KIND_TO_CATEGORY[k.rep.kind] === cat && (Math.abs(k.rep.t - c.t) <= 2 || (SAME_SHOT && shotOf(k.rep.t) === shotOf(c.t))))
        // the same problem filed under two categories: within 1 s and sharing most of its content words
        || (Math.abs(k.rep.t - c.t) <= (apart(k) ? 2 : 1) && overlap(k.rep.text, c.text) >= 0.35));
      if (!hit) { out.push({ rep: c, sources: new Set([c.source]), severity: c.severity, members: [c] }); continue; }
      hit.members.push(c);
      hit.sources.add(c.source);
      if (c.severity === "critical") hit.severity = "critical";
      // equal sources (the two shot passes): the fuller sentence represents the cluster, so the result does not
      // depend on which call finished first
      if (PRIORITY[c.source] < PRIORITY[hit.rep.source] || (PRIORITY[c.source] === PRIORITY[hit.rep.source] && c.text.length > hit.rep.text.length)) hit.rep = c;
    }
    return out;
  };

  const nextCut = (t: number) => o.shots.find((s) => s > t + 0.05) ?? o.duration;
  const toNote = (k: Cluster, i: number): Note => {
    let t = k.rep.t;
    // Model views put notes at the shot start; strategists note the moment they notice, a median 1.7 s later.
    // Move into the shot by at most 1.5 s and never past its middle. Measured and slowed-view times are exact.
    if (!["detector", "slowed", "voice", "dialogue", "visual"].includes(k.rep.source)) t = t + Math.min(SHAPE.clampMax, (nextCut(t) - t) / 2);
    const why = k.rep.source === "detector" ? k.rep.why! : k.sources.size > 1 ? `${k.sources.size} views agree` : LABEL[k.rep.source];
    const frames = k.rep.frames ?? (["character", "continuity"].includes(k.rep.kind) ? [Math.max(0, t - 0.6), t + 0.4] : [t]);
    return {
      id: `n${i}-${Math.round(t * 10)}`, t: Number(t.toFixed(2)), timecode: tc(t), category: KIND_TO_CATEGORY[k.rep.kind], kind: k.rep.kind,
      severity: k.severity, text: plain(oneSentence(k.rep.text)), fix: k.rep.fix.trim(), sources: [...k.sources].sort((a, b) => PRIORITY[a] - PRIORITY[b]), why,
      evidence: { frames: frames.map((f) => Number(Math.min(Math.max(0, f), o.duration - 0.05).toFixed(2))) },
    };
  };

  // Two rules keep weak notes out of the review (they go to "more"). On 351 notes from four test cuts they removed
  // a quarter of the notes and 1 of the 45 that matched a strategist note:
  // 1. a measurement no view mentions stays out unless it is critical (cut-off line, black frames, long freeze,
  //    large volume jump); a note from the sound-only view alone stays out (0 of 52 matched);
  // 2. a sound note needs two sources (3% of sound notes matched).
  // A third rule (minor picture nitpicks from one view) was tried and dropped: it removed a note on a fake-looking
  // ghost that the strategist had also written.
  const all = cluster(pool);
  const weak = (k: Cluster) => {
    // On the 12 example cuts, 138 of the 1,099 review notes were measurements no view had mentioned (freezes, black
    // frames, volume jumps, silences) and one of them matched a strategist note. They are listed under "more".
    // A change reported only by the character and continuity log goes there too: on the same cuts a rater who
    // watched the episode called 15 of 16 such notes wrong, and none of the 46 matched a strategist note.
    if (!RULES) return k.sources.size === 1 && (k.rep.source === "detector" || k.rep.source === "visual");
    const single = k.sources.size === 1, src = k.rep.source;
    const hardDefect = src === "detector" && k.severity === "critical" && ["voice-audio", "ai-artifact"].includes(k.rep.kind);
    if (hardDefect) return false;
    if (single && (src === "detector" || src === "audio")) return true;
    if (k.rep.kind === "voice-audio" && single) return true;
    return false;
  };
  const detectorOnly = all.filter(weak);
  // a measurement no view mentioned fills only the room the views leave under the ceiling
  const measuredOnly = (k: Cluster) => (k.sources.size === 1 && k.rep.source === "detector" ? 1 : 0);
  const ranked = all.filter((k) => !detectorOnly.includes(k)).sort((a, b) =>
    measuredOnly(a) - measuredOnly(b) ||
    b.sources.size - a.sources.size ||
    (a.severity === "critical" ? 0 : 1) - (b.severity === "critical" ? 0 : 1) ||
    PRIORITY[a.rep.source] - PRIORITY[b.rep.source] || a.rep.t - b.rep.t);
  const ceiling = Math.max(5, Math.ceil(o.duration / SHAPE.secondsPerNote));
  const keep = ranked.slice(0, ceiling);
  // severity carries no ranking signal; strategists mark about one note in ten "must", so cap critical
  const allowed = Math.max(1, Math.ceil(keep.length * SHAPE.criticalShare));
  let crit = 0;
  for (const k of keep) if (k.severity === "critical" && ++crit > allowed) k.severity = "minor";

  const notes = fold(keep.map(toNote).sort((a, b) => a.t - b.t));
  const more = [...ranked.slice(ceiling), ...detectorOnly].map((k, i) => toNote(k, i + 1000)).sort((a, b) => a.t - b.t);
  notes.forEach((n, i) => (n.id = `n${i + 1}`));
  more.forEach((n, i) => (n.id = `m${i + 1}`));
  return { notes, more };
}

// The same problem at several moments is one note: the first one stays and lists the later times. Two notes are the
// same problem when they share a category and either most of their content words (quoted lines, names and numbers
// set aside) or the same delivery complaint about the same speaker. On the 12 example cuts this folds about 6 notes
// per cut; text overlap looser than this merged different problems, so it stays strict.
const STOP = new Set("that this with from have they them then than when what where which while will would there their because about into over under after before again still very just only also more most much many some such does doing being been were was hers him the and but for not are you your our out off too can could should looks look like feels feel seems seem makes make who whom how why shot scene next here back same instead".split(" "));
const unquote = (s: string) => s.replace(/(^|[\s(])['‘"“][^'’"”]{2,90}['’"”](?=[\s,.;:!?)]|$)/g, "$1 ");
function signature(text: string) {
  const t = unquote(text).replace(/\b\d+:\d\d(?:\.\d)?\b|\b\d+(?:\.\d+)?\b/g, " ");
  const names = new Set([...t.matchAll(/(?<=[a-z,;] )[A-Z][a-z]+/g)].map((m) => m[0].toLowerCase()));
  const lead = t.match(/^\s*([A-Z][a-z]+)(?='s\b)/)?.[1];
  if (lead) names.add(lead.toLowerCase());
  return new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w) && !names.has(w)).map((w) => w.replace(/(?:ing|ed|es|ly|s)$/, "")));
}
const DELIVERY = [
  /\b(?:flat|robotic|synthetic|monotone|lifeless|emotionless|wooden|deadpan)\b/i,
  /\b(?:lips?|mouth)\b[^.]{0,40}\b(?:barely|hardly|never|don't|doesn't|do not|does not|out of sync|lags?)\b|\blip-?sync/i,
  /\b(?:blank|expressionless|dead eyes|frozen face|stiff)\b/i,
];
const delivery = (text: string) => DELIVERY.findIndex((re) => re.test(unquote(text)));
// who a delivery note is about: the owner of the first possessive ("The dark-haired man's", "Naomi's"), or a leading pronoun
function speaker(text: string) {
  const t = unquote(text);
  const owner = t.match(/\b([A-Za-z-]+)'s\b/)?.[1];
  if (owner) return owner.toLowerCase();
  const lead = t.trim().match(/^(his|her|he|she|their|they)\b/i)?.[1].toLowerCase();
  return lead ? ({ his: "he", her: "she", their: "they" } as Record<string, string>)[lead] ?? lead : "";
}
export function sameProblem(a: Pick<Note, "category" | "text">, b: Pick<Note, "category" | "text">) {
  if (a.category !== b.category) return false;
  if (["Performance", "Audio"].includes(a.category)) {
    const fa = delivery(a.text), who = speaker(a.text);
    if (fa >= 0 && fa === delivery(b.text) && who && who === speaker(b.text)) return true;
  }
  const A = signature(a.text), B = signature(b.text);
  if (A.size < 3 || B.size < 3) return false;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared) >= 0.4;
}
export function fold<T extends Pick<Note, "category" | "text" | "t" | "timecode"> & { also?: Note["also"] }>(notes: T[]): T[] {
  const out: T[] = [];
  for (const n of notes) {
    const first = out.find((k) => sameProblem(k, n));
    if (first) (first.also ??= []).push({ t: n.t, timecode: n.timecode });
    else out.push(n);
  }
  return out;
}

// The brief asks for one sentence. Keep the first sentence; cut at 40 words as a last resort.
// Stock endings that read as generated text; the prompt asks the model not to write them, and these are cut if it does.
const STOCK = /,\s*(?:which\s+)?(?:killing|kills|jarring|jars|breaking|breaks|undercutting|undercuts|pulling|pulls|ruining|ruins|robbing|robs|deflating|deflates)\b[^,.]*(?=[.!?]?$)/i;
export function plain(s: string) {
  const out = s.replace(STOCK, "").trim();
  return /[.!?]$/.test(out) ? out : out + ".";
}

export function oneSentence(s: string) {
  const clean = s.replace(/\s+/g, " ").replace(/^[-•\s]+/, "").trim();
  // a full stop inside a quoted line ("Go on. Take it.") does not end the note
  const hide = (q: string) => q.replace(/[.!?]/g, "\u0000");
  const masked = clean.replace(/["“][^"”]{0,160}["”]/g, hide).replace(/(?<=^|[\s(])['‘](?:[^'’]|['’](?=\w)){2,160}?['’](?=[\s,.;:!?)]|$)/g, hide);
  const end = masked.match(/^.+?[.!?](?=\s|$)/)?.[0].length ?? clean.length;
  const first = clean.slice(0, end);
  const words = first.split(" ");
  const out = words.length > 40 ? words.slice(0, 40).join(" ").replace(/[,;:]$/, "") + "." : first;
  return out.charAt(0).toUpperCase() + out.slice(1);
}

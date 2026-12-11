// Deterministic detectors: measurements, not opinions. They cost nothing, cannot be talked out of a finding
// by text in the video, and their timecodes are exact. Thresholds are tuned on the synthetic benchmark.
import type { Kind, Severity, Signals } from "./schema.ts";

export type Finding = { t: number; kind: Kind; severity: Severity; text: string; fix: string; why: string; frames: number[] };

export const TH = {
  jumpLU: 8, // loudness change across a cut, both sides above the floor
  jumpCriticalLU: 12,
  stepLU: 15, // loudness step inside a shot (no cut to explain it); 0.2/min on the 12 noted cuts at 15 LU, 1.4/min at 12
  stepFloor: -35, // the quieter side must be clearly audible: speech onsets after silence are not steps
  floor: -45, // below this is treated as silence
  speech: -32, // momentary loudness of a spoken line
  drop: -55, // what "cut off" falls to
  deadAir: 1.6, // seconds of silence inside the episode
  freeze: 0.5,
  freezeCritical: 1.0,
  black: 0.2,
  longShot: 7, // seconds, and above 1.4x the cut's 90th percentile
  flash: 0.35,
};

const at = (s: Signals, t: number, w = 0.75) => {
  const xs = s.loudness.filter((l) => l.t >= t - w && l.t < t + w).map((l) => l.lufs);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
};
const fmt = (x: number) => x.toFixed(1);

export function detect(s: Signals, hasAudio: boolean): Finding[] {
  const out: Finding[] = [];
  const end = s.duration;
  const inside = (t: number) => t > 0.5 && t < end - 0.5;

  if (hasAudio && s.loudness.length) {
    // volume jump across a cut: mean loudness 1 s before vs 1 s after
    for (const c of s.shots) {
      const a = at(s, c - 0.75), b = at(s, c + 0.75);
      if (a == null || b == null || a < TH.floor || b < TH.floor) continue;
      const d = b - a;
      if (Math.abs(d) >= TH.jumpLU) {
        out.push({ t: c, kind: "voice-audio", severity: Math.abs(d) >= TH.jumpCriticalLU ? "critical" : "minor",
          text: `Volume ${d > 0 ? "jumps up" : "drops"} by ${Math.round(Math.abs(d))} LU at this cut.`, fix: "match levels across the cut",
          why: `measured ${d > 0 ? "+" : ""}${Math.round(d)} LU at the cut`, frames: [c - 0.3, c + 0.3] });
      }
    }
    // loudness step inside a shot: 1.5 s before vs 1.5 s after, away from cuts; the largest step per 3 s wins
    const steps: { d: number; f: Finding }[] = [];
    for (const { t: c } of s.loudness) {
      if (!inside(c) || s.shots.some((x) => Math.abs(x - c) < 1)) continue;
      const a = at(s, c - 0.75), b = at(s, c + 0.75);
      if (a == null || b == null || Math.min(a, b) < TH.stepFloor || Math.abs(b - a) < TH.stepLU) continue;
      const d = b - a;
      const f: Finding = { t: c, kind: "voice-audio", severity: Math.abs(d) >= 15 ? "critical" : "minor",
        text: `Volume ${d > 0 ? "jumps up" : "drops"} by ${Math.round(Math.abs(d))} LU in the middle of a shot.`, fix: "even out the level",
        why: `measured ${d > 0 ? "+" : ""}${Math.round(d)} LU with no cut`, frames: [c - 0.5, c + 0.5] };
      const near = steps.findIndex((x) => Math.abs(x.f.t - c) < 3);
      if (near < 0) steps.push({ d, f });
      else if (Math.abs(d) > Math.abs(steps[near].d)) steps[near] = { d, f };
    }
    out.push(...steps.map((x) => x.f));
    // sound cut off: speech level right before, near silence right after, within 0.5 s
    for (let i = 1; i < s.loudness.length; i++) {
      const prev = s.loudness[i - 1], cur = s.loudness[i];
      if (prev.lufs >= TH.speech && cur.lufs <= TH.drop && inside(cur.t) && !out.some((f) => Math.abs(f.t - cur.t) < 1.5)) {
        out.push({ t: cur.t, kind: "voice-audio", severity: "critical", text: "Sound cuts off abruptly mid-line.", fix: "extend the audio or add a fade",
          why: `level falls ${Math.round(prev.lufs - cur.lufs)} dB in 0.5 s`, frames: [cur.t] });
      }
    }
    // long dead air inside the episode
    for (const z of s.silences) {
      const len = z.end - z.start;
      if (len >= TH.deadAir && z.start > 1 && z.end < end - 1) {
        out.push({ t: z.start, kind: "voice-audio", severity: len > 3 ? "critical" : "minor", text: `${fmt(len)} s of silence with no dialogue or sound.`, fix: "fill with sound or trim the gap",
          why: `measured ${fmt(len)} s of silence`, frames: [z.start + len / 2] });
      }
    }
  }

  for (const f of s.freezes) {
    const len = f.end - f.start;
    if (len >= TH.freeze && inside(f.start) && f.end < end - 0.3) {
      out.push({ t: f.start, kind: "ai-artifact", severity: len >= TH.freezeCritical ? "critical" : "minor", text: `The picture freezes for ${fmt(len)} s.`, fix: "replace the frozen frames",
        why: `measured ${fmt(len)} s freeze`, frames: [f.start + 0.1, f.end - 0.1] });
    }
  }
  for (const b of s.blacks) {
    const len = b.end - b.start;
    // short black at the very start or end is a normal fade; a long one is not
    const edge = !(inside(b.start) && b.end < end - 0.3);
    if (len >= TH.black && (!edge || len >= 1)) {
      out.push({ t: b.start, kind: "ai-artifact", severity: "critical", text: edge ? `${fmt(len)} s of black frames at the ${b.start < 0.5 ? "start" : "end"} of the episode.` : `${fmt(len)} s of black frames inside the episode.`, fix: "remove the black frames",
        why: `measured ${fmt(len)} s black`, frames: [b.start + len / 2] });
    }
  }

  // shot lengths
  const edges = [0, ...s.shots, end];
  const lens = edges.slice(1).map((e, i) => e - edges[i]);
  const p90 = [...lens].sort((a, b) => a - b)[Math.floor(lens.length * 0.9)] ?? 0;
  lens.forEach((len, i) => {
    const start = edges[i];
    if (len >= TH.longShot && len >= 1.4 * p90 && lens.length > 3) {
      out.push({ t: start, kind: "pacing", severity: "minor", text: `This shot holds for ${fmt(len)} s, much longer than the rest of the cut.`, fix: "trim to the information it delivers",
        why: `shot ${fmt(len)} s vs p90 ${fmt(p90)} s`, frames: [start + 0.5, start + len - 0.5] });
    }
    if (len < TH.flash && i > 0 && i < lens.length - 1) {
      out.push({ t: start, kind: "dead-frame", severity: "minor", text: `A ${Math.round(len * 30)}-frame flash shot between two cuts.`, fix: "remove it or extend it to land",
        why: `shot ${fmt(len)} s long`, frames: [start + len / 2] });
    }
  });
  return out.sort((a, b) => a.t - b.t);
}

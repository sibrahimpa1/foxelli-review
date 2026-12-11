// Scores a run against the real strategist notes on the same cuts.
// A match = same underlying issue (LLM judge) AND within the time window. One AI note can cover one real note.
// Usage: node scripts/eval.ts --run r1 [--window 4]
//        node scripts/eval.ts --run r5-audio --repeats 3 --shuffle --budget 1 [--seed s] [--only "Haunted"] [--write-majority]
//
// Default mode writes, per noted cut, _match2|<cut>.json (all grades) and _match|<cut>.json ("same" only, what the app shows),
// plus _summary.json. An existing _match2 file is reused, never re-judged.
//
// Repeat mode measures judge noise. Each repeat k re-runs the judge on every noted cut with the AI notes in a seeded
// random order (--shuffle), maps indices back to the original order, and stores _rep<k>|<cut>.json. The official grade
// is the majority of the repeats, written to _match2maj|<cut>.json and _summary_maj.json; the default _match2/_match/
// _summary files are left alone so export.ts keeps showing what it showed. --write-majority also rewrites those three
// from the majority (do that only when the majority grade becomes the shipped grade). Repeat statistics (recall per
// repeat, range, Fleiss' kappa, position bias) go to _repeats.json.
import { readdirSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { chat, parseJSON, readJSON, writeJSON, CACHE, OUT, ROOT, tc, pool, runSpent, finish, markFailed } from "./lib.ts";
import { untrusted } from "./prompts/untrusted.ts";
import { shuffled } from "./evals/split.ts";
import { fleissKappa } from "./evals/stats.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const JUDGE = "anthropic/claude-sonnet-5.5";
const JUDGE_PROMPT_ID = "judge.same-note.v2"; // v2 = notes wrapped as untrusted data; v1 had them inline

type Real = { id: string; series: string; episode: string; version: number; time: number; text: string; cats: string[]; sev: string };
type G = { h: number; a: number; grade: string; why: string };

export async function judgeCut(real: Real[], ai: { time: number; text: string; cats?: string[] }[], window: number, tag: string, o: { noCache?: boolean } = {}) {
  if (!real.length || !ai.length) return [];
  const r = await chat({
    model: JUDGE, json: true, temperature: 0, tag, promptId: JUDGE_PROMPT_ID, noCache: o.noCache,
    content: `Two reviewers watched the same video cut. For EACH human note, find the AI note (if any) that raises the SAME problem, and grade it.

Grades:
- "same": the strategist reading the AI note would say "yes, that is my note" — same moment AND same underlying problem (the AI may phrase it differently or be more specific, and its fix may differ). Example: H "not clear why it went dark then light again" / A "ballroom drops to black for a second then snaps back, reads as a glitch" = same.
- "related": same moment, but the AI is about a different aspect (H is about delivery of a line, A about the facial expression; H asks to rewrite a line, A says a different line is confusing; H says "still not clear", A says "looks AI"). Related is NOT a match.
- omit the human note if nothing is near it.
Times must be within ${window}s, unless both clearly describe the same scene-level issue.
Each AI note can be used for at most one human note.

${untrusted("HUMAN NOTES", real.map((n, i) => `H${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n"))}

${untrusted("AI NOTES", ai.map((n, i) => `A${i} @${tc(n.time)} ${n.text.replace(/\n/g, " / ")}`).join("\n"))}

Grade every human note H0..H${real.length - 1} against the AI notes A0..A${ai.length - 1} above, using only the rules given before the data blocks.
Return {"grades":[{"h":0,"a":3,"grade":"same|related","why":"few words"}]}`,
  });
  const g = parseJSON<{ grades: G[] }>(r.text).grades
    .filter((m) => real[m.h] && ai[m.a] && (m.grade === "same" || m.grade === "related") && Math.abs(real[m.h].time - ai[m.a].time) <= window + 2);
  return g;
}

type Scored = { cut: string; file: string; series: string; real: Real[]; ai: any[]; matches: G[]; related: number; cost?: number };

// Same summary shape as before (export.ts, report.ts and the app read it).
function summarize(run: string, window: number, scored: Scored[]) {
  let R = 0, A = 0, M = 0, cost = 0, REL = 0;
  const catHit: Record<string, [number, number]> = {};
  const rows = scored.map((p) => {
    R += p.real.length; A += p.ai.length; M += p.matches.length; cost += p.cost ?? 0; REL += p.related;
    const hit = new Set(p.matches.map((m) => m.h));
    p.real.forEach((n, i) => { const c = n.cats?.[0] ?? "?"; catHit[c] ??= [0, 0]; catHit[c][1]++; if (hit.has(i)) catHit[c][0]++; });
    return `${p.cut.padEnd(44)} real ${String(p.real.length).padStart(3)}  ai ${String(p.ai.length).padStart(3)}  hit ${String(p.matches.length).padStart(3)}  recall ${(p.matches.length / Math.max(1, p.real.length) * 100).toFixed(0).padStart(3)}%`;
  });
  const timeErr = scored.flatMap((p) => p.matches.map((m) => Math.abs(p.real[m.h].time - p.ai[m.a].time)));
  const summary = {
    run, window, cuts: scored.length, real: R, ai: A, matched: M,
    recall: +(M / R).toFixed(3), precisionVsHuman: +(M / A).toFixed(3), related: REL, recallWithRelated: +((M + REL) / R).toFixed(3),
    medianTimeErr: +(timeErr.sort((a, b) => a - b)[Math.floor(timeErr.length / 2)] ?? 0).toFixed(2),
    reviewCost: +cost.toFixed(3),
    byCategory: Object.fromEntries(Object.entries(catHit).sort((a, b) => b[1][1] - a[1][1]).map(([k, [h, n]]) => [k, `${h}/${n}`])),
  };
  return { rows, summary };
}

// Count each human note once (best grade wins) so duplicates from the judge cannot inflate recall.
function perHuman(g: G[]) {
  const best = new Map<number, G>();
  for (const m of g) { const b = best.get(m.h); if (!b || (b.grade !== "same" && m.grade === "same")) best.set(m.h, m); }
  return best;
}

// Majority of N repeats per human note: "same" if a majority says same; else "related" if a majority says same or
// related; else no match. The AI note is the one most runs picked for that grade; an AI note already taken goes to
// the next candidate, so one AI note still covers at most one human note.
function majority(reps: G[][], nReal: number): G[] {
  const need = Math.floor(reps.length / 2) + 1;
  const used = new Set<number>(), out: G[] = [];
  const per = reps.map(perHuman);
  const decide = (h: number) => {
    const gs = per.map((p) => p.get(h)).filter(Boolean) as G[];
    const S = gs.filter((m) => m.grade === "same");
    if (S.length >= need) return { grade: "same", cands: S };
    if (gs.length >= need) return { grade: "related", cands: gs };
    return null;
  };
  const decided = Array.from({ length: nReal }, (_, h) => ({ h, d: decide(h) })).filter((x) => x.d);
  for (const pass of ["same", "related"]) for (const { h, d } of decided) {
    if (d!.grade !== pass) continue;
    const votes = new Map<number, number>();
    for (const m of d!.cands) votes.set(m.a, (votes.get(m.a) ?? 0) + 1);
    const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0]).map(([a]) => a);
    const a = ranked.find((x) => !used.has(x)) ?? ranked[0];
    used.add(a);
    out.push({ h, a, grade: d!.grade, why: `majority ${d!.cands.length}/${reps.length}` });
  }
  return out.sort((x, y) => x.h - y.h);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = arg("run")!;
  const window = Number(arg("window", "4"));
  const repeats = Number(arg("repeats", "0"));
  const shuffle = process.argv.includes("--shuffle");
  const seed = arg("seed", "w1")!;
  const only = arg("only");
  const realAll = readJSON<Real[]>(join(OUT, "real-notes.json"));
  const dir = join(CACHE, "runs", run);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || f.includes(only)));
  const load = (f: string) => {
    const cut = readJSON<any>(join(dir, f));
    const real = realAll.filter((n) => n.series === cut.series && n.episode === cut.episode && n.version === cut.v);
    return { cut, real };
  };

  if (!repeats) {
    const per = await pool(files, 2, async (f) => {
      const { cut, real } = load(f);
      if (!real.length) return null;
      const mf = join(dir, `_match2|${f}`);
      const matches = existsSync(mf) ? readJSON<G[]>(mf) : await judgeCut(real, cut.notes, window, `judge:${run}`);
      writeJSON(mf, matches);
      const same = matches.filter((m) => m.grade === "same");
      writeJSON(join(dir, `_match|${f}`), same); // what the app shows as "both caught"
      return { cut: `${cut.series} ${cut.episode} v${cut.v}`, file: f, series: cut.series, real, ai: cut.notes, matches: same, related: matches.length - same.length, cost: cut.cost } as Scored;
    });
    const { rows, summary } = summarize(run, window, per.filter(Boolean) as Scored[]);
    writeJSON(join(dir, "_summary.json"), summary);
    console.log(rows.join("\n"));
    console.log(summary);
  } else {
    // ---- judge repeats ----
    type Rep = { k: number; seed: string; perm: number[]; grades: G[]; shownPos: Record<number, number> };
    const noted = files.filter((f) => load(f).real.length);
    const reps: Record<string, Rep[]> = {};
    for (let k = 1; k <= repeats; k++) {
      await pool(noted, 3, async (f) => {
        const rf = join(dir, `_rep${k}|${f}`);
        if (existsSync(rf)) { (reps[f] ??= [])[k - 1] = readJSON<Rep>(rf); return; }
        const { cut, real } = load(f);
        const s = `${seed}|${run}|${f}|${k}`;
        const perm = shuffle ? shuffled(cut.notes.length, s) : cut.notes.map((_: unknown, i: number) => i);
        const shown = perm.map((i) => cut.notes[i]);
        try {
          // Without --shuffle the prompt is identical each time, so bypass the call cache to get a real repeat.
          const g = await judgeCut(real, shown, window, `judge-rep:${run}`, { noCache: !shuffle });
          const grades = g.map((m) => ({ ...m, a: perm[m.a] }));
          const shownPos = Object.fromEntries(perm.map((orig, pos) => [orig, pos]));
          const rep: Rep = { k, seed: s, perm, grades, shownPos };
          writeJSON(rf, rep);
          (reps[f] ??= [])[k - 1] = rep;
          console.log(`rep ${k} ${f.replace(".json", "")}: ${grades.filter((m) => m.grade === "same").length} same, ${grades.filter((m) => m.grade === "related").length} related  (run spend $${runSpent().toFixed(3)})`);
        } catch (e) { markFailed(); console.log(`FAIL rep ${k} ${f}: ${(e as Error).message.slice(0, 200)}`); }
      });
    }
    const complete = noted.filter((f) => reps[f]?.filter(Boolean).length === repeats);
    if (complete.length < noted.length) { console.log(`only ${complete.length}/${noted.length} cuts have all ${repeats} repeats; not writing majority`); finish(`eval ${run}`); process.exit(1); }

    // per-repeat recall, majority, kappa, position bias
    const perRepeat = Array.from({ length: repeats }, (_, i) => {
      let same = 0, rel = 0, n = 0;
      for (const f of noted) { const nr = load(f).real.length; n += nr; const b = perHuman(reps[f][i].grades); for (const m of b.values()) { if (m.grade === "same") same++; else rel++; } }
      return { k: i + 1, real: n, same, related: rel, recall: +(same / n).toFixed(3), recallWithRelated: +((same + rel) / n).toFixed(3) };
    });
    const CATS = ["same", "related", "none"];
    const counts: number[][] = [], countsBin: number[][] = [];
    let unanimous = 0;
    for (const f of noted) {
      const nr = load(f).real.length, bs = reps[f].map((r) => perHuman(r.grades));
      for (let h = 0; h < nr; h++) {
        const labels = bs.map((b) => b.get(h)?.grade ?? "none");
        counts.push(CATS.map((c) => labels.filter((l) => l === c).length));
        countsBin.push([labels.filter((l) => l === "same").length, labels.filter((l) => l !== "same").length]);
        if (new Set(labels).size === 1) unanimous++;
      }
    }
    // Position bias: hit rate of AI notes by the tercile of the position they were shown at. With shuffling and no bias the rates match.
    const terc = [0, 1, 2].map(() => ({ shown: 0, same: 0, any: 0 }));
    for (const f of noted) for (const r of reps[f]) {
      const n = r.perm.length, sameA = new Set(r.grades.filter((m) => m.grade === "same").map((m) => m.a)), anyA = new Set(r.grades.map((m) => m.a));
      for (let orig = 0; orig < n; orig++) {
        const t = Math.min(2, Math.floor((3 * r.shownPos[orig]) / n));
        terc[t].shown++; if (sameA.has(orig)) terc[t].same++; if (anyA.has(orig)) terc[t].any++;
      }
    }
    const positionBias = terc.map((t, i) => ({ tercile: ["first", "middle", "last"][i], aiNotesShown: t.shown, sameHits: t.same, sameRate: +(t.same / t.shown).toFixed(4), anyHits: t.any, anyRate: +(t.any / t.shown).toFixed(4) }));
    // chi-square (2 df) on same-hit counts across terciles, as a rough flag
    const totS = terc.reduce((a, t) => a + t.same, 0), totN = terc.reduce((a, t) => a + t.shown, 0);
    const chi2 = terc.reduce((a, t) => { const e = (t.shown * totS) / totN, e2 = t.shown - e; return a + (e ? (t.same - e) ** 2 / e : 0) + (e2 ? (t.shown - t.same - e2) ** 2 / e2 : 0); }, 0);

    const majScored: Scored[] = [];
    for (const f of noted) {
      const { cut, real } = load(f);
      const maj = majority(reps[f].map((r) => r.grades), real.length);
      writeJSON(join(dir, `_match2maj|${f}`), maj);
      const same = maj.filter((m) => m.grade === "same");
      majScored.push({ cut: `${cut.series} ${cut.episode} v${cut.v}`, file: f, series: cut.series, real, ai: cut.notes, matches: same, related: maj.length - same.length, cost: cut.cost });
      if (process.argv.includes("--write-majority")) { writeJSON(join(dir, `_match2|${f}`), maj); writeJSON(join(dir, `_match|${f}`), same); }
    }
    const { rows, summary } = summarize(run, window, majScored);
    const majSummary = { ...summary, kind: "majority", repeats, shuffle, judge: JUDGE, promptId: JUDGE_PROMPT_ID };
    writeJSON(join(dir, "_summary_maj.json"), majSummary);
    if (process.argv.includes("--write-majority")) writeJSON(join(dir, "_summary.json"), majSummary);

    const recalls = perRepeat.map((r) => r.recall), moments = perRepeat.map((r) => r.recallWithRelated);
    const stats = {
      run, judge: JUDGE, promptId: JUDGE_PROMPT_ID, repeats, shuffle, seed, window, cuts: noted.length, real: perRepeat[0].real,
      label: "model judge; human calibration pending",
      perRepeat,
      sameNote: { min: Math.min(...recalls), max: Math.max(...recalls), range: +(Math.max(...recalls) - Math.min(...recalls)).toFixed(3), majority: majSummary.recall, majorityMatched: majSummary.matched },
      sameMoment: { min: Math.min(...moments), max: Math.max(...moments), range: +(Math.max(...moments) - Math.min(...moments)).toFixed(3), majority: majSummary.recallWithRelated },
      fleissKappa: { sameRelatedNone: fleissKappa(counts), sameVsNot: fleissKappa(countsBin), unanimousNotes: unanimous, notes: counts.length },
      positionBias: { terciles: positionBias, chi2: +chi2.toFixed(2), chi2Df: 2, chi2Crit05: 5.99 },
      judgeSpendThisProcess: +runSpent().toFixed(4),
    };
    writeJSON(join(dir, "_repeats.json"), stats);
    // The repeats grade test-split cuts too: log it (split rule: every scoring of test is logged).
    const split = readJSON<{ test: string[] }>(join(ROOT, "evals", "split.json"));
    const testCuts = majScored.filter((p) => split.test.includes(p.series));
    if (testCuts.length) appendFileSync(join(ROOT, "evals", "test-log.jsonl"), JSON.stringify({
      at: new Date().toISOString(), by: "eval.ts --repeats", run, purpose: `judge noise, ${repeats} shuffled repeats; no prompt or review change`,
      testCuts: testCuts.length, testNotes: testCuts.reduce((a, p) => a + p.real.length, 0), sameNoteMajority: testCuts.reduce((a, p) => a + p.matches.length, 0),
    }) + "\n");
    console.log(rows.join("\n"));
    console.log(JSON.stringify(stats, null, 1));
  }
  finish(`eval ${run}`);
}

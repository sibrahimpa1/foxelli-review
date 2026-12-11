// Builds src/data/catalog.json: everything the app shows, precomputed (no model calls in production).
// Usage: node scripts/export.ts --run <review run> [--matches maj] [--track <tracking run>] [--memory <memory run>]
//   --matches maj   use the 3-judge majority grades (_match2maj) instead of the single judge (_match)
// Also folds in, when present: shot cards, AI-only grades, notes-as-tests ledgers, cast audit, canon check,
// eval/gate/injection results. Only numbers and note text the app already shows leave .cache.
import { existsSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { listEpisodes, loadSeries, readJSON, writeJSON, shots, DATA, MEDIA, CACHE, OUT } from "../../scripts/lib.ts";
import { validateNotes } from "../../scripts/schema.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
export const slug = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const run = arg("run")!;
const track = arg("track");
const memory = arg("memory");
const useMaj = arg("matches") === "maj";
const real = readJSON<any[]>(join(OUT, "real-notes.json"));
const opt = <T>(p: string): T | null => (existsSync(p) ? readJSON<T>(p) : null);

// ---------- per-series extras ----------
const castcheck = opt<any>(join(CACHE, "castcheck", "RESULT.json"));
const seriesNames = [...new Set(listEpisodes().map((e) => e.series))];
const series = seriesNames.map((name) => {
  const s = loadSeries(name);
  const castDir = join(MEDIA, name, "cast");
  mkdirSync(castDir, { recursive: true });
  const seen = new Set<string>();
  const cast = s.reference_images.filter((r) => !seen.has(r.character) && seen.add(r.character) && existsSync(join(DATA, name, r.image))).map((r) => {
    const out = join(castDir, `${slug(r.character)}.jpg`);
    if (!existsSync(out)) execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(DATA, name, r.image), "-vf", "scale=240:-2", "-q:v", "5", out]);
    return { character: r.character, src: `/media/${encodeURIComponent(name)}/cast/${slug(r.character)}.jpg` };
  });
  const mem = memory && existsSync(join(CACHE, "memory", memory, `${name}.json`)) ? readJSON<any>(join(CACHE, "memory", memory, `${name}.json`)) : null;
  // cast sheet audit: only issues that survived the visual check
  const cr = opt<any>(join(CACHE, "cast", `${name}.report.json`));
  const castAudit = cr ? cr.characters.map((c: any) => ({
    name: c.name, inBible: c.inBible, sheets: c.sheets.length, aliases: (c.strategistSpellings ?? []).map((x: any) => (typeof x === "string" ? x : x.spelling ?? x.name)).filter((x: string) => x && x.toLowerCase() !== c.name.toLowerCase()),
    attributes: c.attributes ?? {},
    issues: (c.issues ?? []).filter((i: any) => i.verified?.ok !== false).map((i: any) => ({ kind: i.kind, detail: i.detail, source: i.source })),
  })) : null;
  const canon = opt<any>(join(CACHE, "canon", `${name}.json`));
  return {
    name, slug: slug(name), logline: s.bible.logline, genre: s.bible.genre, tone: s.bible.tone,
    characters: s.characters.map((c) => ({ name: c.name, about: c.description.split(/(?<=\.)\s/)[0] })),
    cast, memory: mem, castAudit,
    canon: canon ? {
      rules: canon.rules.map((r: any) => ({ id: r.id, rule: r.rule, kind: r.kind, quote: r.source?.quote })),
      conflicts: canon.conflicts.filter((c: any) => c.verified?.ok !== false).map((c: any) => ({ who: c.who, ruleId: c.ruleId, quote: c.quote, note: c.note, at: c.noteRef?.timecode, time: c.noteRef?.time, episode: c.noteRef?.episode, v: c.noteRef?.v, text: c.noteRef?.text })),
    } : null,
  };
});

// ---------- per-cut extras ----------
const grades = opt<any[]>(join(CACHE, "grade", "verdicts.json")) ?? [];
const gradeBy = new Map(grades.map((g) => [`${g.id.split("|").slice(0, 3).join("|")}#${g.i}`, g]));
const tests = opt<any>(join(CACHE, "tests", "RESULT.json"));
const canonFormat = new Map<string, any>();
for (const n of seriesNames) for (const f of opt<any>(join(CACHE, "canon", `${n}.json`))?.format ?? []) canonFormat.set(f.cut, f);
const SEV_W: Record<string, number> = { must: 3, should: 2, nit: 1 };
const GRADE_W: Record<string, number> = { "real-missed": 1, "caught-elsewhere": 1, "true-minor": 0, "wrong-fact": -3, "off-brief": -2, duplicate: -2, "not-in-cut": -3, mislocated: -1 };
const CHECK_W: Record<string, number> = { confirmed: 1.5, unconfirmed: 0, unchecked: 0, rejected: -3 };

const episodes = listEpisodes().map((ep) => ({
  slug: slug(ep.episode), series: ep.series, seriesSlug: slug(ep.series), episode: ep.episode,
  versions: ep.versions.map((v) => {
    const base = join(MEDIA, ep.series, ep.episode);
    const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(base, `v${v.version}.mp4`)]).toString());
    const cuts = shots(ep.series, ep.episode, v.version);
    const thumbs = readdirSync(join(base, `v${v.version}-shots`)).sort().map((f) => `/media/${encodeURIComponent(ep.series)}/${encodeURIComponent(ep.episode)}/v${v.version}-shots/${f}`);
    const key = `${ep.series}|${ep.episode}|v${v.version}`;
    const ai = opt<any>(join(CACHE, "runs", run, `${key}.json`));
    const mm = useMaj ? opt<any[]>(join(CACHE, "runs", run, `_match2maj|${key}.json`)) : null;
    const matches = mm ? mm.filter((m) => m.grade === "same").map((m) => ({ h: m.h, a: m.a })) : opt<{ h: number; a: number }[]>(join(CACHE, "runs", run, `_match|${key}.json`)) ?? [];
    const related = mm ? mm.filter((m) => m.grade === "related").map((m) => ({ h: m.h, a: m.a })) : [];
    const used = new Set(matches.map((m) => m.a));
    const tF = track ? join(CACHE, "track", track, `${key}.json`) : "";
    // notes: aliases fixed (staging, tone...), plus checks, grades and a rank for Top 10 / Top 20
    const notes = ai ? validateNotes(ai.notes, { duration }).notes : [];
    const aiNotes = ai ? ai.notes.map((n: any, i: number) => {
      const valid = notes.find((x) => x.text === n.text.trim().slice(0, 400)) ?? n;
      const g = used.has(i) ? null : gradeBy.get(`${key}#${i}`);
      const status = n.check?.status ?? "unchecked";
      const rank = (SEV_W[valid.sev] ?? 1) + Math.min(n.passes ?? n.sources?.length ?? 1, 3) * 0.5 + (CHECK_W[status] ?? 0) + (g ? GRADE_W[g.verdict] ?? 0 : used.has(i) ? 1 : 0);
      return {
        time: n.time, end: n.end, cats: valid.cats, sev: valid.sev, text: n.text, fix: n.fix, src: n.src,
        id: n.id, shot: n.shot, speaker: n.speaker, ask: n.ask, fixV2: n.fixV2,
        evidence: (n.evidence ?? []).filter((e: any) => e.valid !== false).slice(0, 2).map((e: any) => ({ kind: e.kind, ref: e.ref, at: e.at })),
        check: n.check ? { status, why: n.check.why } : { status },
        grade: g ? { verdict: g.verdict, seen: g.seen, flags: g.flags } : undefined,
        passes: n.passes ?? n.sources?.length, rank: +rank.toFixed(2),
      };
    }) : [];
    const sc = opt<any>(join(CACHE, "shotcards", `${key}.json`));
    const pair = tests?.pairs.find((p: any) => p.series === ep.series && p.episode === ep.episode && p.to === v.version);
    const noteText = (ref: string) => {
      const [s, e, vv, i] = ref.split("|");
      const n = real.filter((x) => x.series === s && x.episode === e && x.version === Number(vv.slice(1)))[Number(i)];
      return n ? { text: n.text, time: n.time, from: Number(vv.slice(1)) } : null;
    };
    return {
      v: v.version,
      src: `/media/${encodeURIComponent(ep.series)}/${encodeURIComponent(ep.episode)}/v${v.version}.mp4`,
      duration, cuts, thumbs,
      real: real.filter((n) => n.series === ep.series && n.episode === ep.episode && n.version === v.version)
        .map((n) => ({ time: n.time, text: n.text, cats: n.cats, sev: n.sev, replies: n.replies })),
      ai: ai ? { summary: ai.summary, notes: aiNotes, model: ai.model, cost: ai.cost, secs: ai.secs } : null,
      matches, related,
      carry: tF && existsSync(tF) ? readJSON<any>(tF) : null,
      shots: sc ? sc.shots.map((s: any) => ({ shot: s.shot, start: s.start, scale: s.scale, facing: s.facing, who: s.who, speaker: s.speaker })) : null,
      format: canonFormat.get(key) ? { status: canonFormat.get(key).status, text: canonFormat.get(key).text } : null,
      fixed: pair ? {
        from: pair.from, headline: pair.headline, range: pair.range, counts: pair.counts, N: pair.N, coverage: pair.coverage, confidence: pair.confidence, measuredShare: pair.measuredShare,
        ledger: pair.ledger.map((r: any) => ({ ...noteText(r.noteRef), state: r.state, test: r.testType, kind: r.evidenceKind, evidence: [...new Set(String(r.evidence).split(" | ").map((x: string) => x.replace(/^taste: /, "")))].join(" · "), at: r.at })).filter((r: any) => r.text),
      } : null,
    };
  }),
}));

// ---------- evaluation extras (numbers only) ----------
const evalF = join(CACHE, "eval-report.json");
const v2 = {
  evals: opt(join(CACHE, "evals", "RESULT.json")),
  gate: opt(join(CACHE, "evals", "gate.json")),
  injection: opt(join(CACHE, "evals", "injection.json")),
  grade: opt(join(CACHE, "grade", "RESULT.json")),
  notesv2: opt(join(CACHE, "notesv2", "RESULT.json")),
  tests: tests ? { compile: tests.compile, totals: tests.totals, validation: tests.validation, stateAccuracy: tests.stateAccuracy?.status } : null,
  cast: opt(join(CACHE, "cast", "RESULT.json")),
  castcheck: castcheck ? { cuts: castcheck.cuts, checks: castcheck.checks, byMatch: castcheck.byMatch, lookNotes: { hit: castcheck.lookNotes.hit, of: castcheck.lookNotes.of } } : null,
  canon: opt(join(CACHE, "canon", "RESULT.json")),
};
writeJSON(join(OUT, "catalog.json"), {
  builtAt: new Date().toISOString(), run, matchesFrom: useMaj ? "majority of 3 judge runs" : "single judge run", series, episodes,
  eval: existsSync(evalF) ? readJSON(evalF) : null,
  v2,
});
console.log(`catalog: ${series.length} series, ${episodes.length} episodes, run ${run}${useMaj ? " (majority matches)" : ""}`);

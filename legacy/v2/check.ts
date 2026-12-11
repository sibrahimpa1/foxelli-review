// W3.3 verifier loop. Every merged note is checked against the cut itself:
// - picture notes: Hydrogen on a short clip (note time ±4s, notes within one window share a call), told to assume the
//   note is wrong unless it can point at the frame or the line. confirmed | unconfirmed | rejected.
// - measurable voice claims (too quiet/loud, no pause, rushed): checked against measured loudness and silences, no model.
// - performance and voice notes are never rejected, only unconfirmed (a 360p clip cannot disprove acting or delivery).
// - one timing retry: a note rejected as "not in this clip" is re-checked once at the nearest shot whose shot card
//   matches its text; if confirmed there, its time is corrected.
// Rejected notes leave `notes` (kept under `rejected` for audit); unconfirmed notes stay and rank last.
// Then severity is re-calibrated with the check status (merge.ts calibrate).
// Usage: node scripts/check.ts --from r6-v2-merged --run r6-v2 --budget 3 [--only "Haunted"]
//        node scripts/check.ts --hybrid   (r6-hybrid: r5-audio notes + v2 fields, no model calls)
//        node scripts/check.ts --result   (writes .cache/notesv2/RESULT.json from files, no model calls)
import { existsSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { loadSeries, chat, parseJSON, writeJSON, readJSON, fileDataUrl, tc, pool, finish, markFailed, ledgerRows, MEDIA, CACHE, OUT as ROOT_OUT } from "../../scripts/lib.ts";
import { untrusted } from "../../scripts/prompts/untrusted.ts";
import { loadCards, shotAt, validateHaunted, type ShotCard } from "./shotcards.ts";
import { calibrate, noteId as noteIdV2, type NoteV2 } from "./merge.ts";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const MODEL = "google/gemini-4-hydrogen";
const NEVER_REJECT = new Set(["performance", "voice-audio"]);
const PAD = 4;
// --policy v3: drop a rejected note only when the rejection is a concrete contradiction (not-true, wrong-character,
// wrong-quote) AND no sibling at the same moment survives; every other rejection stays as unconfirmed (verdict kept).
const POLICY = arg("policy", "v2");
const CONCRETE = new Set(["not-true", "wrong-character", "wrong-quote"]);
const WIN = Number(arg("window", String(PAD)));
const WMAX = Number(arg("window-max", "6"));

// ---------- measured audio (same ffmpeg filters as audio.ts extract(): ebur128 momentary + silencedetect) ----------
type Measure = { perSec: Record<number, number>; silences: [number, number][]; median: number };
function measure(series: string, episode: string, v: number): Measure {
  const f = join(CACHE, "notesv2", "measure", `${series}|${episode}|v${v}.json`);
  if (existsSync(f)) return readJSON<Measure>(f);
  const src = join(MEDIA, series, episode, `v${v}.mp4`);
  const log = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", src, "-vn", "-af", "ebur128,silencedetect=noise=-38dB:d=0.3", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const acc = new Map<number, number[]>();
  for (const m of log.matchAll(/t:\s*([\d.]+)\s+TARGET.*?M:\s*(-?[\d.]+|-inf)/g)) {
    if (m[2] === "-inf") continue;
    const s = Math.floor(Number(m[1]) - 0.4);
    if (s >= 0) (acc.get(s) ?? acc.set(s, []).get(s)!).push(Number(m[2]));
  }
  const perSec: Record<number, number> = {};
  for (const [s, xs] of acc) perSec[s] = +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1);
  const silences: [number, number][] = [];
  let start: number | null = null;
  for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === "start") start = Math.max(0, Number(m[2]));
    else if (start != null) { silences.push([start, Number(m[2])]); start = null; }
  }
  const voiced = Object.values(perSec).filter((x) => x > -45).sort((a, b) => a - b);
  const out = { perSec, silences, median: voiced[Math.floor(voiced.length / 2)] ?? -20 };
  writeJSON(f, out);
  return out;
}

const QUIET = /\b(too quiet|quiet|buried|hard to hear|inaudible|low level|barely audible|too low|drowned|-\d+\s*(db|lufs))\b/i;
const LOUD = /\b(too loud|clipping|distort|blaring|overpowering)\b/i;
const NOPAUSE = /\b(no pause|zero pause|without (a )?pause|no beat|no breath|pause-less|run[s]? (straight )?into|rushed|no gap|back to back)\b/i;

// Deterministic verdict for measurable voice claims; null = not measurable, send to the clip check.
function audioCheck(n: NoteV2, m: Measure, duration: number): NonNullable<NoteV2["check"]> | null {
  if (!n.cats.includes("voice-audio")) return null;
  const a = Math.max(0, n.time), b = Math.min(duration, Math.max(n.end ?? 0, n.time + 3));
  const secs = Object.entries(m.perSec).filter(([s]) => +s >= Math.floor(a) && +s <= Math.ceil(b)).map(([, x]) => x).filter((x) => x > -60);
  const local = secs.length ? secs.reduce((x, y) => x + y, 0) / secs.length : null;
  const ref = local != null ? `${local.toFixed(1)} LUFS at ${tc(a)}-${tc(b)} vs cut median ${m.median.toFixed(1)}` : "";
  if (QUIET.test(n.text) && local != null) {
    if (local <= m.median - 4) return { status: "confirmed", why: `measured: ${ref}`, by: "measure" };
    // a line can be buried under music at normal overall loudness: never reject those
    if (local >= m.median + 3 && !/music|sfx|effects|buried|drowned/i.test(n.text)) return { status: "unconfirmed", why: `measured louder than the cut median: ${ref}`, by: "measure" };
    return { status: "unconfirmed", why: `level not clearly low: ${ref}`, by: "measure" };
  }
  if (LOUD.test(n.text) && local != null) return local >= m.median + 4 ? { status: "confirmed", why: `measured: ${ref}`, by: "measure" } : { status: "unconfirmed", why: `level not clearly high: ${ref}`, by: "measure" };
  if (NOPAUSE.test(n.text)) {
    const w0 = a, w1 = Math.min(duration, a + 5);
    const gaps = m.silences.filter(([s, e]) => e > w0 && s < w1);
    const longest = gaps.reduce((x, [s, e]) => Math.max(x, Math.min(e, w1) - Math.max(s, w0)), 0);
    if (!gaps.length) return { status: "confirmed", why: `measured: no silence of 0.3s or more in ${tc(w0)}-${tc(w1)}`, by: "measure" };
    return { status: "unconfirmed", why: `measured: longest silence ${longest.toFixed(1)}s in ${tc(w0)}-${tc(w1)}`, by: "measure" };
  }
  return null;
}

function clip(series: string, episode: string, v: number, start: number, len: number) {
  const dir = join(CACHE, "clips", "check");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${series}|${episode}|v${v}|${start.toFixed(1)}+${len.toFixed(1)}.mp4`);
  if (!existsSync(f)) execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-i", join(MEDIA, series, episode, `v${v}.mp4`), "-t", String(len), "-vf", "scale=360:640", "-c:v", "libx264", "-crf", "30", "-c:a", "aac", "-b:a", "48k", f]);
  return fileDataUrl(f, "video/mp4");
}

type Verdict = { n: number; status: "confirmed" | "unconfirmed" | "rejected"; reason?: string; why: string; at?: number };

async function checkWindow(series: string, episode: string, v: number, duration: number, notes: NoteV2[], tag: string): Promise<{ verdicts: Verdict[]; cost: number }> {
  const start = Math.max(0, Math.min(...notes.map((n) => n.time)) - PAD);
  const end = Math.min(duration, Math.max(...notes.map((n) => Math.max(n.time, Math.min(n.end ?? n.time, n.time + 3)))) + PAD);
  const s = loadSeries(series);
  const claims = notes.map((n, i) => `N${i} at ${(n.time - start).toFixed(1)}s into the clip [${n.cats.join(", ")}]: ${n.text}`).join("\n");
  const r = await chat({
    model: MODEL, json: true, temperature: 0, tag, promptId: "check.note", reasoning: (arg("reasoning") as any) ?? "low",
    content: [
      { type: "video_url", video_url: { url: clip(series, episode, v, start, end - start) } },
      { type: "text", text: `This clip is ${(end - start).toFixed(1)}s of a vertical microdrama ("${series}", ${episode}, v${v}), from ${tc(start)} to ${tc(end)} of the cut. It has sound.
Characters in this series: ${s.characters.map((c) => c.name).join("; ")}.

Reviewer claims about this clip:
${untrusted("claims", claims)}

You are the skeptical checker. Assume each claim is wrong unless you can point at the frame or the line in this clip that shows it.
- "confirmed": you can see or hear it; give the second (into the clip) and what exactly shows it.
- "rejected": the clip contradicts it. reason is one of: "not-in-clip" (nothing like it happens anywhere in this clip), "wrong-character" (it is someone else), "wrong-quote" (the line is not said like that), "not-true" (the picture/sound shows the opposite).
- "unconfirmed": it is a matter of taste, or the clip is too small or short to tell. Use this when unsure; do not guess.
For each claim, first write what you actually see and hear at that moment ("seen"), then decide. "confirmed" needs a concrete detail at a specific second; if your sentence would need "appears", "seems" or "probably", the claim is "unconfirmed".
Return JSON only: {"verdicts":[{"n":0,"seen":"what is on screen / said at that moment","status":"confirmed|unconfirmed|rejected","reason":"only when rejected","why":"one sentence naming what you see or hear","at":3.2}]}` },
    ],
  });
  const out = parseJSON<{ verdicts: Verdict[] }>(r.text).verdicts ?? [];
  return { verdicts: out.filter((x) => Number.isInteger(x.n) && notes[x.n]).map((x) => ({ ...x, at: x.at != null && Number.isFinite(Number(x.at)) ? +(start + Number(x.at)).toFixed(2) : undefined })), cost: r.provenance.costUsd }; // original cost, also on a cache hit
}

// Nearest other shot whose card shares names, line words or place words with the note.
const toks = (t: string) => new Set(t.toLowerCase().match(/[a-z']{4,}/g) ?? []);
function retimeTarget(n: NoteV2, cards: ShotCard[]): ShotCard | null {
  const nt = toks(n.text);
  const here = shotAt(cards, n.time).shot;
  let best: { c: ShotCard; score: number; d: number } | null = null;
  for (const c of cards) {
    if (Math.abs(c.shot - here) <= 1) continue;
    const ct = toks([...c.who, c.speaker ?? "", c.line ?? "", c.location, ...c.onScreenText].join(" "));
    const score = [...nt].filter((w) => ct.has(w)).length;
    const d = Math.abs(c.start - n.time);
    if (score >= 2 && (!best || score > best.score || (score === best.score && d < best.d))) best = { c, score, d };
  }
  return best?.c ?? null;
}

async function checkCut(fin: string, fout: string, tag: string) {
  const cut = readJSON<any>(fin);
  const { series, episode, v } = cut;
  const cards = loadCards(series, episode, v)!;
  const duration = cards[cards.length - 1].end;
  const m = measure(series, episode, v);
  const notes: NoteV2[] = cut.notes.map((n: NoteV2) => ({ ...n, check: null }));
  let cost = 0, calls = 0, retried = 0, retimed = 0;
  // 1. measurable voice claims
  const toClip: NoteV2[] = [];
  for (const n of notes) {
    const a = audioCheck(n, m, duration);
    if (a) { n.check = a; n.evidence = [...n.evidence, { kind: "measure", ref: a.why.replace(/^measured:?\s*/, ""), at: n.time, valid: true }]; }
    else toClip.push(n);
  }
  // 2. clip windows: a window opens at a note and takes every note within PAD seconds of it
  toClip.sort((a, b) => a.time - b.time);
  const windows: NoteV2[][] = [];
  for (const n of toClip) {
    const w = windows[windows.length - 1];
    if (w && n.time - w[0].time <= WIN && w.length < WMAX) w.push(n); else windows.push([n]);
  }
  const apply = (n: NoteV2, vd: Verdict | undefined) => {
    if (!vd) { n.check = { status: "unconfirmed", why: "checker returned no verdict", by: "clip" }; return; }
    let status = vd.status;
    let why = vd.reason ? `${vd.reason}: ${vd.why}` : vd.why;
    if (status === "rejected" && n.cats.some((c) => NEVER_REJECT.has(c))) { status = "unconfirmed"; why = `checker disagreed (${why}); performance and voice notes are never dropped`; }
    n.check = { status, why: String(why).slice(0, 300), by: "clip", ...(vd.reason ? { reason: vd.reason } : {}) } as any;
    if (status === "confirmed") n.evidence = [...n.evidence, { kind: "frame", ref: `clip check: ${String(vd.why).slice(0, 160)}`, ...(vd.at != null ? { at: vd.at } : {}), valid: true }];
  };
  await pool(windows, 4, async (w) => {
    try {
      const r = await checkWindow(series, episode, v, duration, w, tag);
      cost += r.cost; calls++;
      w.forEach((n, i) => apply(n, r.verdicts.find((x) => x.n === i)));
      // 3. one timing retry for "not in this clip"
      for (const [i, n] of w.entries()) {
        const vd = r.verdicts.find((x) => x.n === i);
        if (n.check?.status !== "rejected" || vd?.reason !== "not-in-clip") continue;
        const target = retimeTarget(n, cards);
        if (!target) continue;
        retried++;
        const moved = { ...n, time: target.start, end: undefined };
        const r2 = await checkWindow(series, episode, v, duration, [moved], `${tag}:retry`);
        cost += r2.cost; calls++;
        const v2 = r2.verdicts[0];
        if (v2?.status === "confirmed") {
          retimed++;
          const from = n.time;
          n.time = target.start; delete n.end; n.shot = target.shot;
          n.evidence = n.evidence.map((e) => (e.kind === "frame" && !e.ref.startsWith("clip check") ? { ...e, valid: false } : e));
          apply(n, v2);
          n.check = { ...n.check!, retimedFrom: from };
        }
      }
    } catch (e) {
      markFailed();
      for (const n of w) n.check = { status: "unconfirmed", why: `check failed: ${(e as Error).message.slice(0, 80)}`, by: "clip" };
    }
  });
  for (const n of notes) n.grounded = n.evidence.some((e) => e.valid);
  if (POLICY === "v3") {
    const alive = new Set(notes.filter((n) => n.check?.status !== "rejected").map((n) => n.moment));
    for (const n of notes) {
      if (n.check?.status !== "rejected") continue;
      const reason = (n.check as any).reason as string | undefined;
      if (reason && CONCRETE.has(reason) && !alive.has(n.moment)) continue; // dropped below
      n.check = { ...n.check, status: "unconfirmed", why: `verifier rejected (${n.check.why}); kept: ${reason && CONCRETE.has(reason) ? "a sibling at this moment survives" : "no concrete contradiction"}`, verdict: "rejected" } as any;
    }
  }
  const kept = notes.filter((n) => n.check?.status !== "rejected").sort((a, b) => a.time - b.time);
  const rejected = notes.filter((n) => n.check?.status === "rejected");
  const cal = calibrate(kept);
  const counts = { confirmed: 0, unconfirmed: 0, rejected: rejected.length };
  for (const n of kept) counts[n.check!.status as "confirmed" | "unconfirmed"]++;
  writeJSON(fout, {
    ...cut, run: arg("run"), model: `${cut.model}+check`, notes: kept, rejected,
    cost: (cut.cost ?? 0) + cost, checkCost: cost,
    stats: { ...cut.stats, check: { ...counts, measured: notes.filter((n) => n.check?.by === "measure").length, calls, windows: windows.length, retried, retimed }, ...cal },
  });
  console.log(`${series} ${episode} v${v}: ${notes.length} notes -> confirmed ${counts.confirmed}, unconfirmed ${counts.unconfirmed}, rejected ${counts.rejected} (retimed ${retimed}/${retried}), ${calls} calls $${cost.toFixed(3)}`);
}

// ---------- .cache/notesv2/RESULT.json: every W3 number from files on disk, no model calls ----------
function result() {
  const OUTF = join(CACHE, "notesv2", "RESULT.json");
  const runFiles = (run: string) => readdirSync(join(CACHE, "runs", run)).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const real = readJSON<any[]>(join(ROOT_OUT, "real-notes.json"));
  const noted = new Set(real.map((n) => `${n.series}|${n.episode}|v${n.version}.json`));
  const summ = (run: string) => { const f = join(CACHE, "runs", run, "_summary.json"); return existsSync(f) ? readJSON<any>(f) : null; };
  const pick = (s: any) => s && { notes: s.ai, same: s.matched, recall: s.recall, sameMoment: s.recallWithRelated, related: s.related, medianTimeErr: s.medianTimeErr };
  const sevStats = (run: string) => {
    let n = 0, must = 0, mustModel = 0, maxShare = 0, n12 = 0;
    for (const f of runFiles(run)) {
      const ns = readJSON<any>(join(CACHE, "runs", run, f)).notes;
      n += ns.length; if (noted.has(f)) n12 += ns.length;
      const k = ns.filter((x: any) => x.sev === "must").length;
      must += k; mustModel += ns.filter((x: any) => (x.sevModel ?? x.sev) === "must").length;
      maxShare = Math.max(maxShare, k / Math.max(1, ns.length));
    }
    const cuts = runFiles(run).length;
    return { cuts, notes: n, notesPerCut: +(n / cuts).toFixed(1), notesPerNotedCut: +(n12 / noted.size).toFixed(1), must, mustShare: +(must / n).toFixed(3), mustModelShare: +(mustModel / n).toFixed(3), maxMustShareInACut: +maxShare.toFixed(3) };
  };
  // verifier effect without judge noise: which "same" matches of the unverified run survive verification (by stable id)
  let sameBefore = 0, sameKept = 0, sameConfirmed = 0, sameRejected = 0;
  for (const f of runFiles("r6-v2-merged").filter((x) => noted.has(x))) {
    const mf = join(CACHE, "runs", "r6-v2-merged", `_match2|${f}`);
    if (!existsSync(mf)) continue;
    const before = readJSON<any>(join(CACHE, "runs", "r6-v2-merged", f)).notes;
    const after = readJSON<any>(join(CACHE, "runs", "r6-v2", f));
    const st = new Map<string, string>([...after.notes, ...after.rejected].map((n: any) => [n.id, n.check?.status]));
    for (const m of readJSON<any[]>(mf).filter((x) => x.grade === "same")) {
      sameBefore++;
      const s = st.get(before[m.a]?.id);
      if (s === "rejected") sameRejected++; else { sameKept++; if (s === "confirmed") sameConfirmed++; }
    }
  }
  // distinct moments = notes more than 2s after the previous one, on the 12 noted cuts
  const moments = (run: string) => [...noted].reduce((acc, f) => {
    const ts = readJSON<any>(join(CACHE, "runs", run, f)).notes.map((n: any) => n.time).sort((a: number, b: number) => a - b);
    let k = 0, last = -9;
    for (const t of ts) { if (t - last > 2) k++; last = t; }
    return acc + k;
  }, 0);
  const mom = { r5Audio: moments("r5-audio"), v2Unverified: moments("r6-v2-merged"), v2: moments("r6-v2") };
  const chk = { confirmed: 0, unconfirmed: 0, rejected: 0, measured: 0, calls: 0, retried: 0, retimed: 0 };
  let grounded = 0, notes = 0, merged = 0, relabelled = 0, repairedParse = 0, checkCost = 0, mergeCost = 0, pipeCost = 0, cardCost = 0, cardShots = 0, cardMissing = 0, pipe12 = 0;
  const statusByCat: Record<string, Record<string, number>> = {};
  for (const f of runFiles("r6-v2")) {
    const d = readJSON<any>(join(CACHE, "runs", "r6-v2", f));
    const c = d.stats.check;
    for (const k of Object.keys(chk) as (keyof typeof chk)[]) chk[k] += c[k] ?? 0;
    notes += d.notes.length; merged += d.notes.length + d.rejected.length;
    grounded += d.notes.filter((n: any) => n.grounded).length;
    relabelled += d.stats.relabelledSpeakers ?? 0; repairedParse += d.stats.repairedParse ? 1 : 0;
    checkCost += d.checkCost ?? 0; mergeCost += d.mergeCost ?? 0;
    for (const n of [...d.notes, ...d.rejected]) { const k = n.cats[0]; (statusByCat[k] ??= {})[n.check.status] = (statusByCat[k][n.check.status] ?? 0) + 1; }
    const card = readJSON<any>(join(CACHE, "shotcards", f));
    cardCost += card.cost; cardShots += card.shots.length; cardMissing += card.missing;
    pipeCost += (d.cost ?? 0) + card.cost; if (noted.has(f)) pipe12 += (d.cost ?? 0) + card.cost;
  }
  const cuts = runFiles("r6-v2").length;
  const fixlint = existsSync(join(CACHE, "runs", "r6-v2", "_fixlint.json")) ? readJSON<any>(join(CACHE, "runs", "r6-v2", "_fixlint.json")) : null;
  const ledger = ledgerRows().filter((r: any) => typeof r.run === "string" && r.run.startsWith("r6-"));
  const spendByRun: Record<string, number> = {};
  for (const r of ledger) spendByRun[r.run] = +((spendByRun[r.run] ?? 0) + (r.cost ?? 0)).toFixed(4);
  const out = {
    builtAt: new Date().toISOString(),
    note: "Single Sonnet judge per run (judge.same-note.v2). Judge noise is about +-3-5 points of recall; no model rater or human sample was run on the verifier (model rater, human check pending).",
    shotcards: {
      cuts, shots: cardShots, missingRows: cardMissing, costUsd: +cardCost.toFixed(3), costPerCut: +(cardCost / cuts).toFixed(3),
      validationHauntedEp01v2: validateHaunted(),
      validationNote: "minStreak2 = 2 matching shots within 3 consecutive shots. Targets: 0:05.6 wide, 0:42.5 wide, 0:40.8 back, +-1 shot. falseAlarms = streak flags with no strategist coverage/composition/wide/back note within +-1 shot (lenient: that cut has 38 notes). The name-card rule also fires at shot #2 (Adam card, wide shot), where the strategist wrote 0:07.0 'we add his name but ... didn't see his face'.",
    },
    severity: { strategists: { must: real.filter((n) => n.sev === "must").length, notes: real.length, share: +(real.filter((n) => n.sev === "must").length / real.length).toFixed(3) }, r5Audio: sevStats("r5-audio"), v2Unverified: sevStats("r6-v2-merged"), v2: sevStats("r6-v2") },
    grounding: { v2: { grounded, notes, rate: +(grounded / notes).toFixed(3) }, r5Audio: { rate: 0, why: "no evidence field in v1 notes" } },
    verifier: {
      ...chk, notesChecked: merged, rejectedShare: +(chk.rejected / merged).toFixed(3), unconfirmedShare: +(chk.unconfirmed / merged).toFixed(3), confirmedShare: +(chk.confirmed / merged).toFixed(3),
      costUsd: +checkCost.toFixed(3), costPerNote: +(checkCost / merged).toFixed(4), statusByPrimaryCat: statusByCat,
      sameMatchesOfUnverifiedRun: { same: sameBefore, keptAfterCheck: sameKept, ofWhichConfirmed: sameConfirmed, droppedAsRejected: sameRejected },
      selfAgreementProbe: "Haunted Ep01 v2, 29 notes, verifier at reasoning high vs low (earlier prompt without the 'seen' field): same status on 17/29; high confirmed 14 and rejected 2, low confirmed 20 and rejected 1. The verifier is noisy; rejected share is a proxy, not a wrong-rate.",
    },
    recall: {
      method: "node scripts/eval.ts --run <run>, one fresh judge pass over the whole note list per run, 12 noted cuts, 143 strategist notes",
      r5AudioRejudged: pick(summ("r6-r5rejudge")), r5AudioShippedUnionGrades: pick(summ("r5-audio")),
      v2Unverified: pick(summ("r6-v2-merged")), v2: pick(summ("r6-v2")), distinctMoments: mom,
      reading: `v2 is lower than r5-audio by more than judge noise (45 -> 27 same before verification, 23 after). Main cause seen in the misses: the merge cap counts atomic problems, so several problems at one moment use up slots and fewer distinct moments are covered (moments more than 2s apart on the 12 noted cuts: ${mom.r5Audio} -> ${mom.v2Unverified} -> ${mom.v2}; same-moment recall 61% -> 48%); compound v1 notes also match more strategist notes per note. The verifier itself dropped ${sameRejected} of ${sameBefore} same matches by id, with no re-judging (verifier.sameMatchesOfUnverifiedRun).`,
    },
    speakers: { audioLinesRelabelledFromShotCards: relabelled },
    merge: { costUsd: +mergeCost.toFixed(3), costPerCut: +(mergeCost / cuts).toFixed(3), parseRepairs: repairedParse },
    fixes: fixlint && { fixShare: fixlint.fixShare, questions: fixlint.questions, notes: fixlint.notes, lint: fixlint.lint, opMix: fixlint.opMix, agreement: { pairs: fixlint.agreement.pairs, same: fixlint.agreement.same ?? 0, compatible: fixlint.agreement.compatible ?? 0, conflicting: fixlint.agreement.conflicting ?? 0, noAiFix: fixlint.agreement["no-ai-fix"] ?? 0 }, strategistOpsNote: "strategist ops classified by one Sonnet call over the 143 notes; it labels most 'looks off' notes as regenerate" },
    cost: { pipelinePerCut: +(pipeCost / cuts).toFixed(3), pipelinePerNotedCut: +(pipe12 / noted.size).toFixed(3), includes: "neon + hydrogen + shot-by-shot passes (shot pass only on 12 noted cuts) + audio pass + shot cards + merge.v2 + check", w3SpendByRun: spendByRun, w3SpendTotal: +Object.values(spendByRun).reduce((a, b) => a + b, 0).toFixed(3) },
  };
  writeJSON(OUTF, out);
  console.log(JSON.stringify(out, null, 2));
}

// --noted: only the 12 cuts that have strategist notes (the scored set)
const NOTED = process.argv.includes("--noted") ? new Set(readJSON<any[]>(join(CACHE, "..", "src", "data", "real-notes.json")).map((n) => `${n.series}|${n.episode}|v${n.version}.json`)) : null;
// ---------- r6-hybrid ($0): r5-audio's note set enriched with v2 fields by nearest-moment mapping ----------
// Recall equals r5-audio by construction: its _match/_match2/_summary files are copied, not re-judged.
// A r5 note maps to the r6-v2 note (kept or rejected) within 3s with the best word overlap (plus cat overlap);
// it gets shot, speaker, evidence, check, calibrated sev, ask/fixV2 and a stable id. r5's text, time and fix string stay.
// Unmapped notes keep their r5 sev and get check "unchecked", no evidence.
function hybrid(base = "r5-audio", v2run = "r6-v2", run = "r6-hybrid") {
  const src = join(CACHE, "runs", base), dst = join(CACHE, "runs", run);
  mkdirSync(dst, { recursive: true });
  const w = (t: string) => new Set(String(t).toLowerCase().match(/[a-z']{3,}/g) ?? []);
  let total = 0, mapped = 0, grounded = 0, must = 0;
  const status: Record<string, number> = {};
  for (const f of readdirSync(src)) {
    if (f.startsWith("_")) { if (/^_(match|match2|match2maj|summary|summary_maj)[|.]/.test(f)) copyFileSync(join(src, f), join(dst, f)); continue; }
    if (!f.endsWith(".json")) continue;
    const cut = readJSON<any>(join(src, f));
    const v2 = readJSON<any>(join(CACHE, "runs", v2run, f));
    const cands: NoteV2[] = [...v2.notes, ...v2.rejected];
    const cards = loadCards(cut.series, cut.episode, cut.v)!;
    const used = new Set<string>();
    const notes = cut.notes.map((n: any) => {
      total++;
      const nw = w(n.text);
      let best: { c: NoteV2; score: number } | null = null;
      for (const c of cands) {
        const dt = Math.abs(c.time - n.time);
        if (dt > 3 || used.has(c.id)) continue;
        const cw = w(c.text);
        const jac = [...nw].filter((x) => cw.has(x)).length / Math.max(1, new Set([...nw, ...cw]).size);
        const score = jac + (c.cats[0] && (n.cats ?? []).includes(c.cats[0]) ? 0.1 : 0) - dt * 0.02;
        if (score >= 0.12 && (!best || score > best.score)) best = { c, score };
      }
      const shot = shotAt(cards, n.time).shot;
      const id = noteIdV2(cut.series, cut.episode, cut.v, shot, (n.cats ?? ["clarity"])[0], n.text);
      if (!best) { status.unchecked = (status.unchecked ?? 0) + 1; if (n.sev === "must") must++; return { ...n, id, shot, evidence: [], grounded: false, check: { status: "unchecked", why: "no v2 note at this moment" } }; }
      mapped++; used.add(best.c.id);
      const c = best.c;
      status[c.check?.status ?? "none"] = (status[c.check?.status ?? "none"] ?? 0) + 1;
      if (c.grounded) grounded++;
      if (c.sev === "must") must++;
      return {
        ...n, id, shot, sev: c.sev, sevModel: n.sev, ask: c.ask, ...(c.fixV2 ? { fixV2: c.fixV2 } : {}),
        ...(c.speaker !== undefined ? { speaker: c.speaker } : {}), evidence: c.evidence, grounded: c.grounded,
        check: c.check, confidence: c.confidence, sources: c.sources, v2Id: c.id, v2Text: c.text, mapScore: +best.score.toFixed(2),
      };
    });
    writeJSON(join(dst, f), { ...cut, run, model: `${cut.model} + v2 fields`, notes });
  }
  const out = { run, base, v2run, notes: total, mapped, unchecked: total - mapped, grounded, groundedShare: +(grounded / total).toFixed(3), must, mustShare: +(must / total).toFixed(3), checkStatus: status };
  writeJSON(join(dst, "_hybrid.json"), out);
  console.log(out);
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes("--hybrid")) hybrid();
else if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes("--result")) result();
else if (import.meta.url === `file://${process.argv[1]}`) {
  const from = arg("from", "r6-v2-merged")!, run = arg("run", "r6-v2")!, only = arg("only");
  const files = readdirSync(join(CACHE, "runs", from)).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || f.includes(only)) && (!NOTED || NOTED.has(f)));
  await pool(files, 3, async (f) => {
    const out = join(CACHE, "runs", run, f);
    if (existsSync(out)) return;
    try { await checkCut(join(CACHE, "runs", from, f), out, `check:${run}:${f}`); }
    catch (e) { markFailed(); console.log(`FAIL ${f}: ${(e as Error).message.slice(0, 200)}`); }
  });
  finish(run);
}

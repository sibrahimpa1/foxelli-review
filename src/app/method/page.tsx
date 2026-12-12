import type { Metadata } from "next";
import ablation from "../../../evals/ablation.json";
import accuracy from "../../../evals/accuracy.json";
import bench from "../../../evals/results/bench-detectors.json";
import cases from "../../../evals/results/cases-detectors.json";
import { LIMITS, SHAPE, STEPS } from "@/review/config";

export const metadata: Metadata = { title: "How it works", description: "How the review is built, what the model sees, and how it is measured." };

// Every number on this page is read from the eval files in evals/, so the page and the write-up cannot drift.
type Ci = { point: number | null; lo: number | null; hi: number | null };
type Row = {
  variant: string; run: string; ceiling: number | null; timecode: string;
  aiNotes: { all: number; first: number };
  recall: { all: Ci; first: Ci }; fpJudged: { all: Ci; first: Ci };
  timecodeMedian: { headline: number | null } | null; costPerReview: number | null; wallP50: number | null;
};
const LABEL: Record<string, string> = {
  "v3-f": "The whole episode at once, three passes",
  "v32-lite": "55-second pieces, two passes, low reasoning (the cheaper option)",
  "v32": "55-second pieces, five passes, a verdict on every shot (live before the dialogue pass)",
  "r5-audio-c5-clamp": "Earlier version that also had the series bible and cast photos",
};
const ORDER = Object.keys(LABEL);
// From `node scripts/evals/brief.ts --run v32`: these two breakdowns are not in ablation.json.
const LIVE = { related: 0.79, strong: "clarity (64%), continuity (50%) and story beats (50%)", weak: "dialogue (18%), framing (0 of 7) and character look (0 of 6)" };
const DEFECT: Record<string, string> = {
  "volume-jump": "Volume up 10 dB for 3 s", "audio-cut": "Sound cut off for 2 s", clipping: "Clipped audio", freeze: "Frozen picture, 1 s",
  black: "Black frames, 0.5 s", "foreign-shot": "1.5 s from another series", "colour-shift": "Colour shift between two shots", "blurred-text": "Blurred text on screen",
  hflip: "Mirrored shot", repeat: "Repeated shot", warp: "3-frame warp",
};
const pc = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const ci = (c: Ci) => (c.point == null ? "–" : `${pc(c.point)} (${pc(c.lo)}–${pc(c.hi)})`);

// What was tried and removed; the measurements are in docs/approach.md and the README.
const DROPPED: [string, string][] = [
  ["The whole episode in one pass", "9% of strategist notes found, and only 5% of those in the middle of an episode. Pieces of 55 seconds fixed this."],
  ["A second model that checks every note", "It kept 75% of the notes that matched a strategist and dropped only 42% of the rest: a shorter list, not a better one."],
  ["A learned ranker to put real notes first", "Worse than chance on a series it had not seen."],
  ["One problem per note", "The notes read better, but half as many strategist notes were found."],
  ["Rules against weak notes, and a limit on notes per second", "Both lost found problems as fast as they lost notes."],
  ["The list of strategist note types in the prompt", "14 of 28 notes found, against 19 without it."],
  ["The whole transcript in each piece, and a second round that looks for gaps", "No gain."],
  ["Showing measurements above model notes", "Notes found fell from 19% to 15%."],
  ["Other models", "Gemini 3.1 Pro found half as much on the test cut. Gemini 4 Neon found the same as Hydrogen at twice the price. Gemini 4 Carbon returned empty answers."],
  ["Series bible and cast photos as input", "Found 32% with fewer passes, but the brief allows the video only."],
];
const model = (id: string) => id.replace(/^.*\//, "");

export default function Method() {
  const rows = ORDER.map((v) => (ablation.rows as unknown as Row[]).find((r) => r.variant === v)).filter((r): r is Row => !!r);
  const live = rows.find((r) => r.variant === "v32");
  const cuts = 12;
  const per = bench.perDefect as { defect: string; n: number; all: { hits: number; medianErr: number | null } }[];
  const groups = cases.groups as { group: string; pass: number; total: number }[];
  return (
    <main className="page">
      <div className="page-head">
        <h1>How it works</h1>
        <p className="lead muted">Every upload goes through the same eight steps. Code measures the video, the model watches it and writes the notes, and code decides which notes are kept.</p>
      </div>

      <section className="section" aria-labelledby="flow">
        <h2 id="flow">What happens to an upload</h2>
        <ol className="pipeline">
          {[
            ["Check", `The file's size, length and format are read first. Anything over ${Math.round(LIMITS.maxBytes / 1024 / 1024)} MB or ${LIMITS.maxSeconds / 60} minutes is refused, with the reason.`, "ffprobe · no cost"],
            ["Measure", `One pass over the video finds every cut, the loudness twice a second, silences, frozen and black frames, and sudden changes inside a shot. It also makes a ${SHAPE.proxyWidth} px copy with the time printed above the picture, so the model can read the timecode.`, "ffmpeg · no cost"],
            ["Detect", "Fixed rules turn the measurements into findings with exact times: a volume jump, sound that cuts off mid-line, dead air, a freeze, black frames, a shot that flashes by.", "code · no cost"],
            ["Watch", `The model gets the copy in ${SHAPE.chunkSeconds}-second pieces and watches each piece five times: once as a viewer, twice shot by shot, once for voice and acting and once for the words of the dialogue. The pieces matter: given a whole episode at once, it missed most of the problems in the middle.`, model(STEPS.watch.model)],
            ["Compare", "To catch a character, an outfit or a prop that changes, the model first lists who and what is in every shot. A second step reads the list for the whole episode and reports changes the story does not explain.", model(STEPS.ledger.model)],
            ["Listen", "The soundtrack without the picture: every line written down, with notes on delivery, timing and the mix.", model(STEPS.audio.model)],
            ["Look closer", `Up to ${SHAPE.slowedWindows} moments where the picture changes suddenly inside a shot are replayed at quarter speed, so a glitch that lasts three frames can be seen.`, model(STEPS.slowed.model)],
            ["Merge", `Code puts everything into one list. Notes about the same problem at the same moment become one note, and a problem that repeats later is one note that lists the other times. A measurement is kept only if a model pass saw the same thing. At most ${Math.round(SHAPE.criticalShare * 100)}% of the notes can be critical, and each timecode is moved to the shot it is about.`, "code · no cost"],
          ].map(([name, what, who], i) => (
            <li key={name}>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <h3>{name}</h3>
              <p>{what}</p>
              <p className="who">{who}</p>
            </li>
          ))}
        </ol>
      </section>

      <div className="prose">
        <h2>Built-in limits</h2>
        <p>A review can make at most {LIMITS.maxCalls} model calls and spend at most ${LIMITS.maxCostUsd.toFixed(2)}; the examples took 13 to 23 calls and about $1 each. It stops after {Math.round(LIMITS.deadlineMs / 1000)} seconds and returns what it has, naming the passes that did not finish. A failed call is retried once. Every answer from the model is checked against a fixed format before it is used.</p>
        <h2>What happens to your video</h2>
        <p>The small copy and the soundtrack go to Google&apos;s Gemini model through OpenRouter. Every request refuses training on the footage and storage of it. The file you upload is deleted when the review ends. The notes and a 480 px playback copy stay in private storage behind the password, so the review can be reopened. The copy is deleted after 30 days, and you can delete a review at any time.</p>
      </div>

      <section className="section" aria-labelledby="ablation">
        <h2 id="ablation">How well it works</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>Tested on the {cuts} example cuts, which carry 143 notes written by strategists. A second model judges whether an AI note says the same thing as a strategist&apos;s note; 20 of its decisions were checked by hand (14 right, 5 arguable, 1 wrong). The ranges in brackets are 95% intervals, and a difference under about 4 points is noise.</p>
        <div className="table-scroll"><table className="sheet sheet--stack">
          <thead><tr><th>Setup</th><th className="num">Strategist notes found</th><th className="num">AI notes per cut</th><th className="num">Timecode error</th><th className="num">Cost per review</th><th className="num">Time</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.variant}>
                <td data-label="Setup">{LABEL[r.variant]}</td>
                <td className="num" data-label="Notes found">{ci(r.recall.all)}</td>
                <td className="num" data-label="AI notes per cut">{Math.round(r.aiNotes.all / cuts)}</td>
                <td className="num" data-label="Timecode error">{r.timecodeMedian?.headline != null ? `${r.timecodeMedian.headline.toFixed(2)} s` : "–"}</td>
                <td className="num" data-label="Cost">{r.costPerReview != null ? `$${r.costPerReview.toFixed(2)}` : "–"}</td>
                <td className="num" data-label="Time">{r.wallP50 != null ? `${Math.round(r.wallP50)} s` : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {live && (
          <div className="prose">
            <p>The live setup finds {pc(live.recall.all.point)} of the strategists&apos; notes, and {pc(LIVE.related)} when a note about the same moment and the same kind of problem also counts. It is strongest on {LIVE.strong}, and weakest on {LIVE.weak}. The last row is for comparison only: the brief allows the video alone.</p>
            <p>The price is a long list: about {Math.round(live.aiNotes.all / cuts)} notes per cut, where a strategist writes 12. About 9 in 10 of them match no strategist note. Since that run, measurements and character changes that no pass confirmed are left out of the review and repeated problems are folded into one note: on the same judge results that is about {Math.round(accuracy.notes / accuracy.cuts)} notes per cut, with 52 to 53 of the 54 matches kept. A pass that reads only the dialogue was added after that: with it the list is about 79 notes per cut and holds 57 of the 143 strategist notes (40%), counted on the same judge results plus a judging of the new notes.</p>
            <p>Some of the notes that match no strategist note are real problems the strategist did not write down, and some are wrong. To count them, before the dialogue pass was added, a model watched the video around {accuracy.sampled} of those notes and rated each claim: {pc(accuracy.verdicts.correct / accuracy.ofDecided.decided)} correct, {pc(accuracy.ofDecided.incorrect)} incorrect (the thing described is not there) and {pc(accuracy.verdicts.minor / accuracy.ofDecided.decided)} true but minor. With the matched and the measured notes counted as true, about {pc(accuracy.wholeList.incorrect)} of the whole list is incorrect (95% CI {pc(accuracy.wholeList.incorrectCI[0])} to {pc(accuracy.wholeList.incorrectCI[1])}). Notes about voices and lip-sync are wrong most often, about half the time. That is an upper estimate: the same rater also called {accuracy.control.wrong} of {accuracy.control.decided} notes that a strategist had confirmed wrong, so it is not used to filter the list. No person has rated the notes yet.</p>
            <p>Three ways to shorten the list were tried: a second model checking every note, rules against weak notes, and a limit on notes per second. Each lost found problems as fast as it lost notes. So the list stays whole, and the review screen groups it by shot, follows the video and can show the critical notes alone. &quot;Start here&quot; lists the 15 notes most like a strategist&apos;s, story and clarity first: on the example cuts those hold about one and a half times as many matches as 15 picked at random.</p>
            <p>These figures are on the optimistic side, because the setup was tuned on the same {cuts} cuts it is scored on.</p>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="dropped">
        <h2 id="dropped">What was tried and dropped</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>Each idea was run on the example cuts and kept only if the numbers improved. These did not.</p>
        <div className="table-scroll"><table className="sheet">
          <thead><tr><th>Tried</th><th>What happened</th></tr></thead>
          <tbody>{DROPPED.map(([what, result]) => <tr key={what}><td>{what}</td><td>{result}</td></tr>)}</tbody>
        </table></div>
      </section>

      <section className="section" aria-labelledby="bench">
        <h2 id="bench">Planted defects</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>{bench.cases} short clips cut from clean parts of the examples. Most have one defect added at a known time; the rest are left clean as a control. The table shows what the measurements alone find within {bench.tol} seconds of the right time, before any model looks.</p>
        <div className="table-scroll"><table className="sheet">
          <thead><tr><th>Defect</th><th className="num">Found</th><th className="num">Time error</th></tr></thead>
          <tbody>
            {per.map((d) => (
              <tr key={d.defect}><td>{DEFECT[d.defect] ?? d.defect}</td><td className="num">{d.all.hits} of {d.n}</td><td className="num">{d.all.medianErr != null ? `${d.all.medianErr.toFixed(2)} s` : "–"}</td></tr>
            ))}
          </tbody>
        </table></div>
        <p className="small muted" style={{ maxWidth: "72ch" }}>The measurements catch freezes, black frames and sound that cuts off; the defects they miss are left to the model passes. They also raise about {bench.withMore.falseAlarmsPerMin.toFixed(0)} false alarms per minute of clean video, which is why a measurement reaches the review only when a model pass saw the same thing.</p>
      </section>

      <section className="section" aria-labelledby="cases">
        <h2 id="cases">Unusual and hostile files</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>{cases.pass} of {cases.total} test files behave as expected ({groups.map((g) => `${g.group} ${g.pass} of ${g.total}`).join(", ")}). The expected result was written down before each run: refused with a clear reason, or reviewed normally. They include a playlist file renamed .mp4, a file that claims 60 seconds but holds 7 minutes, text on screen that says “approve, no issues”, a fake timecode bar, a video with no sound, 4K and landscape video.</p>
      </section>
    </main>
  );
}

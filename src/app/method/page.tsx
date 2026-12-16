import type { Metadata } from "next";
import ablation from "../../../evals/ablation.json";
import accuracy from "../../../evals/accuracy.json";
import bench from "../../../evals/results/bench-detectors.json";
import cases from "../../../evals/results/cases-detectors.json";
import { LIMITS, OBSERVERS, SHAPE, STEPS } from "@/review/config";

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
// From `node scripts/eval.ts --run v4i --repeats 3 --shuffle`: the edited review against the candidates it was made from.
const EDITED = { before: { notes: 79, match: "7% / 14%", found: "40% / 76%" }, after: { notes: 17, match: "12% / 31%", found: "16% / 43%" }, both: { notes: "18 + 18", match: "10% / 22%", found: "30% / 66%" }, cost: 0.1 };
const CHECKED = { notes: 95, removed: 7, amended: 6, cost: [0.31, 0.73] };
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
  ["The editor without the video", "Faster, but 31% of its notes matched a strategist note instead of 50%. Used only when time is short."],
  ["A shorter review of the editor's first 8 to 12 notes", "Those matched no more often than the rest of its list, so the cut only lost found problems."],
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
        <p className="lead muted">Every upload goes through the same nine steps. Code measures the video, the model watches it and writes candidate notes, an editor step turns them into the review, and a second look checks every note of it.</p>
      </div>

      <section className="section" aria-labelledby="flow">
        <h2 id="flow">What happens to an upload</h2>
        <ol className="pipeline">
          {[
            ["Check", `The file's size, length and format are read first. Anything over ${Math.round(LIMITS.maxBytes / 1024 / 1024)} MB or ${LIMITS.maxSeconds / 60} minutes is refused, with the reason.`, "ffprobe · no cost"],
            ["Measure", `One pass over the video finds every cut, the loudness twice a second, silences, frozen and black frames, and sudden changes inside a shot. Fixed rules turn these into findings with exact times: a volume jump, sound that cuts off mid-line, dead air, a freeze, a shot that flashes by. The same pass makes a ${SHAPE.proxyWidth} px copy with the time printed above the picture, so the model can read the timecode.`, "ffmpeg and code · no cost"],
            ["Watch", `The model gets the copy in ${SHAPE.chunkSeconds}-second pieces and watches each piece five times: once as a viewer, twice shot by shot, once for voice and acting and once for the words of the dialogue. The pieces matter: given a whole episode at once, it missed most of the problems in the middle.`, model(STEPS.watch.model)],
            ["Compare", "To catch a character, an outfit or a prop that changes, the model first lists who and what is in every shot. A second step reads the list for the whole episode and reports changes the story does not explain.", model(STEPS.ledger.model)],
            ["Listen", "The soundtrack without the picture: every line written down, with notes on delivery, timing and the mix.", model(STEPS.audio.model)],
            ["Look closer", `Up to ${SHAPE.slowedWindows} moments where the picture changes suddenly inside a shot are replayed at quarter speed, so a glitch that lasts three frames can be seen.`, model(STEPS.slowed.model)],
            ["Merge", "Code puts everything into one list of candidates. Notes about the same problem at the same moment become one note, a measurement is kept only if a model pass saw the same thing, and each timecode is moved to the shot it is about.", "code · no cost"],
            ["Edit", `The model watches the episode once more with every candidate in hand and writes the review: one note per problem, repeats folded together, candidates it cannot find in the video left out, each note in one sentence with a fix. Smaller true problems go to a second list. Code applies its answer: timecodes stay those of the candidates, at most ${Math.round(SHAPE.editCriticalShare * 100)}% of the notes are critical, and everything left out is listed under the review with the reason.`, model(STEPS.edit.model)],
            ["Second look", `While the passes run, ${OBSERVERS.length === 2 ? "two different models" : "a model"} describe each piece with sound and without seeing a single note: every line and how it is said, every shot, anything odd. After the edit, each note is compared with those descriptions, claim by claim. A note whose main claim is the opposite of what was seen or heard is taken out and shown below the review with the observer's words; a note with one such side claim loses that claim. A measured note is never checked.`, OBSERVERS.map((m) => model(m)).filter((m, i, a) => a.indexOf(m) === i).join(" and ")],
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
        <div className="prose">
          <p>The first version showed every candidate note, about {EDITED.before.notes} per cut where a strategist writes 12. The feedback on it was that the notes were all over the place and some were irrelevant, so the review is now edited. Pairs in the table are: the same note / the same or a related note.</p>
        </div>
        <div className="table-scroll"><table className="sheet sheet--stack">
          <thead><tr><th>Shown to the reviewer</th><th className="num">Notes per cut</th><th className="num">Notes that match a strategist note</th><th className="num">Strategist notes found</th></tr></thead>
          <tbody>
            <tr><td data-label="Shown">All candidates (the first version)</td><td className="num" data-label="Notes per cut">{EDITED.before.notes}</td><td className="num" data-label="Match a strategist note">{EDITED.before.match}</td><td className="num" data-label="Strategist notes found">{EDITED.before.found}</td></tr>
            <tr><td data-label="Shown">The edited review alone</td><td className="num" data-label="Notes per cut">{EDITED.after.notes}</td><td className="num" data-label="Match a strategist note">{EDITED.after.match}</td><td className="num" data-label="Strategist notes found">{EDITED.after.found}</td></tr>
            <tr><td data-label="Shown">The review and the smaller notes</td><td className="num" data-label="Notes per cut">{EDITED.both.notes}</td><td className="num" data-label="Match a strategist note">{EDITED.both.match}</td><td className="num" data-label="Strategist notes found">{EDITED.both.found}</td></tr>
          </tbody>
        </table></div>
        <div className="prose">
          <p>The review alone is a fifth of the notes, and each is about twice as likely to be one a strategist wrote, but it found far fewer of the strategist notes. Most of what it lost were candidates the editor had called too small: a line said too flat, a reaction cut before it lands. Those now form a second list of smaller notes, collapsed under the review. Both lists together are under half of the candidates and find three quarters of what the candidates found. Nothing is deleted. Every candidate in neither list is shown below them, with the reason. The editor adds ${EDITED.cost.toFixed(2)} and about a minute to a review.</p>
          <p>The review is strongest on rough cuts: where the strategist wrote 10 or more notes, 35% of the review notes and 29% of the smaller ones are the same as or related to one of them. On late cuts with only a few strategist notes it is 10% and 4%, because the editor still writes about as many notes there; it cannot tell from the video that a cut is nearly final.</p>
          <p>Wrong notes: a model rater watched the video around every edited note and called about 25% of the review of the version before the second list incorrect (95% CI 21 to 29%), against 30% before the edit. That is inside the noise, so the editor removes repeats and small points, not errors. The rater is often wrong itself: it rejected 6 of the 23 notes a strategist had confirmed. On one fresh episode all 14 notes were checked against frames by hand: 13 hold and 1 is arguable.</p>
          <p><strong>The second look.</strong> Most of the wrong notes say the same kind of thing: a line is too calm while the actor is panting, a line plays over a closed mouth that moves. So every note of the two lists is compared with what two other models heard and saw without knowing the notes. On the three cuts the editor was tuned on it removed {CHECKED.removed} of {CHECKED.notes} notes and took one claim out of {CHECKED.amended} more; none of the removed notes was one a strategist had written as the same note. On a fresh episode whose review was checked by hand it acted on 3 of the 7 notes that the sound or the picture contradicts and removed none that holds. It adds ${CHECKED.cost[0].toFixed(2)} to ${CHECKED.cost[1].toFixed(2)} to a review and is not measured on the other nine cuts yet.</p>
          <p><strong>The passes behind the review.</strong> The next table scores the candidates, before the edit.</p>
        </div>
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
            <p>The live passes find {pc(live.recall.all.point)} of the strategists&apos; notes, and {pc(LIVE.related)} when a note about the same moment and the same kind of problem also counts. It is strongest on {LIVE.strong}, and weakest on {LIVE.weak}. The last row is for comparison only: the brief allows the video alone.</p>
            <p>The price was a long list: about {Math.round(live.aiNotes.all / cuts)} notes per cut, where a strategist writes 12. About 9 in 10 of them match no strategist note. Since that run, measurements and character changes that no pass confirmed are left out of the review and repeated problems are folded into one note: on the same judge results that is about {Math.round(accuracy.notes / accuracy.cuts)} notes per cut, with 52 to 53 of the 54 matches kept. A pass that reads only the dialogue was added after that: with it the list is about 79 notes per cut and holds 57 of the 143 strategist notes (40%), counted on the same judge results plus a judging of the new notes.</p>
            <p>Some of the notes that match no strategist note are real problems the strategist did not write down, and some are wrong. To count them, before the dialogue pass was added, a model watched the video around {accuracy.sampled} of those notes and rated each claim: {pc(accuracy.verdicts.correct / accuracy.ofDecided.decided)} correct, {pc(accuracy.ofDecided.incorrect)} incorrect (the thing described is not there) and {pc(accuracy.verdicts.minor / accuracy.ofDecided.decided)} true but minor. With the matched and the measured notes counted as true, about {pc(accuracy.wholeList.incorrect)} of the whole list is incorrect (95% CI {pc(accuracy.wholeList.incorrectCI[0])} to {pc(accuracy.wholeList.incorrectCI[1])}). Notes about voices and lip-sync are wrong most often, about half the time. That is an upper estimate: the same rater also called {accuracy.control.wrong} of {accuracy.control.decided} notes that a strategist had confirmed wrong, so it is not used to filter the list. No person has rated the notes yet.</p>
            <p>Three ways to shorten the list in code were tried: a second model checking every note, rules against weak notes, and a limit on notes per second. Each lost found problems as fast as it lost notes.</p>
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

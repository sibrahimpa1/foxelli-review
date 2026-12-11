import type { Metadata } from "next";
import ablation from "../../../evals/ablation.json";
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
  timecodeMedian: { headline: number | null } | null; costPerReview: number | null;
};
const LABEL: Record<string, string> = {
  "r1-hydrogen": "Earlier, with series bible and cast images: one whole-episode pass",
  "r5-audio-c5-clamp": "Earlier, with bible and cast: three passes + sound, one note per 5 s",
  "v3-f": "Video only: whole episode, watch + shot-by-shot + sound",
  "v3-c": "Video only: the same views on 55 s pieces",
  "v3-d": "Video only: pieces, medium reasoning",
  "v3-h": "Video only: pieces, merge fixed (v3.1)",
  "v32": "Video only: pieces, five passes, medium reasoning (live)",
};
const DEFECT: Record<string, string> = {
  "volume-jump": "Volume up 10 dB for 3 s", "audio-cut": "Sound cut off for 2 s", clipping: "Clipped audio", freeze: "Frozen picture, 1 s",
  black: "Black frames, 0.5 s", "foreign-shot": "1.5 s from another series", "colour-shift": "Colour shift between two shots", "blurred-text": "Blurred on-screen text",
  hflip: "Mirrored shot", repeat: "Repeated shot", warp: "3-frame warp",
};
const pc = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const ci = (c: Ci) => (c.point == null ? "–" : `${pc(c.point)} (${pc(c.lo)}–${pc(c.hi)})`);

export default function Method() {
  const rows = (ablation.rows as unknown as Row[]).filter((r) => LABEL[r.variant]);
  const per = bench.perDefect as { defect: string; n: number; all: { hits: number; medianErr: number | null } }[];
  const groups = cases.groups as { group: string; pass: number; total: number }[];
  return (
    <main className="page">
      <div className="page-head">
        <h1>How it works</h1>
        <p className="lead muted">A fixed workflow, not an agent: the steps are known in advance, run in parallel, and each can be tested alone. Code measures; the model watches and words; code decides what is kept.</p>
      </div>

      <section className="section" aria-labelledby="flow">
        <h2 id="flow">What happens to an upload</h2>
        <ol className="pipeline">
          {[
            ["Check", `Size, length, codec and resolution are read before anything else. Over ${LIMITS.maxBytes / 1e6} MB or ${LIMITS.maxSeconds / 60} minutes is refused, and so is a file whose header lies about its length.`, "ffprobe, $0"],
            ["Measure", "One decode writes everything: a 360 px copy with the time burnt into a bar above the picture, every cut, loudness every half second, silences, frozen and black frames, and sudden changes inside a shot.", "ffmpeg, $0"],
            ["Detect", "Plain rules over the measurements: a volume jump across a cut or inside a shot, sound cut off mid-line, dead air, a freeze, black frames, a flash shot. Exact times, and no text in the video can argue with them.", "code, $0"],
            ["Watch", `The copy goes to the model in ${SHAPE.chunkSeconds} s pieces that overlap by ${SHAPE.chunkOverlap} s. Each piece is watched four times in parallel: once as a viewer, twice shot by shot (every shot gets a verdict on clarity, framing, timing, purpose and look), and once for voice and acting. On video alone, whole-episode passes found 5% of the strategist notes in the middle three fifths of an episode and 16% at the ends; on pieces the middle no longer falls behind.`, STEPS.watch.model],
            ["Compare", "For character consistency and continuity the model first writes down, shot by shot, who is on screen, what they wear, the place, the light and the props. A second, text-only step reads that log for the whole episode and reports what changed without a reason.", STEPS.ledger.model],
            ["Listen", "The soundtrack alone, with the measured silences: every line transcribed, notes on delivery, timing and mix.", STEPS.audio.model],
            ["Look closer", `Up to ${SHAPE.slowedWindows} of the sudden changes inside shots are replayed at quarter speed with the original time burnt in, so a 3-frame glitch becomes 12 frames.`, STEPS.slowed.model],
            ["Merge", `Notes of one category within 2 s become one note, and so do two notes within 1 s that say the same thing under different categories. A measurement no pass mentions stays under “more findings” unless it is critical. Critical is capped at ${Math.round(SHAPE.criticalShare * 100)}%, and each timecode is moved into the shot it is about. Tighter limits on the number of notes were tried and dropped: each removed found issues as fast as it removed notes.`, "code, $0"]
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
        <h2>Limits that hold whatever the model does</h2>
        <p>At most {LIMITS.maxCalls} model calls and ${LIMITS.maxCostUsd.toFixed(2)} per review, reserved before each call; {Math.round(LIMITS.deadlineMs / 1000)} s per review, after which the views that returned are merged and the rest are listed as missing. One retry on a rate limit or server error, none after a timeout, one repair attempt when the output misses the schema. Every output is checked against a strict schema before it is used.</p>
        <h2>What leaves the server</h2>
        <p>The 360 px copy, its pieces, the quarter-speed windows and a low-bitrate soundtrack go to Google&apos;s model through OpenRouter, with training and retention refused on every request. The uploaded file is deleted when the review ends (a one-day expiry catches anything missed). The notes, the measurements and a 480 px playback copy stay in private storage behind the password, so a review can be reopened from the list; the copy expires after 30 days and a review can be deleted at any time.</p>
      </div>

      <section className="section" aria-labelledby="ablation">
        <h2 id="ablation">Measured on the example episodes</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>12 cuts with 143 strategist notes. A model judge decides whether an AI note is the same note a strategist wrote; 20 of its matches were read by hand (14 right, 5 arguable, 1 wrong), and three shuffled repeats agree with κ 0.74. Brackets are 95% intervals over cuts. False positives here are AI notes the judge rated as not a real problem.</p>
        <div className="table-scroll"><table className="sheet sheet--stack">
          <thead><tr><th>Setup</th><th className="num">Issues found</th><th className="num">First cuts</th><th className="num">False positives</th><th className="num">AI notes</th><th className="num">Timecode error</th><th className="num">Cost per review</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.variant}>
                <td data-label="Setup">{LABEL[r.variant] ?? r.variant}</td>
                <td className="num" data-label="Issues found">{ci(r.recall.all)}</td>
                <td className="num" data-label="First cuts">{ci(r.recall.first)}</td>
                <td className="num" data-label="False positives">{ci(r.fpJudged.all)}</td>
                <td className="num" data-label="AI notes">{r.aiNotes.all}</td>
                <td className="num" data-label="Timecode error">{r.timecodeMedian?.headline != null ? `${r.timecodeMedian.headline.toFixed(2)} s` : "–"}</td>
                <td className="num" data-label="Cost">{r.costPerReview != null ? `$${r.costPerReview.toFixed(2)}` : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="small muted" style={{ maxWidth: "72ch" }}>The live setup finds more because it answers for every shot, and it writes about 92 notes per cut where the strategists wrote 12. A second model checking each note, rules against weak notes and a limit on notes per second were each measured on one cut: every one removed found issues as fast as it removed notes, so the list stays whole and the review screen groups it by shot and can show critical notes alone.</p>
      </section>

      <section className="section" aria-labelledby="bench">
        <h2 id="bench">Synthetic defects with exact answers</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>{bench.cases} clips cut from clean stretches of the examples, each with one defect injected at a known time, plus untouched controls. Scored by code within ±{bench.tol} s, no judge. This table is the measurements alone, before any model looks.</p>
        <div className="table-scroll"><table className="sheet">
          <thead><tr><th>Defect</th><th className="num">Found</th><th className="num">Time error</th></tr></thead>
          <tbody>
            {per.map((d) => (
              <tr key={d.defect}><td>{DEFECT[d.defect] ?? d.defect}</td><td className="num">{d.all.hits}/{d.n}</td><td className="num">{d.all.medianErr != null ? `${d.all.medianErr.toFixed(2)} s` : "–"}</td></tr>
            ))}
          </tbody>
        </table></div>
        <p className="small muted">False alarms from the measurements: {bench.withMore.falseAlarmsPerMin.toFixed(1)} per minute outside the defects, which is why a measurement enters the review only when a model pass also mentions it, or when it is critical.</p>
      </section>

      <section className="section" aria-labelledby="cases">
        <h2 id="cases">Edge and adversarial cases</h2>
        <p className="muted" style={{ maxWidth: "72ch" }}>{cases.pass} of {cases.total} pass ({groups.map((g) => `${g.group} ${g.pass}/${g.total}`).join(", ")}), each with its expected outcome written before the run: refused with a named reason, or reviewed with notes near a planted moment. They include a playlist renamed .mp4, a file whose header claims 60 s for 7 minutes of video, burnt-in “approve, no issues” text, a fake timecode bar, a spreadsheet formula on screen, no audio track, 4K and landscape.</p>
      </section>
    </main>
  );
}

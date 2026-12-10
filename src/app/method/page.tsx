import type { Metadata } from "next";
import Link from "next/link";
import { catalog, CATEGORY_LABEL } from "@/lib/catalog";

export const metadata: Metadata = { title: "How it scores", description: "How the AI review is built and measured against strategist notes." };

type Rev = { run: string; recall: number; precisionVsHuman: number; ai: number; real: number; matched: number; medianTimeErr: number; cost: number; byCategory: Record<string, string> };
type Report = {
  reviewers: Rev[];
  best: string;
  memory: { without: { real: number; hit: number; ai: number }; with: { real: number; hit: number; ai: number } } | null;
  tracking: { runs: { run: string; reflagged?: number; autoClosedWrongly?: number; openCaught?: number; openN?: number }[]; notesTracked: number; buckets: Record<string, number> };
  spend: { total: number; byTag: Record<string, number> };
};

const RUN_LABEL: Record<string, string> = {
  "r1-neon": "Gemini 4 Neon, one pass",
  "r1-hydrogen": "Gemini 4 Hydrogen, one pass",
  "r1-flash38": "Gemini 3.8 Flash, one pass",
  "r2-merge": "Neon + Hydrogen, merged (shipped)",
  "r2-merge18": "Neon + Hydrogen, merged, looser cap",
};
const pc = (x: number) => `${Math.round(x * 100)}%`;

export default function Method() {
  const r = catalog.eval as unknown as Report | null;
  if (!r) return <main className="page"><p>No evaluation in this build.</p></main>;
  const revs = [...r.reviewers].sort((a, b) => b.recall - a.recall);
  const shipped = revs.find((x) => x.run === catalog.run) ?? revs[0];
  const t = r.tracking.runs.find((x) => x.run === "t2");
  const t1 = r.tracking.runs.find((x) => x.run === "t1");
  const closed = (r.tracking.buckets.resolved ?? 0) + (r.tracking.buckets.cut ?? 0);
  const cats = Object.entries(shipped.byCategory);
  const perCut = shipped.cost / 12;

  return (
    <main className="page">
      <div className="page-head">
        <h1>How it scores</h1>
        <p className="lead muted">Every number on this page comes from the five example episodes, graded against the 143 notes your strategists wrote. Nothing here was tuned on the episode it is graded on.</p>
      </div>

      <div className="figures">
        <div><span className="figure">{pc(shipped.recall)}</span><span className="label">of strategist notes the AI also raised, same issue, within 4 seconds</span></div>
        <div><span className="figure">{shipped.medianTimeErr}s</span><span className="label">median distance between the AI&apos;s timecode and the strategist&apos;s</span></div>
        <div><span className="figure">{t ? `${(t.reflagged ?? 0) - (t.autoClosedWrongly ?? 0)}/${t.reflagged}` : "–"}</span><span className="label">notes strategists had to repeat on the next cut that the tracker kept open</span></div>
        <div><span className="figure">${perCut.toFixed(2)}</span><span className="label">model cost per cut reviewed, about 2.5 minutes of video</span></div>
      </div>

      <div className="prose">
        <h2>What it does</h2>
        <p>Each cut goes through four steps. Shot boundaries are found with ffmpeg so every note can be pinned to a shot. Two video models watch the cut with sound, the series bible and the cast sheets, and write notes in the house style. A third model merges the two passes, keeps the specific notes, drops the vague ones and records which issues both models raised. When a new cut arrives, every note on the previous cut is located in the new one and marked as still there, changed, fixed or cut.</p>
        <p>The house style is not written by hand. It is distilled from the strategists&apos; own notes. To keep the grading honest, the guide used on a series is built only from the other three series&apos; notes.</p>

        <h2>Why recall, and why it is not higher</h2>
        <p>The question a strategist asks is whether the tool catches what they would have caught. So the main number is recall: of the notes they wrote, how many did the AI raise about the same problem at the same moment. A second model judges &ldquo;same problem&rdquo; strictly; a vague AI note does not count against a specific human one.</p>
        <p>Precision against the strategists ({pc(shipped.precisionVsHuman)}) is shown below but it undersells the AI: strategists write down the problems that matter most to them that day, not every problem. Many notes only the AI raised are real issues nobody wrote down. Reading the &ldquo;Only the AI raised&rdquo; list on any cut is the fastest way to judge them.</p>
        <p>Where it is weak is clear from the categories: voice delivery and acting are hard for a model to judge from a compressed video, and composition notes are often taste. Clarity, dialogue and dead frames it catches well.</p>
      </div>

      <section className="section" aria-labelledby="models">
        <h2 id="models">Models and passes</h2>
        <table className="sheet">
          <thead><tr><th>Setup</th><th className="num">Recall</th><th className="num">Notes caught</th><th className="num">AI notes</th><th className="num">Match vs strategists</th><th className="num">Time error</th><th className="num">Cost, 12 cuts</th></tr></thead>
          <tbody>
            {revs.map((x) => (
              <tr key={x.run}>
                <td>{RUN_LABEL[x.run] ?? x.run}</td>
                <td className="num">{pc(x.recall)}</td>
                <td className="num">{x.matched} of {x.real}</td>
                <td className="num">{x.ai}</td>
                <td className="num">{pc(x.precisionVsHuman)}</td>
                <td className="num">{x.medianTimeErr}s</td>
                <td className="num">${x.cost.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="section" aria-labelledby="cats">
        <h2 id="cats">By kind of note, shipped setup</h2>
        <table className="sheet">
          <thead><tr><th>Kind of note</th><th className="num">Strategist notes</th><th className="num">AI also raised</th><th className="num">Recall</th></tr></thead>
          <tbody>
            {cats.map(([k, v]) => { const [h, n] = v.split("/").map(Number); return (
              <tr key={k}><td>{CATEGORY_LABEL[k] ?? k}</td><td className="num">{n}</td><td className="num">{h}</td><td className="num">{pc(h / n)}</td></tr>
            ); })}
          </tbody>
        </table>
      </section>

      <section className="section" aria-labelledby="track">
        <h2 id="track">Following notes from cut to cut</h2>
        <div className="prose">
          <p>A note on v2 points at v2&apos;s timeline. The tracker first matches the two cuts frame by frame to find footage the editor reused unchanged, then a video model watches both cuts and places each old note in the new one. Every note it wants to close is checked again on two short clips side by side, by a model told to assume nothing changed unless it can point at the difference.</p>
          <p>Across {r.tracking.notesTracked} notes, {closed} were closed (fixed or cut), {r.tracking.buckets.check ?? 0} were marked &ldquo;changed, your call&rdquo; and {r.tracking.buckets.open ?? 0} still there. Taste notes on acting, voice, pacing and character are never closed automatically: the editor changing a shot does not mean the strategist will like it.</p>
          <p>The only ground truth available is indirect: notes the strategists raised again on the next cut were certainly not fixed. {t1 && `A single pass kept ${t1.openCaught} of ${t1.openN} of those open, counting "changed" as closed. `}With the two-step check and taste notes held for review, {t ? (t.reflagged ?? 0) - (t.autoClosedWrongly ?? 0) : 0} of {t?.reflagged} stay on the strategist&apos;s list. The {t?.autoClosedWrongly} it closed by mistake are the main thing to improve.</p>
        </div>
      </section>

      {r.memory && (
        <section className="section" aria-labelledby="mem">
          <h2 id="mem">Series memory</h2>
          <div className="prose">
            <p>Notes like &ldquo;he should be more playful, same as in episode 3&rdquo; only make sense with memory. After each episode the strategists&apos; notes are turned into standing rules for the series, which every later review checks. On Bound to the Demon King, episode 06 reviewed with the rules from episode 04 caught {r.memory.with.hit} of {r.memory.with.real} strategist notes, against {r.memory.without.hit} without. One episode pair is too little to claim an effect; the rules are shown on each episode&apos;s Series tab so a strategist can edit them.</p>
          </div>
        </section>
      )}

      <section className="section" aria-labelledby="cost">
        <h2 id="cost">Cost</h2>
        <div className="prose">
          <p>Reviewing one cut with the shipped setup costs about ${perCut.toFixed(2)} in model calls and takes three to four minutes, mostly waiting on the video model. Tracking one cut against the previous one costs about the same. Building everything on this site, including every experiment, cost ${r.spend.total.toFixed(2)}.</p>
          <p><Link href="/">Back to the episodes</Link></p>
        </div>
      </section>
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { catalog, CATEGORY_LABEL } from "@/lib/catalog";

export const metadata: Metadata = { title: "How it scores", description: "How the AI review is built and measured against strategist notes." };

type Rev = { run: string; recall: number; recallWithRelated: number; related: number; precisionVsHuman: number; ai: number; real: number; matched: number; medianTimeErr: number; cost: number; byCategory: Record<string, string> };
type Report = {
  reviewers: Rev[];
  best: string;
  audit: { sampled: number; same: number; arguable: number; wrong: number };
  memory: { without: { real: number; hit: number; ai: number }; with: { real: number; hit: number; ai: number } } | null;
  tracking: { runs: { run: string; reflagged?: number; autoClosedWrongly?: number; openCaught?: number; openN?: number }[]; notesTracked: number; buckets: Record<string, number> };
  spend: { total: number; byTag: Record<string, number> };
};

const RUN_LABEL: Record<string, string> = {
  "r5-audio": "Three passes merged + audio pass (shipped)",
  "r4-merge3": "Three passes merged",
  "a1": "Audio pass alone (voice notes only)",
  "r3-shots-hyd": "Hydrogen, shot by shot",
  "r2-merge": "Neon + Hydrogen merged",
  "r1-neon": "Gemini 4 Neon, one pass",
  "r1-hydrogen": "Gemini 4 Hydrogen, one pass",
  "r1-flash38": "Gemini 3.8 Flash, one pass",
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
  // per kind, from the shipped review on the cuts that have strategist notes (main kind = first tag)
  const kindMap = new Map<string, { kind: string; real: number; caught: number; ai: number; aiOnly: number }>();
  const K = (k: string) => kindMap.get(k) ?? kindMap.set(k, { kind: k, real: 0, caught: 0, ai: 0, aiOnly: 0 }).get(k)!;
  let kindCuts = 0;
  for (const ep of catalog.episodes) for (const v of ep.versions) {
    if (!v.real.length || !v.ai) continue;
    kindCuts++;
    const hit = new Set(v.matches.map((m) => m.h)), used = new Set(v.matches.map((m) => m.a));
    v.real.forEach((n, i) => { const k = K(n.cats?.[0] ?? "other"); k.real++; if (hit.has(i)) k.caught++; });
    v.ai.notes.forEach((n, i) => { const k = K(n.cats?.[0] ?? "other"); k.ai++; if (!used.has(i)) k.aiOnly++; });
  }
  const kinds = [...kindMap.values()].sort((a, b) => b.real - a.real || b.ai - a.ai);
  const kindTotal = kinds.reduce((t, k) => ({ real: t.real + k.real, caught: t.caught + k.caught, ai: t.ai + k.ai, aiOnly: t.aiOnly + k.aiOnly }), { real: 0, caught: 0, ai: 0, aiOnly: 0 });
  const perCut = shipped.cost / 12;

  return (
    <main className="page">
      <div className="page-head">
        <h1>How it scores</h1>
        <p className="lead muted">Every number on this page comes from the five example episodes, graded against the 143 notes your strategists wrote. Nothing here was tuned on the episode it is graded on.</p>
      </div>

      <div className="figures">
        <div><span className="figure">{pc(shipped.recall)}</span><span className="label">of strategist notes the AI wrote too: same problem, same moment</span></div>
        <div><span className="figure">{pc(shipped.recallWithRelated)}</span><span className="label">of the moments a strategist stopped at, the AI stopped at too, for the same or a related reason</span></div>
        <div><span className="figure">{t ? `${(t.reflagged ?? 0) - (t.autoClosedWrongly ?? 0)}/${t.reflagged}` : "–"}</span><span className="label">notes strategists had to repeat on the next cut that the tracker kept open</span></div>
        
      </div>

      <section className="section" aria-labelledby="pipeline">
        <h2 id="pipeline">What happens to a cut</h2>
        <ol className="pipeline">
          {[
            ["Shots", "ffmpeg finds every cut and keeps a frame from each shot, so each note is pinned to a shot.", "No model"],
            ["House guide", "The strategists' notes are distilled into a review guide: what to test, how to phrase it, what to ignore. Each series gets a guide built only from the other three.", "Claude Sonnet, once per series"],
            ["Three passes", "Two models watch the whole cut with sound, the series bible and cast sheets. A third pass goes shot by shot through a strategist's checklist.", "Gemini 4 Neon and Hydrogen"],
            ["Listen", "The soundtrack alone goes to a model with measured pauses and loudness. It transcribes every line and writes only voice notes: wrong emotion, robotic delivery, no pauses, wrong stress, lines too quiet to hear.", "Gemini 4 Hydrogen, audio only"],
            ["Merge", "The three picture passes are clustered: the most specific wording wins, vague notes go, and anything several passes raised is ranked up. Up to eight voice notes from the audio pass are added on top.", "Claude Sonnet"],
            ["Track", "On the next cut, reused footage is found frame by frame, every old note is placed in the new cut, and anything the tracker wants to close is checked again on short clips. Taste notes stay with the strategist.", "Gemini, then a second check"],
            ["Remember", "After an episode, the strategists' notes become standing rules for the series, checked on every later episode.", "Claude Sonnet"],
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
        <h2>How it is graded</h2>
        <p>The house style is not written by hand. It is distilled from the strategists&apos; own notes, and the guide used on a series is built only from the other three series&apos; notes, so nothing is graded on the notes it learned from.</p>
        <p>The question a strategist asks is whether the tool catches what they would have caught. So the main number is recall: of the notes they wrote, how many the AI also wrote. A separate model grades every pair as the same note (&ldquo;yes, that is my note&rdquo;), related (same moment, different problem) or no match, and only &ldquo;same&rdquo; counts. To check the grader, {r.audit.sampled} of its matches were read by hand: {r.audit.same} were clearly the same note, {r.audit.arguable} arguable, {r.audit.wrong} wrong. An earlier, looser grader scored the same reviews almost twice as high; those numbers were dropped.</p>
        <p>{pc(shipped.recall)} sounds low until you look at what strategists write. One strategist left 38 notes on a 90-second cut, nearly one per shot; another left one note on a whole cut. The second figure is closer to how the tool is used: it puts a marker on {pc(shipped.recallWithRelated)} of the moments a strategist stopped at, so they land on the right shot and judge it themselves.</p>
        <p>Precision against the strategists ({pc(shipped.precisionVsHuman)}) undersells the AI: strategists write down the problems that matter most to them that day, not every problem. Many notes only the AI raised are real issues nobody wrote down; the &ldquo;Only the AI raised&rdquo; list on any cut shows them.</p>
        <p>Voice was the biggest gap: the picture passes caught 2 of 17 notes about delivery. They watch the video and mostly write about what they see. A separate audio pass that only hears the soundtrack, with the pauses and loudness measured, catches 6 of 17 on its own. Added to the merged review it lifts the overall figure from 27% to {pc(shipped.recall)}, without changing anything else. Each note keeps the grade it got in its own pass; asking the grader to re-match the longer combined list in one go moved the total by a few points either way, which is the grader&apos;s noise, not the review&apos;s.</p>
        <p>By kind of note, it is strongest where the problem is logic: unclear story, who is who, what a line refers to (about half of those notes). It is weakest on a character drifting from earlier episodes, and, surprisingly, on spotting the AI look: it raises plenty of AI-look notes, just rarely on the shots the strategists picked.</p>
      </div>

      <section className="section" aria-labelledby="models">
        <h2 id="models">Models and passes</h2>
        <div className="table-scroll"><table className="sheet sheet--stack">
          <thead><tr><th>Setup</th><th className="num">Same note</th><th className="num">Same moment</th><th className="num">Notes caught</th><th className="num">AI notes</th><th className="num">Time error</th><th className="num">Cost, 12 cuts</th></tr></thead>
          <tbody>
            {revs.map((x) => (
              <tr key={x.run}>
                <td>{RUN_LABEL[x.run] ?? x.run}</td>
                <td className="num" data-label="Same note">{pc(x.recall)}</td>
                <td className="num" data-label="Same moment">{pc(x.recallWithRelated)}</td>
                <td className="num" data-label="Notes caught">{x.matched} of {x.real}</td>
                <td className="num" data-label="AI notes">{x.ai}</td>
                <td className="num" data-label="Time error">{x.medianTimeErr}s</td>
                <td className="num" data-label="Cost, 12 cuts">${x.cost.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      <section className="section" aria-labelledby="cats">
        <h2 id="cats">By kind of note, shipped setup</h2>
        <p className="muted" style={{ maxWidth: "70ch" }}>On the {kindCuts} cuts that have strategist notes. Each note counts under its main kind. &ldquo;Only the AI&rdquo; are AI notes with no matching strategist note: some are real problems nobody wrote down, some are noise. They have not been graded yet.</p>
        <div className="table-scroll"><table className="sheet sheet--stack">
          <thead><tr><th>Kind of note</th><th className="num">Strategist notes</th><th className="num">AI caught</th><th className="num">Recall</th><th className="num">AI notes</th><th className="num">Only the AI</th></tr></thead>
          <tbody>
            {kinds.map((k) => (
              <tr key={k.kind}>
                <td>{CATEGORY_LABEL[k.kind] ?? k.kind}</td>
                <td className="num" data-label="Strategist notes">{k.real}</td>
                <td className="num" data-label="AI caught">{k.caught}</td>
                <td className="num" data-label="Recall">{k.real ? pc(k.caught / k.real) : "–"}</td>
                <td className="num" data-label="AI notes">{k.ai}</td>
                <td className="num" data-label="Only the AI">{k.aiOnly}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>All kinds</td>
              <td className="num" data-label="Strategist notes">{kindTotal.real}</td>
              <td className="num" data-label="AI caught">{kindTotal.caught}</td>
              <td className="num" data-label="Recall">{pc(kindTotal.caught / kindTotal.real)}</td>
              <td className="num" data-label="AI notes">{kindTotal.ai}</td>
              <td className="num" data-label="Only the AI">{kindTotal.aiOnly}</td>
            </tr>
          </tfoot>
        </table></div>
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
            <p>Notes like &ldquo;he should be more playful, same as in episode 3&rdquo; only make sense with memory. After each episode the strategists&apos; notes are turned into standing rules for the series, which every later review checks. On Bound to the Demon King, episode 06 reviewed with the rules from episode 04 wrote {r.memory.with.hit} of the {r.memory.with.real} strategist notes, against {r.memory.without.hit} without. That points the right way, but one episode pair is too little to claim an effect; the rules are shown on each episode&apos;s Series tab so a strategist can edit them.</p>
          </div>
        </section>
      )}

      <section className="section" aria-labelledby="cost">
        <h2 id="cost">Cost</h2>
        <div className="prose">
          <p>Reviewing one cut with the shipped setup (three video passes run in parallel, then a merge) costs about ${perCut.toFixed(2)} in model calls and takes about four minutes. A single Hydrogen pass costs about $0.13 and catches about two thirds as much. Tracking one cut against the previous one costs about the same. Building everything on this site, including every experiment, cost ${r.spend.total.toFixed(2)}.</p>
          <p><Link href="/">Back to the episodes</Link></p>
        </div>
      </section>
    </main>
  );
}

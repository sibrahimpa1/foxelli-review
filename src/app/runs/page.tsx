import type { Metadata } from "next";
import runs from "@/data/runs.json";

export const metadata: Metadata = { title: "Runs and spend", description: "Every review run, what it cost and how it scored, from the call ledger." };

type Row = { key: string; calls: number; cost: number; cacheHits: number; avgMs: number | null };
type Review = { run: string; cuts: number; cutsReviewed: number; real: number; ai: number; matched: number; related: number; recall: number; recallWithRelated: number; medianTimeErr: number; reviewCost: number; models: string[] };
const R = runs as unknown as { builtAt: string; total: number; calls: number; cacheHits: number; failures: number; reviews: Review[]; byPrompt: Row[]; byModel: Row[]; byDay: Row[]; promptVersions: { id: string; versions: number; latest: string }[] };

const RUN_NOTE: Record<string, string> = {
  "r6-hybrid": "shipped: r5-audio's notes plus checks",
  "r5-audio": "three passes merged + audio pass",
  "r6-r5rejudge": "r5-audio graded again: grader noise check",
  "r6-v2-merged": "one problem per note, before the clip check",
  "r6-v2": "one problem per note, after the clip check",
  "r4-merge3": "three passes merged",
  "r2-merge": "two passes merged",
  "r3-shots-hyd": "shot by shot",
  "a1": "audio pass alone",
  "r-mem": "Demon King Ep06 with series memory",
};
const pc = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => `$${x.toFixed(2)}`;

function Ledger({ title, rows, keyLabel }: { title: string; rows: Row[]; keyLabel: string }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="table-scroll">
        <table className="sheet sheet--stack">
          <thead><tr><th scope="col">{keyLabel}</th><th scope="col" className="num">Calls</th><th scope="col" className="num">From cache</th><th scope="col" className="num">Avg time</th><th scope="col" className="num">Cost</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row" data-label={keyLabel}>{r.key}</th>
                <td className="num" data-label="Calls">{r.calls}</td>
                <td className="num" data-label="From cache">{r.cacheHits}</td>
                <td className="num" data-label="Avg time">{r.avgMs != null ? `${(r.avgMs / 1000).toFixed(1)} s` : "not logged"}</td>
                <td className="num" data-label="Cost">{usd(r.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function Runs() {
  const reviews = [...R.reviews].sort((a, b) => b.recall - a.recall);
  return (
    <main className="page">
      <div className="page-head">
        <h1>Runs and spend</h1>
        <p className="lead muted">Every model call goes through one function that writes a ledger row: prompt, prompt hash, model, provider, tokens, time and cost. This page is built from that ledger. Calls made before the ledger logged time show “not logged”.</p>
      </div>

      <div className="figures">
        <div><span className="figure">{usd(R.total)}</span><span className="label">spent on the whole project, every experiment included</span></div>
        <div><span className="figure">{R.calls}</span><span className="label">model calls, {R.cacheHits} answered from the local cache</span></div>
        <div><span className="figure">{R.failures}</span><span className="label">failed calls, logged and then retried or reported</span></div>
      </div>

      <section className="section">
        <h2>Review runs</h2>
        <p className="muted">Recall is graded on the 12 cuts that have strategist notes. Runs differ in models and passes.</p>
        <div className="table-scroll">
          <table className="sheet sheet--stack">
            <thead><tr><th scope="col">Run</th><th scope="col">Models</th><th scope="col" className="num">AI notes</th><th scope="col" className="num">Same note</th><th scope="col" className="num">Same moment</th><th scope="col" className="num">Time error</th><th scope="col" className="num">Cost</th></tr></thead>
            <tbody>
              {reviews.map((r) => (
                <tr key={r.run}>
                  <th scope="row" data-label="Run">{r.run}{RUN_NOTE[r.run] && <span className="muted"> · {RUN_NOTE[r.run]}</span>}</th>
                  <td data-label="Models">{r.models.join(", ") || "not recorded"}</td>
                  <td className="num" data-label="AI notes">{r.ai}</td>
                  <td className="num" data-label="Same note">{pc(r.recall)} <span className="muted">({r.matched}/{r.real})</span></td>
                  <td className="num" data-label="Same moment">{pc(r.recallWithRelated)}</td>
                  <td className="num" data-label="Time error">{r.medianTimeErr != null ? `${r.medianTimeErr.toFixed(1)} s` : ""}</td>
                  <td className="num" data-label="Cost">{r.reviewCost != null ? usd(r.reviewCost) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Ledger title="Spend by prompt" rows={R.byPrompt} keyLabel="Prompt" />
      <Ledger title="Spend by model" rows={R.byModel} keyLabel="Model" />
      <Ledger title="Spend by day" rows={R.byDay} keyLabel="Day" />

      <section className="section">
        <h2>Prompt versions</h2>
        <p className="muted">Each prompt is hashed on every call. A new hash means the prompt text changed, so results from before and after are never mixed silently.</p>
        <div className="table-scroll">
          <table className="sheet sheet--stack">
            <thead><tr><th scope="col">Prompt</th><th scope="col" className="num">Versions seen</th><th scope="col">Latest hash</th></tr></thead>
            <tbody>
              {R.promptVersions.map((p) => (
                <tr key={p.id}><th scope="row" data-label="Prompt">{p.id}</th><td className="num" data-label="Versions seen">{p.versions}</td><td data-label="Latest hash"><code>{p.latest}</code></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p className="muted">Built {R.builtAt}.</p>
    </main>
  );
}

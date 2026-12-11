import Link from "next/link";
import { catalog } from "@/lib/catalog";

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;

export default function Examples() {
  const eps = catalog.episodes;
  const cuts = eps.reduce((s, e) => s + e.versions.length, 0);
  const real = eps.reduce((s, e) => s + e.versions.reduce((t, v) => t + v.real.length, 0), 0);
  const reviewedWithNotes = eps.flatMap((e) => e.versions).filter((v) => v.ai && v.real.length);
  const caught = reviewedWithNotes.reduce((s, v) => s + v.matches.length, 0);
  const graded = reviewedWithNotes.reduce((s, v) => s + v.real.length, 0);
  return (
    <main className="page">
      <div className="page-head">
        <h1>Every cut, reviewed before the strategist presses play</h1>
        <p className="lead muted">
          An AI first pass on each cut: timecoded notes in the strategists&apos; own style, checked against what they actually wrote, and followed from one cut to the next.
        </p>
      </div>
      <div className="hero-figs">
        <div><span className="figure">{eps.length}</span><span className="label">episodes from {catalog.series.length} series</span></div>
        <div><span className="figure">{cuts}</span><span className="label">cuts, oldest to latest</span></div>
        <div><span className="figure">{real}</span><span className="label">strategist notes to grade against</span></div>
        <div>
          <span className="figure">{graded ? Math.round((caught / graded) * 100) : 0}%</span>
          <span className="label">of those notes the AI raised too, within 4 seconds. <Link href="/method">How that is measured</Link></span>
        </div>
      </div>
      {catalog.series.map((s) => (
        <section key={s.slug} className="series-block" aria-labelledby={`s-${s.slug}`}>
          <div className="about">
            <h2 id={`s-${s.slug}`}>{s.name}</h2>
            <p>{s.genre}</p>
          </div>
          <div className="eps">
            {eps.filter((e) => e.seriesSlug === s.slug).map((e) => {
              const latest = e.versions[e.versions.length - 1];
              const notes = e.versions.reduce((t, v) => t + v.real.length, 0);
              const reviewed = e.versions.filter((v) => v.ai).length;
              return (
                <Link key={e.slug} className="ep-card" href={`/${e.seriesSlug}/${e.slug}?v=${latest.v}`}>
                  <img src={latest.thumbs[1] ?? latest.thumbs[0]} width={120} height={213} alt="" />
                  <div>
                    <div className="row-title">{e.episode}</div>
                    <dl>
                      <dt>Cuts</dt><dd>v1 to v{latest.v}</dd>
                      <dt>Strategist notes</dt><dd>{notes}</dd>
                      <dt>AI reviewed</dt><dd>{reviewed} of {e.versions.length} cuts</dd>
                      <dt>Latest cut</dt><dd>{mmss(latest.duration)}, {latest.cuts.length + 1} shots</dd>
                    </dl>
                    <p className="open">Open v{latest.v}</p>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </main>
  );
}

"use client";

import Link from "next/link";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteId, setDecision, useDecisions, type Decision } from "@/lib/decisions";
import { CATEGORY_LABEL, tc, type AINote, type CarryItem, type Episode, type RealNote, type Series } from "@/lib/catalog";

type Tab = "ai" | "real" | "compare" | "carry" | "series";
type Mark = { time: number; key: string; sev?: string };

const STATUS_TEXT: Record<CarryItem["final"], string> = {
  open: "Still there",
  check: "Changed, your call",
  resolved: "Fixed",
  cut: "Cut",
};

export default function Workspace({ episode, series }: { episode: Episode; series: Series }) {
  const params = useSearchParams();
  const last = episode.versions[episode.versions.length - 1].v;
  const vNum = Number(params.get("v") ?? last);
  const version = episode.versions.find((v) => v.v === vNum) ?? episode.versions[episode.versions.length - 1];
  // remount per cut so player and tab state start clean
  return <CutView key={version.v} episode={episode} series={series} version={version} last={last} />;
}

function CutView({ episode, series, version, last }: { episode: Episode; series: Series; version: Episode["versions"][number]; last: number }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const hasAI = !!version.ai?.notes.length;
  const defaultTab: Tab = hasAI ? "ai" : version.real.length ? "real" : version.carry ? "carry" : "series";
  const [tab, setTabState] = useState<Tab>((params.get("tab") as Tab | null) ?? defaultTab);

  const setTab = (t: Tab) => {
    setTabState(t);
    const q = new URLSearchParams(params.toString());
    q.set("tab", t);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  const videoRef = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [ready, setReady] = useState(false);

  // rAF clock while playing, for a smooth playhead
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => { if (videoRef.current) setNow(videoRef.current.currentTime); id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  const seek = useCallback((t: number, play = false) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(version.duration - 0.05, t));
    setNow(v.currentTime);
    if (play) void v.play();
  }, [version.duration]);

  const ai = useMemo(() => version.ai?.notes ?? [], [version.ai]);
  const real = version.real;
  const matchByA = useMemo(() => new Map(version.matches.map((m) => [m.a, m.h])), [version.matches]);
  const matchByH = useMemo(() => new Map(version.matches.map((m) => [m.h, m.a])), [version.matches]);
  const carry = version.carry;

  const marks: Mark[] = useMemo(() => {
    if (tab === "real") return real.map((n, i) => ({ time: n.time, key: `r${i}`, sev: n.sev }));
    if (tab === "carry" && carry) return carry.items.filter((c) => c.newTime != null).map((c) => ({ time: c.newTime!, key: `c${c.i}` }));
    if (tab === "compare") return [...real.map((n, i) => ({ time: n.time, key: `r${i}` })), ...ai.map((n, i) => ({ time: n.time, key: `a${i}` }))].sort((a, b) => a.time - b.time);
    return ai.map((n, i) => ({ time: n.time, key: `a${i}`, sev: n.sev }));
  }, [tab, real, ai, carry]);

  // the note under the playhead: last mark at or before now, within 4s
  const activeKey = useMemo(() => {
    let k: string | null = null;
    for (const m of marks) if (m.time <= now + 0.05 && now - m.time < 4) k = m.key;
    return k;
  }, [marks, now]);

  useEffect(() => {
    if (!playing || !activeKey || !listRef.current) return;
    listRef.current.querySelector(`[data-key="${activeKey}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeKey, playing]);

  // keyboard: space/K play, J/L -/+2s, arrows one frame, N/P next/previous note
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      const v = videoRef.current;
      if (!v) return;
      const k = e.key.toLowerCase();
      if (k === " " || k === "k") { e.preventDefault(); if (v.paused) void v.play(); else v.pause(); }
      else if (k === "j") seek(v.currentTime - 2);
      else if (k === "l") seek(v.currentTime + 2);
      else if (e.key === "ArrowLeft") { e.preventDefault(); v.pause(); seek(v.currentTime - 1 / 24); }
      else if (e.key === "ArrowRight") { e.preventDefault(); v.pause(); seek(v.currentTime + 1 / 24); }
      else if (k === "n") { const m = marks.find((m) => m.time > v.currentTime + 0.1); if (m) seek(m.time); }
      else if (k === "p") { const m = [...marks].reverse().find((m) => m.time < v.currentTime - 0.3); seek(m ? m.time : 0); }
      else if ((k === "y" || k === "x") && activeKey?.startsWith("a")) {
        const id = noteId(episode.series, episode.episode, version.v, Number(activeKey.slice(1)));
        setDecision(id, k === "y" ? "keep" : "dismiss");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [marks, seek, activeKey, episode.series, episode.episode, version.v]);

  const edges = useMemo(() => [0, ...version.cuts, version.duration], [version.cuts, version.duration]);
  const shotIndex = useMemo(() => { let i = 0; while (i < version.cuts.length && version.cuts[i] <= now) i++; return i; }, [version.cuts, now]);
  const pct = (t: number) => `${(t / version.duration) * 100}%`;

  const stripRef = useRef<HTMLDivElement>(null);
  const scrub = (clientX: number) => {
    const r = stripRef.current?.getBoundingClientRect();
    if (r) seek(((clientX - r.left) / r.width) * version.duration);
  };

  const counts = { ai: ai.length, real: real.length, compare: version.matches.length, carry: carry?.items.length ?? 0 };

  return (
    <main className="ws">
      <div className="ws-bar">
        <div className="ws-title">
          <h1>{episode.series}</h1>
          <p>{episode.episode}, cut v{version.v} of {last}</p>
        </div>
        <nav className="versions" aria-label="Cuts">
          {episode.versions.map((v) => (
            <Link key={v.v} href={`${pathname}?v=${v.v}${params.get("tab") && params.get("tab") !== "carry" ? `&tab=${params.get("tab")}` : ""}`} aria-current={v.v === version.v ? "page" : undefined} scroll={false}>
              <strong>v{v.v}</strong>
              <span>{v.real.length ? `${v.real.length} notes` : v.v === last ? "latest" : "no notes"}</span>
            </Link>
          ))}
        </nav>
      </div>

      <section className="player" aria-label="Player">
        {videoError ? (
          <div className="empty">
            <p>This cut did not load.</p>
            <p className="small muted">The video file is missing or the connection dropped. Reload the page; if it keeps failing, the media was not deployed with this build.</p>
          </div>
        ) : (
          <video
            ref={videoRef}
            key={version.src}
            src={version.src}
            controls={false}
            playsInline
            preload="auto"
            onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause(); } }}
            onPlay={() => setPlaying(true)}
            onPause={() => { setPlaying(false); if (videoRef.current) setNow(videoRef.current.currentTime); }}
            onSeeked={() => videoRef.current && setNow(videoRef.current.currentTime)}
            onLoadedData={() => setReady(true)}
            onError={() => setVideoError(true)}
            aria-label={`${episode.series} ${episode.episode} cut v${version.v}`}
          />
        )}
        <div className="transport">
          <button type="button" className="btn" onClick={() => { const v = videoRef.current; if (v) { if (v.paused) void v.play(); else v.pause(); } }} disabled={!ready && !videoError ? false : videoError} aria-label={playing ? "Pause" : "Play"}>
            {playing ? "Pause" : "Play"}
          </button>
          <span className="time"><b>{tc(now)}</b> / {tc(version.duration)}</span>
          <span className="time">shot {shotIndex + 1} of {edges.length - 1}</span>
          <span className="keys"><kbd>K</kbd> play <kbd>J</kbd><kbd>L</kbd> 2s <kbd>N</kbd><kbd>P</kbd> notes{hasAI && <> <kbd>Y</kbd><kbd>X</kbd> keep, dismiss</>}</span>
        </div>
      </section>

      <section className="notes" aria-label="Notes">
        <div className="tabs" role="tablist" aria-label="Note views">
          {(
            [
              ["ai", "AI review", counts.ai],
              ["real", "Strategists", counts.real],
              ...(real.length && hasAI ? [["compare", "Side by side", counts.compare]] : []),
              ...(carry ? [["carry", `From v${carry.from}`, counts.carry]] : []),
              ["series", "Series", null],
            ] as [Tab, string, number | null][]
          ).map(([t, label, n]) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
              {label}{n != null && <span className="count">{n}</span>}
            </button>
          ))}
        </div>
        <div className="list" ref={listRef} role="tabpanel">
          {tab === "ai" && <AIList seriesName={episode.series} episodeName={episode.episode} version={version.v} ai={ai} summary={version.ai?.summary} model={version.ai?.model} real={real} matchByA={matchByA} activeKey={activeKey} seek={seek} />}
          {tab === "real" && <RealList real={real} ai={ai} matchByH={matchByH} activeKey={activeKey} seek={seek} hasAI={hasAI} />}
          {tab === "compare" && <Compare real={real} ai={ai} matches={version.matches} activeKey={activeKey} seek={seek} hasAI={hasAI} />}
          {tab === "carry" && carry && <Carry carry={carry} activeKey={activeKey} seek={seek} />}
          {tab === "series" && <SeriesPanel series={series} />}
        </div>
      </section>

      <section className="timeline" aria-label="Timeline">
        {(tab === "compare" || tab === "real") && (
          <div className="tl-row">
            <span className="label">Strategists</span>
            <div className="lane">
              {real.map((n, i) => (
                <button key={i} type="button" className="tick" style={{ left: pct(n.time) }} data-sev={n.sev} data-active={activeKey === `r${i}`} onClick={() => seek(n.time)} aria-label={`Strategist note at ${tc(n.time)}`} />
              ))}
              <span className="playhead" style={{ left: pct(now) }} />
            </div>
          </div>
        )}
        {(tab === "ai" || tab === "compare" || tab === "series") && (
          <div className="tl-row">
            <span className="label">AI</span>
            <div className="lane">
              {ai.map((n, i) => (
                <button key={i} type="button" className="tick" style={{ left: pct(n.time) }} data-sev={n.sev} data-active={activeKey === `a${i}`} onClick={() => seek(n.time)} aria-label={`AI note at ${tc(n.time)}`} />
              ))}
              <span className="playhead" style={{ left: pct(now) }} />
            </div>
          </div>
        )}
        {tab === "carry" && carry && (
          <div className="tl-row">
            <span className="label">From v{carry.from}</span>
            <div className="lane">
              {carry.items.filter((c) => c.newTime != null).map((c) => (
                <button key={c.i} type="button" className="tick" style={{ left: pct(c.newTime!) }} data-active={activeKey === `c${c.i}`} onClick={() => seek(c.newTime!)} aria-label={`Note from v${carry.from} now at ${tc(c.newTime!)}`} />
              ))}
              <span className="playhead" style={{ left: pct(now) }} />
            </div>
          </div>
        )}
        <div className="tl-row">
          <span className="label">Shots</span>
          <div
            className="strip"
            ref={stripRef}
            onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); scrub(e.clientX); }}
            onPointerMove={(e) => { if (e.buttons === 1) scrub(e.clientX); }}
            role="slider"
            tabIndex={0}
            aria-label="Scrub"
            aria-valuemin={0}
            aria-valuemax={Math.round(version.duration)}
            aria-valuenow={Math.round(now)}
            aria-valuetext={tc(now)}
          >
            {edges.slice(0, -1).map((s, i) => (
              <div key={i} className="shot" style={{ width: pct(edges[i + 1] - s) }} title={`Shot ${i + 1}, ${tc(s)}`}>
                {version.thumbs[i] && <img src={version.thumbs[i]} alt="" width={40} height={72} loading="lazy" draggable={false} />}
              </div>
            ))}
            <span className="playhead" style={{ left: pct(now) }} />
          </div>
        </div>
      </section>
    </main>
  );
}

function Meta({ cats, sev, extra }: { cats?: string[]; sev?: string; extra?: string }) {
  return (
    <div className="meta">
      {sev && <span className={sev === "must" ? "sev-must" : undefined}>{sev === "must" ? "Must fix" : sev === "should" ? "Should fix" : "Polish"}</span>}
      {cats?.map((c) => <span key={c}>{CATEGORY_LABEL[c] ?? c}</span>)}
      {extra && <span>{extra}</span>}
    </div>
  );
}

// Spreadsheet-safe cell: text starting with = + - @ (or tab / CR) is prefixed so Excel and Sheets never run it as a formula.
export function csvCell(x0: string) {
  const x = /^[=+\-@\t\r]/.test(x0) ? `'${x0}` : x0;
  return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}
const SEV_TEXT: Record<string, string> = { must: "Must fix", should: "Should fix", nit: "Polish" };

function AIList({ seriesName, episodeName, version, ai, summary, model, real, matchByA, activeKey, seek }: { seriesName: string; episodeName: string; version: number; ai: AINote[]; summary?: string; model?: string; real: RealNote[]; matchByA: Map<number, number>; activeKey: string | null; seek: (t: number) => void }) {
  const decisions = useDecisions();
  const [hideDismissed, setHideDismissed] = useState(false);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  if (!ai.length)
    return (
      <div className="empty">
        <p>No AI review for cut v{version} yet.</p>
        <p className="small muted">Reviews are generated offline with <code>node scripts/review.ts</code>, then exported into this build.</p>
      </div>
    );
  const id = (i: number) => noteId(seriesName, episodeName, version, i);
  const dec = (i: number): Decision | undefined => decisions[id(i)];
  const kept = ai.filter((_, i) => dec(i) === "keep").length;
  const dismissed = ai.filter((_, i) => dec(i) === "dismiss").length;
  const left = ai.length - kept - dismissed;
  const title = `${seriesName}, ${episodeName}, cut v${version}`;

  const copy = async () => {
    const lines = ai.map((n, i) => ({ n, i })).filter(({ i }) => dec(i) !== "dismiss").map(({ n }) =>
      `${tc(n.time)}  ${n.sev ? `[${SEV_TEXT[n.sev]}] ` : ""}${n.text}${n.fix ? `\n        Fix: ${n.fix}` : ""}`);
    try {
      await navigator.clipboard.writeText(`${title}: AI notes\n\n${lines.join("\n\n")}\n`);
      setCopied("done");
    } catch { setCopied("failed"); }
    window.setTimeout(() => setCopied("idle"), 2500);
  };
  const download = () => {
    const head = ["series", "episode", "cut", "time", "seconds", "severity", "kinds", "note", "fix", "decision", "strategist_match"];
    const rows = ai.map((n, i) => {
      const h = matchByA.get(i);
      return [seriesName, episodeName, `v${version}`, tc(n.time), n.time.toFixed(1), n.sev ? SEV_TEXT[n.sev] : "", (n.cats ?? []).map((c) => CATEGORY_LABEL[c] ?? c).join("; "), n.text, n.fix ?? "", dec(i) ?? "", h != null && real[h] ? real[h].text : ""];
    });
    const csv = [head, ...rows].map((r) => r.map((c) => csvCell(String(c))).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const el = document.createElement("a");
    el.href = url;
    el.download = `${seriesName} ${episodeName} v${version} AI notes.csv`.replace(/[^\w .-]+/g, "");
    el.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      {summary && (
        <div className="summary">
          <span className="label">Verdict, {ai.length} notes{model ? `, ${model.startsWith("merge(") ? `${model.split("+").length} passes merged` : model.split("/").pop()}` : ""}</span>
          {summary}
        </div>
      )}
      <div className="toolbar">
        <p className="tally" aria-live="polite">
          {left === ai.length ? `${ai.length} notes to go through` : left === 0 ? `All ${ai.length} done: ${kept} kept, ${dismissed} dismissed` : `${kept} kept, ${dismissed} dismissed, ${left} to go`}
        </p>
        <div className="actions">
          {dismissed > 0 && (
            <button type="button" className="btn btn--quiet" aria-pressed={hideDismissed} onClick={() => setHideDismissed((x) => !x)}>
              {hideDismissed ? "Show dismissed" : "Hide dismissed"}
            </button>
          )}
          <button type="button" className="btn btn--quiet" onClick={copy}>{copied === "done" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy notes"}</button>
          <button type="button" className="btn btn--quiet" onClick={download}>Download CSV</button>
        </div>
      </div>
      {ai.map((n, i) => {
        const h = matchByA.get(i);
        const d = dec(i);
        if (hideDismissed && d === "dismiss") return null;
        return (
          <article key={i} className="note" data-key={`a${i}`} data-active={activeKey === `a${i}`} data-decision={d}>
            <button type="button" className="at" onClick={() => seek(n.time)}>{tc(n.time)}</button>
            <div className="body">
              <p className="text">{n.text}</p>
              {n.fix && d !== "dismiss" && <p className="fix">{n.fix}</p>}
              <div className="note-foot">
                <Meta cats={n.cats} sev={n.sev} extra={n.src === "audio" ? "from the audio pass" : undefined} />
                <div className="decide" role="group" aria-label={`Note at ${tc(n.time)}`}>
                  <button type="button" aria-pressed={d === "keep"} onClick={() => setDecision(id(i), d === "keep" ? null : "keep")}>{d === "keep" ? "Kept" : "Keep"}</button>
                  <button type="button" aria-pressed={d === "dismiss"} onClick={() => setDecision(id(i), d === "dismiss" ? null : "dismiss")}>{d === "dismiss" ? "Dismissed" : "Dismiss"}</button>
                </div>
              </div>
              {h != null && real[h] && d !== "dismiss" && (
                <p className="echo"><span>Strategist at {tc(real[h].time)}: </span>{real[h].text}</p>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}

function RealList({ real, ai, matchByH, activeKey, seek, hasAI }: { real: RealNote[]; ai: AINote[]; matchByH: Map<number, number>; activeKey: string | null; seek: (t: number) => void; hasAI: boolean }) {
  if (!real.length)
    return (
      <div className="empty">
        <p>No strategist notes on this cut.</p>
        <p className="small muted">Usually the latest cut, before anyone has watched it. The AI review is the first pass here.</p>
      </div>
    );
  return (
    <>
      {real.map((n, i) => {
        const a = matchByH.get(i);
        return (
          <article key={i} className="note" data-key={`r${i}`} data-active={activeKey === `r${i}`}>
            <button type="button" className="at" onClick={() => seek(n.time)}>{tc(n.time)}</button>
            <div className="body">
              <p className="text">{n.text}</p>
              {n.replies?.map((r, k) => <p key={k} className="reply">{r}</p>)}
              <Meta cats={n.cats} sev={n.sev} extra={hasAI ? (a != null ? `AI caught it at ${tc(ai[a].time)}` : "AI missed it") : undefined} />
            </div>
          </article>
        );
      })}
    </>
  );
}

function Compare({ real, ai, matches, activeKey, seek, hasAI }: { real: RealNote[]; ai: AINote[]; matches: { h: number; a: number }[]; activeKey: string | null; seek: (t: number) => void; hasAI: boolean }) {
  if (!hasAI || !real.length)
    return (
      <div className="empty">
        <p>Nothing to compare on this cut.</p>
        <p className="small muted">Side by side needs both an AI review and strategist notes. Pick a cut that has notes.</p>
      </div>
    );
  const missed = real.map((n, i) => ({ n, i })).filter(({ i }) => !matches.some((m) => m.h === i));
  const extra = ai.map((n, i) => ({ n, i })).filter(({ i }) => !matches.some((m) => m.a === i));
  return (
    <>
      <div className="summary">
        AI and strategists agree on {matches.length} of {real.length} strategist notes. The AI missed {missed.length} and raised {extra.length} the strategists did not write down.
      </div>
      <div className="group-head"><h2>Both caught</h2><span className="count muted">{matches.length}</span></div>
      {[...matches].sort((x, y) => real[x.h].time - real[y.h].time).map((m) => (
        <article key={`m${m.h}`} className="note" data-key={`r${m.h}`} data-active={activeKey === `r${m.h}` || activeKey === `a${m.a}`}>
          <button type="button" className="at" onClick={() => seek(real[m.h].time)}>{tc(real[m.h].time)}</button>
          <div className="pair">
            <div><span className="who">Strategist</span><p className="text">{real[m.h].text}</p></div>
            <div><span className="who">AI at {tc(ai[m.a].time)}</span><p className="text">{ai[m.a].text}</p></div>
          </div>
        </article>
      ))}
      <div className="group-head"><h2>AI missed</h2><span className="count muted">{missed.length}</span></div>
      {missed.map(({ n, i }) => (
        <article key={`h${i}`} className="note" data-key={`r${i}`} data-active={activeKey === `r${i}`}>
          <button type="button" className="at" onClick={() => seek(n.time)}>{tc(n.time)}</button>
          <div className="body"><p className="text">{n.text}</p><Meta cats={n.cats} /></div>
        </article>
      ))}
      <div className="group-head"><h2>Only the AI raised</h2><span className="count muted">{extra.length}</span></div>
      {extra.map(({ n, i }) => (
        <article key={`a${i}`} className="note" data-key={`a${i}`} data-active={activeKey === `a${i}`}>
          <button type="button" className="at" onClick={() => seek(n.time)}>{tc(n.time)}</button>
          <div className="body"><p className="text">{n.text}</p><Meta cats={n.cats} sev={n.sev} /></div>
        </article>
      ))}
    </>
  );
}

function Carry({ carry, activeKey, seek }: { carry: NonNullable<Episode["versions"][number]["carry"]>; activeKey: string | null; seek: (t: number) => void }) {
  const order: CarryItem["final"][] = ["open", "check", "resolved", "cut"];
  const by = (s: CarryItem["final"]) => carry.items.filter((c) => c.final === s).sort((a, b) => (a.newTime ?? 1e9) - (b.newTime ?? 1e9));
  const closed = by("resolved").length + by("cut").length;
  return (
    <>
      <div className="summary">
        {carry.items.length} notes were left on v{carry.from}. In this cut {by("open").length} are still there, {by("check").length} changed and need your eye, {closed} are fixed or cut.
        <span className="label" style={{ marginTop: 6 }}>{Math.round(carry.coverage * 100)}% of v{carry.from}&apos;s footage is reused unchanged in v{carry.to}.</span>
      </div>
      {order.map((s) => by(s).length > 0 && (
        <div key={s}>
          <div className="group-head"><h2 className="status" data-s={s}>{STATUS_TEXT[s]}</h2><span className="count muted">{by(s).length}</span></div>
          {by(s).map((c) => (
            <article key={c.i} className="note" data-key={`c${c.i}`} data-active={activeKey === `c${c.i}`}>
              {c.newTime != null
                ? <button type="button" className="at" onClick={() => seek(c.newTime!)}>{tc(c.newTime)}</button>
                : <span className="at" aria-label="No longer in this cut">gone</span>}
              <div className="body">
                <p className="text"><span className="muted">v{carry.from} at {tc(carry.notes[c.i].time)}: </span>{carry.notes[c.i].text}</p>
                <p className="evidence">{c.verify?.why ?? c.evidence}</p>
                <div className="meta">{c.cats?.map((k) => <span key={k}>{CATEGORY_LABEL[k] ?? k}</span>)}</div>
              </div>
            </article>
          ))}
        </div>
      ))}
    </>
  );
}

function SeriesPanel({ series }: { series: Series }) {
  return (
    <div className="series-panel">
      <p className="text" style={{ maxWidth: "75ch" }}>{series.logline}</p>
      <div>
        <h2 className="group-head" style={{ fontSize: "var(--text-xl)", fontWeight: 400, textTransform: "uppercase" }}>Cast</h2>
        <div className="cast" style={{ marginTop: "var(--space-md)" }}>
          {series.cast.map((c) => (
            <figure key={c.character}>
              <img src={c.src} alt={c.character} width={88} height={117} loading="lazy" />
              <figcaption>{c.character}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      {series.memory && (
        <div>
          <div className="group-head"><h2>Series memory</h2><span className="count muted">{series.memory.rules.length} standing rules for the next episode, learned from the notes on {series.memory.fromEpisodes.join(" and ")}</span></div>
          <ul className="rules">
            {series.memory.rules.map((r, i) => (
              <li key={i}>
                <span>{r.who ? <b>{r.who}: </b> : null}{r.rule}</span>
                <span className="src">From the note: {r.source}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteId, setDecision, useDecisions, type Decision } from "@/lib/decisions";
import { CATEGORY_LABEL, tc } from "@/lib/format";
import type { AINote, CarryItem, Episode, Fixed, FixedRow, RealNote, Series } from "@/lib/catalog";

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
  const fixed = version.fixed ?? null;

  const marks: Mark[] = useMemo(() => {
    if (tab === "real") return real.map((n, i) => ({ time: n.time, key: `r${i}`, sev: n.sev }));
    if (tab === "carry" && fixed) return fixed.ledger.map((r, i) => ({ time: r.at ?? -1, key: `c${i}` })).filter((m) => m.time >= 0).sort((a, b) => a.time - b.time);
    if (tab === "carry" && carry) return carry.items.filter((c) => c.newTime != null).map((c) => ({ time: c.newTime!, key: `c${c.i}` }));
    if (tab === "compare") return [...real.map((n, i) => ({ time: n.time, key: `r${i}` })), ...ai.map((n, i) => ({ time: n.time, key: `a${i}` }))].sort((a, b) => a.time - b.time);
    return ai.map((n, i) => ({ time: n.time, key: `a${i}`, sev: n.sev }));
  }, [tab, real, ai, carry, fixed]);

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
        const i = Number(activeKey.slice(1));
        const id = aiNoteId(episode.series, episode.episode, version.v, ai[i], i);
        setDecision(id, k === "y" ? "keep" : "dismiss");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [marks, seek, activeKey, episode.series, episode.episode, version.v, ai]);

  const edges = useMemo(() => [0, ...version.cuts, version.duration], [version.cuts, version.duration]);
  const shotIndex = useMemo(() => { let i = 0; while (i < version.cuts.length && version.cuts[i] <= now) i++; return i; }, [version.cuts, now]);
  const pct = (t: number) => `${(t / version.duration) * 100}%`;

  const stripRef = useRef<HTMLDivElement>(null);
  const scrub = (clientX: number) => {
    const r = stripRef.current?.getBoundingClientRect();
    if (r) seek(((clientX - r.left) / r.width) * version.duration);
  };

  const counts = { ai: ai.length, real: real.length, compare: version.matches.length, carry: fixed ? fixed.N : carry?.items.length ?? 0 };
  const from = fixed?.from ?? carry?.from;

  return (
    <main className="ws">
      <div className="ws-bar">
        <div className="ws-title">
          <h1>{episode.series}</h1>
          <p>{episode.episode}, cut v{version.v} of {last}</p>
          {(version.format || fixed) && (
            <p className="cut-facts">
              {version.format && <span data-s={version.format.status}>{version.format.status === "within" ? "Runtime within the brief" : `Runtime ${version.format.status} the brief`}: {version.format.text.replace(/^runtime /, "")}</span>}
              {fixed && <button type="button" className="linkish" onClick={() => setTab("carry")}>{fixed.headline}</button>}
            </p>
          )}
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
              ...(fixed || carry ? [["carry", `Fixed since v${from}`, counts.carry]] : []),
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
          {tab === "carry" && fixed && <FixedView fixed={fixed} version={version.v} seriesName={episode.series} episodeName={episode.episode} activeKey={activeKey} seek={seek} />}
          {tab === "carry" && !fixed && carry && <Carry carry={carry} activeKey={activeKey} seek={seek} />}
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
        {tab === "carry" && (fixed || carry) && (
          <div className="tl-row">
            <span className="label">From v{from}</span>
            <div className="lane">
              {marks.map((m) => (
                <button key={m.key} type="button" className="tick" style={{ left: pct(m.time) }} data-active={activeKey === m.key} onClick={() => seek(m.time)} aria-label={`Note from v${from} now at ${tc(m.time)}`} />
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

const CHECK_TEXT: Record<string, string> = { confirmed: "Seen on the clip", unconfirmed: "Not confirmed on the clip", rejected: "Clip check disagrees", unchecked: "" };
const GRADE_TEXT: Record<string, string> = {
  "real-missed": "Real issue the strategists did not write down",
  "caught-elsewhere": "Strategists raised it at another moment",
  "true-minor": "True, minor",
  "wrong-fact": "Wrong fact (character, line or bible)",
  "off-brief": "Off brief: against the strategists' direction",
  duplicate: "Repeats an earlier AI note",
  mislocated: "Right issue, wrong moment",
  "not-in-cut": "Not in the cut",
  ungraded: "Could not be graded",
};
const COST_TEXT: Record<string, string> = { edit: "edit only", revoice: "needs a re-voice", regenerate: "needs a regenerated shot" };
const NOISE = new Set(["wrong-fact", "off-brief", "duplicate", "not-in-cut"]);
type View = "top10" | "top20" | "all";
// stable id when the note has one (survives re-ordering); index id for older runs
export const aiNoteId = (series: string, episode: string, v: number, n: AINote, i: number) => (n.id ? `${series}|${episode}|v${v}|${n.id}` : noteId(series, episode, v, i));

function AIList({ seriesName, episodeName, version, ai, summary, model, real, matchByA, activeKey, seek }: { seriesName: string; episodeName: string; version: number; ai: AINote[]; summary?: string; model?: string; real: RealNote[]; matchByA: Map<number, number>; activeKey: string | null; seek: (t: number) => void }) {
  const decisions = useDecisions();
  const [hideDismissed, setHideDismissed] = useState(false);
  const [view, setView] = useState<View>(ai.length > 14 ? "top10" : "all");
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  if (!ai.length)
    return (
      <div className="empty">
        <p>No AI review for cut v{version} yet.</p>
        <p className="small muted">Reviews are generated offline with <code>node scripts/review.ts</code>, then exported into this build.</p>
      </div>
    );
  const id = (i: number) => aiNoteId(seriesName, episodeName, version, ai[i], i);
  const dec = (i: number): Decision | undefined => decisions[id(i)];
  const kept = ai.filter((_, i) => dec(i) === "keep").length;
  const dismissed = ai.filter((_, i) => dec(i) === "dismiss").length;
  const left = ai.length - kept - dismissed;
  const title = `${seriesName}, ${episodeName}, cut v${version}`;
  // Top views: the highest-ranked notes that no check argues against, shown in time order
  const doubtful = (n: AINote) => n.check?.status === "rejected" || (n.grade ? NOISE.has(n.grade.verdict) : false);
  const ranked = ai.map((n, i) => ({ n, i })).filter(({ n }) => !doubtful(n)).sort((x, y) => (y.n.rank ?? 0) - (x.n.rank ?? 0));
  const limit = view === "top10" ? 10 : view === "top20" ? 20 : Infinity;
  const shown = view === "all" ? ai.map((n, i) => ({ n, i })) : ranked.slice(0, limit).sort((x, y) => x.n.time - y.n.time);
  const hiddenDoubtful = ai.length - ranked.length;

  const copy = async () => {
    const lines = shown.filter(({ i }) => dec(i) !== "dismiss").map(({ n }) =>
      `${tc(n.time)}  ${n.sev ? `[${SEV_TEXT[n.sev]}] ` : ""}${n.text}${n.fix ? `\n        Fix${n.fixV2 ? ` (${COST_TEXT[n.fixV2.cost] ?? n.fixV2.cost})` : ""}: ${n.fix}` : ""}`);
    try {
      await navigator.clipboard.writeText(`${title}: AI notes\n\n${lines.join("\n\n")}\n`);
      setCopied("done");
    } catch { setCopied("failed"); }
    window.setTimeout(() => setCopied("idle"), 2500);
  };
  const download = () => {
    const head = ["series", "episode", "cut", "time", "seconds", "severity", "kinds", "note", "fix", "fix_cost", "clip_check", "model_grade", "decision", "strategist_match"];
    const rows = ai.map((n, i) => {
      const h = matchByA.get(i);
      return [seriesName, episodeName, `v${version}`, tc(n.time), n.time.toFixed(1), n.sev ? SEV_TEXT[n.sev] : "", (n.cats ?? []).map((c) => CATEGORY_LABEL[c] ?? c).join("; "), n.text, n.fix ?? "", n.fixV2?.cost ?? "", n.check?.status ?? "", n.grade?.verdict ?? (h != null ? "matches a strategist note" : ""), dec(i) ?? "", h != null && real[h] ? real[h].text : ""];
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
        <div className="seg" role="group" aria-label="How many notes">
          {(["top10", "top20", "all"] as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{v === "top10" ? "Top 10" : v === "top20" ? "Top 20" : `All ${ai.length}`}</button>
          ))}
        </div>
        <div className="actions">
          {dismissed > 0 && (
            <button type="button" className="btn btn--quiet" aria-pressed={hideDismissed} onClick={() => setHideDismissed((x) => !x)}>
              {hideDismissed ? "Show dismissed" : "Hide dismissed"}
            </button>
          )}
          <button type="button" className="btn btn--quiet" onClick={copy}>{copied === "done" ? "Copied" : copied === "failed" ? "Copy failed" : view === "all" ? "Copy notes" : "Copy these notes"}</button>
          <button type="button" className="btn btn--quiet" onClick={download}>Download CSV</button>
        </div>
        <p className="tally" aria-live="polite">
          {view !== "all" && hiddenDoubtful > 0 ? `Ranked by severity, agreement between passes and the clip check. ${hiddenDoubtful} notes a check argues against are only in All. ` : ""}
          {left === ai.length ? `${ai.length} notes to go through.` : left === 0 ? `All ${ai.length} done: ${kept} kept, ${dismissed} dismissed.` : `${kept} kept, ${dismissed} dismissed, ${left} to go.`}
        </p>
      </div>
      {shown.map(({ n, i }) => {
        const h = matchByA.get(i);
        const d = dec(i);
        if (hideDismissed && d === "dismiss") return null;
        const voice = n.src === "audio" || n.cats?.includes("voice-audio");
        const check = n.check?.status && n.check.status !== "unchecked" ? n.check.status : null;
        const hasWhy = !!(n.evidence?.length || n.check?.why || n.grade);
        return (
          <article key={i} className="note" data-key={`a${i}`} data-active={activeKey === `a${i}`} data-decision={d} data-doubt={doubtful(n) || undefined}>
            <button type="button" className="at" onClick={() => seek(n.time)}>{tc(n.time)}</button>
            <div className="body">
              <p className="text">{n.text}</p>
              {n.fix && d !== "dismiss" && <p className="fix">{n.fixV2 && <span className="cost" data-cost={n.fixV2.cost}>{COST_TEXT[n.fixV2.cost] ?? n.fixV2.cost}</span>}{n.fix}</p>}
              <div className="note-foot">
                <Meta cats={n.cats} sev={n.sev} extra={[n.shot ? `shot ${n.shot}` : "", voice && n.speaker ? `${n.speaker} speaking` : "", n.src === "audio" ? "from the audio pass" : ""].filter(Boolean).join(" · ") || undefined} />
                <div className="decide" role="group" aria-label={`Note at ${tc(n.time)}`}>
                  <button type="button" aria-pressed={d === "keep"} onClick={() => setDecision(id(i), d === "keep" ? null : "keep")}>{d === "keep" ? "Kept" : "Keep"}</button>
                  <button type="button" aria-pressed={d === "dismiss"} onClick={() => setDecision(id(i), d === "dismiss" ? null : "dismiss")}>{d === "dismiss" ? "Dismissed" : "Dismiss"}</button>
                </div>
              </div>
              {(check || h != null || n.grade) && d !== "dismiss" && (
                <div className="signals">
                  {h != null && <span data-s="match">Strategists wrote this too</span>}
                  {check && <span data-s={check}>{CHECK_TEXT[check]}</span>}
                  {n.grade && <span data-s={NOISE.has(n.grade.verdict) ? "noise" : "useful"}>{GRADE_TEXT[n.grade.verdict] ?? n.grade.verdict}</span>}
                </div>
              )}
              {hasWhy && d !== "dismiss" && (
                <details className="why">
                  <summary>What the checks saw</summary>
                  <ul>
                    {n.evidence?.map((e, k) => <li key={k}><span className="muted">{e.kind === "measure" ? "Measured" : e.kind === "line" ? "Line" : "Frame"}{e.at != null ? ` at ${tc(e.at)}` : ""}: </span>{e.ref.startsWith("#") ? `shot ${e.ref.slice(1)}` : e.ref}</li>)}
                    {n.check?.why && <li><span className="muted">Clip check: </span>{n.check.why}</li>}
                    {n.grade?.seen && <li><span className="muted">Grader saw: </span>{n.grade.seen}</li>}
                  </ul>
                  <p className="small muted">Model checks, not a person. Notes the strategists also wrote are graded by the match instead.</p>
                </details>
              )}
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

const FIX_STATE: Record<FixedRow["state"], string> = { fixed: "Fixed", cut: "Cut from the episode", changed: "Changed, your call", open: "Still there", unknown: "Not found" };
const FIX_ORDER: FixedRow["state"][] = ["open", "changed", "fixed", "cut", "unknown"];

function FixedView({ fixed, version, seriesName, episodeName, activeKey, seek }: { fixed: Fixed; version: number; seriesName: string; episodeName: string; activeKey: string | null; seek: (t: number) => void }) {
  const decisions = useDecisions();
  const c = fixed.counts;
  const parts = [
    { k: "fixed", n: c.fixed + c.cutSatisfying, label: "fixed" },
    { k: "changed", n: c.changed, label: "changed, your call" },
    { k: "open", n: c.open, label: "still there" },
    { k: "unknown", n: c.unknown + (c.cut - c.cutSatisfying), label: "cut or not found" },
  ].filter((p) => p.n > 0);
  const total = parts.reduce((t, p) => t + p.n, 0) || 1;
  const rows = fixed.ledger.map((r, i) => ({ r, i }));
  const fid = (i: number) => `fx|${seriesName}|${episodeName}|v${version}|${i}`;
  return (
    <>
      <div className="summary">
        <span className="label">Notes from v{fixed.from}, re-checked on v{version}</span>
        {fixed.headline}.
        <div className="bar" role="img" aria-label={parts.map((p) => `${p.n} ${p.label}`).join(", ")}>
          {parts.map((p) => <span key={p.k} data-s={p.k} style={{ flexGrow: p.n }} title={`${p.n} ${p.label}`} />)}
        </div>
        <span className="label">{fixed.range}. {Math.round(fixed.coverage * 100)}% of v{fixed.from}&apos;s footage is reused in v{version}{fixed.confidence !== "normal" ? `, ${fixed.confidence}` : ""}. {Math.round(fixed.measuredShare * 100)}% of states are measured (lines, shot lengths, pauses, levels); the rest come from a clip check or need your eye.</span>
      </div>
      {FIX_ORDER.map((st) => {
        const list = rows.filter(({ r }) => r.state === st).sort((x, y) => (x.r.at ?? 1e9) - (y.r.at ?? 1e9));
        if (!list.length) return null;
        return (
          <div key={st}>
            <div className="group-head"><h2 className="status" data-s={st}>{FIX_STATE[st]}</h2><span className="count muted">{list.length}</span></div>
            {list.map(({ r, i }) => {
              const d = decisions[fid(i)];
              return (
                <article key={i} className="note" data-key={`c${i}`} data-active={activeKey === `c${i}`}>
                  {r.at != null ? <button type="button" className="at" onClick={() => seek(r.at!)}>{tc(r.at)}</button> : <span className="at" aria-label="No longer in this cut">gone</span>}
                  <div className="body">
                    <p className="text"><span className="muted">v{r.from} at {tc(r.time)}: </span>{r.text}</p>
                    <p className="evidence">{r.evidence}</p>
                    <div className="note-foot">
                      <div className="meta"><span>{r.kind === "measured" ? "measured" : r.kind === "clip" ? "clip check" : r.kind === "none" ? "needs your eye" : r.kind}</span><span>{r.test.replace(/[:+]/g, " ").replace(/-/g, " ")}</span></div>
                      {(st === "changed" || st === "open" || st === "fixed") && (
                        <div className="decide" role="group" aria-label="Your call">
                          <button type="button" aria-pressed={d === "keep"} onClick={() => setDecision(fid(i), d === "keep" ? null : "keep")}>{d === "keep" ? "Marked fixed" : "Fixed"}</button>
                          <button type="button" aria-pressed={d === "dismiss"} onClick={() => setDecision(fid(i), d === "dismiss" ? null : "dismiss")}>{d === "dismiss" ? "Marked open" : "Still open"}</button>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        );
      })}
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
      {series.castAudit && <CastAudit audit={series.castAudit} />}
      {series.canon && (
        <div>
          <div className="group-head"><h2>Bible check</h2><span className="count muted">{series.canon.rules.length} rules compiled from the series bible, each with its source line</span></div>
          {series.canon.conflicts.length ? (
            <ul className="rules">
              {series.canon.conflicts.map((c, i) => (
                <li key={i}>
                  <span><b>{c.who === "strategist" ? "Strategist note" : "AI note"}{c.episode ? `, ${c.episode} v${c.v} at ${c.at}` : ""}: </b>{c.text}</span>
                  <span className="src">Bible: “{c.quote}” {c.who === "strategist" ? "The note may be a deliberate change of direction: your call." : "The AI enforced or broke the bible against the strategists' direction."}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">No note on these episodes conflicts with the bible.</p>}
        </div>
      )}
    </div>
  );
}

const ISSUE_TEXT: Record<string, string> = { "no-sheet": "No reference sheet", "no-bible-entry": "Sheet but no bible entry", "name-mismatch": "Name differs between files", "bible-conflict": "Sheet contradicts the bible", "unused-sheet": "Sheet not linked to anyone", "low-res": "Low resolution", faceless: "No usable face", "multi-person": "Several people, no labels" };

function CastAudit({ audit }: { audit: NonNullable<Series["castAudit"]> }) {
  const withIssues = audit.filter((c) => c.issues.length);
  const n = audit.reduce((t, c) => t + c.issues.length, 0);
  return (
    <div>
      <div className="group-head"><h2>Cast folder</h2><span className="count muted">{n} problems across {withIssues.length} of {audit.length} characters, each checked by eye</span></div>
      <ul className="rules">
        {withIssues.map((c) => (
          <li key={c.name}>
            <span><b>{c.name}</b>{!c.inBible ? " (not in the bible)" : ""}{c.aliases.length ? <span className="muted">, written in notes as {c.aliases.map((a) => `“${a}”`).join(", ")}</span> : null}</span>
            {c.issues.map((i, k) => <span key={k} className="src">{ISSUE_TEXT[i.kind] ?? i.kind.replace(/-/g, " ")}: {i.detail}</span>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

"use client";
// The result: player, a timeline of the whole episode, and the notes grouped by shot. The highlighted note
// follows playback; a click on a note or a shot seeks. Shot thumbnails and evidence frames are drawn in the
// browser from the video the player already has.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Note, ReviewResult } from "@/review/schema";
import { backing, CATS, clock, count, download, leftOut, money, smallerNotes, passCost, passLabel, secs, startHere, tc, toCsv, when } from "@/lib/review-ui";

type Shot = { n: number; start: number; end: number };

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const stacked = () => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;

export function ResultView({ result, src, fresh = false, current = null, onFile }: { result: ReviewResult; src: string | null; fresh?: boolean; current?: string | null; onFile: (u: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLElement>(null);
  const hold = useRef<number | null>(null); // after a click: the note's time, until playback reaches it
  const scrolledAt = useRef(0); // the reader's own scrolling pauses the follow for a few seconds
  const virt = useRef<number | null>(null); // the list's scroll position with its fraction, so slow glides do not stall on whole pixels

  const [active, setActive] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [shotNow, setShotNow] = useState(0);
  const [cat, setCat] = useState<string | null>(null);
  const [critOnly, setCritOnly] = useState(false);
  const [follow, setFollow] = useState(true);
  const [mediaOk, setMediaOk] = useState(true);
  const [ready, setReady] = useState(false);
  const playable = src && mediaOk ? src : null;
  const stored = !!playable && playable.startsWith("/api/media/");

  const d = result.file.duration || 1;
  const name = result.name || "Episode review";
  const shots = useMemo<Shot[]>(() => {
    const cuts = [0, ...result.signals.shots.filter((c) => c > 0 && c < d), d];
    return cuts.slice(0, -1).map((start, i) => ({ n: i + 1, start, end: cuts[i + 1] }));
  }, [result.signals.shots, d]);
  const shotAt = useCallback((t: number) => { let i = 0; while (i < shots.length - 1 && shots[i + 1].start <= t + 0.05) i++; return i; }, [shots]);

  const notes = useMemo(() => result.notes.filter((n) => (!cat || n.category === cat) && (!critOnly || n.severity === "critical")), [result.notes, cat, critOnly]);
  const groups = useMemo(() => {
    const by = new Map<number, Note[]>();
    for (const n of notes) { const i = shotAt(n.t); by.set(i, [...(by.get(i) ?? []), n]); }
    return [...by].sort((a, b) => a[0] - b[0]).map(([i, list]) => ({ shot: shots[i], notes: list }));
  }, [notes, shots, shotAt]);
  const crit = result.notes.filter((n) => n.severity === "critical").length;
  const start = useMemo(() => startHere(result.notes), [result.notes]);
  const left = useMemo(() => leftOut(result.more), [result.more]);
  const smaller = useMemo(() => smallerNotes(result.more), [result.more]);
  const edited = result.edit?.ok === true;
  const unfinished = result.partial.filter((p) => p !== "edit" && p !== "check"); // the editor and the check have their own lines
  const thumbs = useShotThumbs(playable, useMemo(() => [...new Set(result.notes.map((n) => shotAt(n.t)))].map((i) => shots[i]), [result.notes, shots, shotAt]));

  useEffect(() => { document.title = `${name} · Cut review`; if (fresh) title.current?.focus(); }, [name, fresh]);

  // One place moves everything that follows the video: the playhead, the time readout, the highlighted note.
  const sync = useCallback(() => {
    const v = video.current;
    if (!v) return;
    const t = v.currentTime;
    if (playhead.current) playhead.current.style.left = `${(t / d) * 100}%`;
    if (readout.current) readout.current.textContent = `${tc(t)} / ${clock(d)}`;
    slider.current?.setAttribute("aria-valuenow", t.toFixed(1));
    slider.current?.setAttribute("aria-valuetext", `${tc(t)}, shot ${shotAt(t) + 1} of ${shots.length}`);
    setShotNow(shotAt(t));
    if (hold.current !== null) {
      if (t >= hold.current - 0.15 || t < hold.current - 1.6) hold.current = null;
      else return;
    }
    let cur: Note | null = null;
    for (const n of notes) { if (n.t <= t + 0.15) cur = n; else break; }
    setActive(cur ? cur.id : null);
  }, [d, notes, shots.length, shotAt]);

  // Follow: the list glides with the video. The note being played rests a quarter of the way down; in the last
  // second before the next note the list eases over to it, so nothing jumps. The reader's own scrolling wins.
  const glide = useCallback((dt: number) => {
    const v = video.current;
    if (!v || !follow || !notes.length || reducedMotion()) return;
    if (Date.now() - scrolledAt.current < 4000) { virt.current = null; return; }
    const t = hold.current !== null ? Math.max(hold.current, v.currentTime) : v.currentTime;
    let i = -1;
    for (let k = 0; k < notes.length && notes[k].t <= t + 0.15; k++) i = k;
    const next = notes[i + 1];
    const a = i >= 0 ? document.getElementById(notes[i].id) : null;
    const b = next ? document.getElementById(next.id) : null;
    const st = stacked(), box = scroller.current;
    if ((!a && !b) || (!st && !box)) return;
    const top = st ? player.current?.getBoundingClientRect().bottom ?? 0 : box!.getBoundingClientRect().top;
    const h = st ? window.innerHeight - top : box!.clientHeight;
    const ya = (a ?? b)!.getBoundingClientRect().top, yb = (b ?? a)!.getBoundingClientRect().top;
    let f = a ? 0 : 1;
    if (a && next && b) {
      const w = Math.min(next.t - notes[i].t, 1.2);
      const x = w > 0.01 ? Math.max(0, Math.min(1, (t - (next.t - w)) / w)) : 1;
      f = x * x * (3 - 2 * x);
    }
    const off = ya + (yb - ya) * f - (top + h * (st ? 0.06 : 0.25));
    const cur = st ? window.scrollY : box!.scrollTop;
    if (virt.current === null || Math.abs(virt.current - cur) > 2) virt.current = cur;
    virt.current += off * (1 - Math.exp(-dt / 0.28));
    if (st) window.scrollTo({ top: virt.current, behavior: "instant" }); else box!.scrollTop = virt.current;
  }, [follow, notes]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let raf = 0, last = 0, settle = 0;
    const loop = (now: number) => {
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
      last = now;
      sync(); glide(dt);
      if (!v.paused || now < settle) raf = requestAnimationFrame(loop); else { raf = 0; last = 0; }
    };
    const start = () => { if (!raf) raf = requestAnimationFrame(loop); };
    // after a seek while paused the list still needs a moment to glide to the new place
    const seeked = () => { sync(); settle = performance.now() + 900; start(); };
    v.addEventListener("play", start); v.addEventListener("pause", sync); v.addEventListener("seeked", seeked); v.addEventListener("timeupdate", sync);
    if (!v.paused) start();
    return () => { cancelAnimationFrame(raf); v.removeEventListener("play", start); v.removeEventListener("pause", sync); v.removeEventListener("seeked", seeked); v.removeEventListener("timeupdate", sync); };
  }, [sync, glide, playable]);

  // With reduced motion there is no glide: the note being played is brought into view only when it has left it.
  useEffect(() => {
    if (!reducedMotion() || !follow || !active || !video.current || video.current.paused) return;
    if (Date.now() - scrolledAt.current < 4000) return;
    document.getElementById(active)?.scrollIntoView({ block: "nearest" });
  }, [active, follow]);
  useEffect(() => {
    const mark = () => { scrolledAt.current = Date.now(); };
    const box = scroller.current;
    const el: HTMLElement | Window = stacked() ? window : box ?? window;
    const bar = (e: Event) => { if (e.target === box) mark(); }; // a press on the scrollbar itself
    el.addEventListener("wheel", mark, { passive: true }); el.addEventListener("touchmove", mark, { passive: true }); box?.addEventListener("pointerdown", bar);
    return () => { el.removeEventListener("wheel", mark); el.removeEventListener("touchmove", mark); box?.removeEventListener("pointerdown", bar); };
  }, []);

  const seekTo = useCallback((t: number, play = false) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(d - 0.05, t));
    if (play) v.play().catch(() => {});
  }, [d]);
  // `at` is one of the note's later moments ("Also at"); the note's own time by default
  const pick = useCallback((n: Note, at = n.t) => {
    setActive(n.id); setPicked(n.id);
    hold.current = at;
    scrolledAt.current = 0;
    seekTo(at - 1, true); // a strategist needs the lead-in to see a cut or a jump
  }, [seekTo]);

  // from the "Start here" shortlist: play the moment and bring the full note into view
  const jump = useCallback((n: Note) => {
    pick(n);
    if (!follow || reducedMotion()) document.getElementById(n.id)?.scrollIntoView({ block: stacked() ? "start" : "center" });
  }, [pick, follow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest("input, textarea, select, dialog, video, [role=slider]")) return;
      const k = e.key.toLowerCase();
      if (k === "n" || k === "p") {
        const i = notes.findIndex((n) => n.id === active);
        const next = k === "n" ? notes[Math.min(notes.length - 1, i + 1)] : notes[Math.max(0, i - 1)];
        if (next) { pick(next); if (!follow || reducedMotion()) document.getElementById(next.id)?.scrollIntoView({ block: stacked() ? "start" : "center" }); }
      } else if (k === "f") setFollow((f) => !f);
      else if (k === "c") setCritOnly((c) => !c);
      else if (k === " " && !el.closest("button, a, summary")) { e.preventDefault(); const v = video.current; if (v?.paused) v.play().catch(() => {}); else v?.pause(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notes, active, pick, follow]);

  const modelsFailed = result.views.length === 0 || result.views.every((v) => !v.ok);
  const exportName = `review-${result.id.slice(0, 8)}`;
  return (
    <main className="rv-result">
      <header className="rv-head rv-enter">
        <div className="rv-title">
          <h1 ref={title} tabIndex={-1}>{name}</h1>
          <p className="rv-facts">
            <span>{clock(d)}</span><span>{count(shots.length, "shot")}</span><span>{count(result.notes.length, "note")}{smaller.length ? ` and ${smaller.length} smaller` : ""}{edited ? `, edited from ${result.edit!.candidates}` : ""}</span>
            {result.check?.ok && <span>{result.check.contradicted ? `${result.check.contradicted} removed by a second look` : "confirmed by a second look"}</span>}<span>{crit} critical</span>
            {when(result.createdAt) && <span>reviewed {when(result.createdAt)}</span>}
            {result.check && !result.check.ok && <span className="rv-partial">the second look did not finish, so the notes are unchecked</span>}
            {result.edit && !result.edit.ok && <span className="rv-partial">the editor did not finish, so this is the unedited list</span>}
            {unfinished.length > 0 && <span className="rv-partial">incomplete: {unfinished.map(passLabel).join(", ")} did not finish</span>}
          </p>
          {current && result.version !== current && (
            <p className="rv-old">Made by an earlier version of the reviewer ({result.version}). {/* a full page load, so the stored copy of this page is not kept and shown again after the new review */}
            <a href={`/?again=${result.id}`}>Review it again</a> with the current one; it takes a few minutes.</p>
          )}
        </div>
        <div className="rv-actions">
          <button className="btn btn--quiet" onClick={() => download(`${exportName}.csv`, toCsv(result.notes, smaller), "text/csv")}>Export CSV</button>
          <button className="btn btn--quiet" onClick={() => download(`${exportName}.json`, JSON.stringify([...result.notes, ...smaller].map((n) => ({ timecode: n.timecode, category: n.category, severity: n.severity, description: n.text, ...(n.fix ? { fix: n.fix } : {}), ...(n.also?.length ? { alsoAt: n.also.map((a) => a.timecode) } : {}), ...(start.includes(n) ? { startHere: true } : {}), ...(smaller.length ? { list: n.left === "smaller" ? "smaller" : "review" } : {}) })), null, 2), "application/json")}>Export JSON</button>
          <DeleteReview id={result.id} name={name} />
          <Link className="btn" href="/">Review another</Link>
        </div>
      </header>

      <Timeline result={result} shots={shots} shotNow={shotNow} notes={notes} active={active} playhead={playhead} slider={slider}
        onSeek={(t) => seekTo(t)} onPick={pick} />

      <div className="rv-grid">
        <section ref={player} className="rv-player rv-enter" style={{ "--i": 2 } as React.CSSProperties} aria-label="Player">
          {playable ? (
            <div className="rv-screen" data-wait={!ready}>
              <video ref={video} src={playable} poster={stored ? `/api/thumb/${result.id}` : undefined} controls playsInline preload="auto" aria-label="Episode"
                onLoadedData={() => setReady(true)} onError={() => setMediaOk(false)} />
              {!ready && <p className="rv-wait" role="status">Loading the video</p>}
            </div>
          ) : (
            <label className="rv-reopen">
              <span className="row-title">Open the episode file</span>
              <span className="small muted">The playback copy of this review is gone. Choose the same file to play it next to the notes; it stays on your computer.</span>
              <input type="file" accept="video/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) { onFile(URL.createObjectURL(f)); setMediaOk(true); } }} />
            </label>
          )}
          <div className="rv-transport">
            <span className="rv-time" ref={readout}>{tc(0)} / {clock(d)}</span>
            <button className="btn btn--quiet" aria-pressed={follow} onClick={() => setFollow(!follow)}>Follow playback</button>
            <p className="rv-keys small muted"><kbd>N</kbd> <kbd>P</kbd> next and previous note · <kbd>Space</kbd> play · <kbd>C</kbd> critical only · <kbd>F</kbd> follow</p>
          </div>
        </section>

        <section className="rv-notes rv-enter" style={{ "--i": 3 } as React.CSSProperties} aria-label="Notes">
          <div className="rv-filters" role="group" aria-label="Filter notes">
            <div className="seg">
              <button aria-pressed={!critOnly} onClick={() => setCritOnly(false)}>All {result.notes.length}</button>
              <button aria-pressed={critOnly} onClick={() => setCritOnly(true)}>Critical {crit}</button>
            </div>
            <div className="rv-cats" role="group" aria-label="Category">
              {CATS.map((c) => {
                const k = result.notes.filter((n) => n.category === c).length;
                return k ? <button key={c} className="btn btn--quiet" aria-pressed={cat === c} onClick={() => setCat(cat === c ? null : c)}>{c} <span className="rv-n">{k}</span></button> : null;
              })}
            </div>
          </div>
          <div className="rv-scroll" ref={scroller}>
            {start.length > 0 && !cat && !critOnly && (
              <section className="rv-start" aria-labelledby="rv-start-h">
                <h2 id="rv-start-h">Start here</h2>
                <p className="small muted">The {start.length} notes most likely to match what a strategist would write: story and clarity first, critical ones before the rest. All {result.notes.length} notes follow, in the order of the video.</p>
                <ol className="rv-list">
                  {start.map((n) => (
                    <li key={n.id} className="rv-start-row">
                      <button className="rv-at" onClick={() => jump(n)} aria-label={`Play from ${n.timecode} and show the note`}>{n.timecode}</button>
                      <p className="rv-text">{n.severity === "critical" && <span className="rv-crit">Critical</span>} {n.text}</p>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {groups.map((g) => (
              <section key={g.shot.n} className="rv-shot" data-now={shotNow === g.shot.n - 1} aria-label={`Shot ${g.shot.n}`}>
                <button className="rv-shot-rail" onClick={() => seekTo(g.shot.start, true)} aria-label={`Play shot ${g.shot.n} from ${tc(g.shot.start)}`}>
                  {thumbs[g.shot.n] ? <img src={thumbs[g.shot.n]} alt="" width={54} height={96} /> : <span className="rv-shot-blank" aria-hidden="true" />}
                  <span className="rv-shot-n">Shot {g.shot.n}</span>
                  <span className="rv-shot-t">{tc(g.shot.start)}–{tc(g.shot.end)}</span>
                </button>
                <ol className="rv-list">
                  {g.notes.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} evidence={picked === n.id ? playable : null} onPick={pick} />)}
                </ol>
              </section>
            ))}
            {!notes.length && (result.notes.length ? (
              <div className="rv-empty"><p>No notes match this filter.</p><button className="btn btn--quiet" onClick={() => { setCat(null); setCritOnly(false); }}>Show all {result.notes.length} notes</button></div>
            ) : modelsFailed ? (
              <p className="rv-error" role="alert">The model passes did not run ({result.views.find((v) => !v.ok)?.error ?? "no model key is configured"}), so there is no review. Upload the file again to retry; the measurements are listed below.</p>
            ) : (
              <div className="rv-empty"><p>No problems found in this cut.</p></div>
            ))}
            {smaller.length > 0 && (
              <details className="rv-more">
                <summary>{count(smaller.length, "smaller note")}</summary>
                <p className="small muted">Also in the video and fixable in one shot or one line, but not what the editor would send first. In the export they are marked as smaller.</p>
                <ol className="rv-list">{smaller.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} evidence={picked === n.id ? playable : null} onPick={pick} />)}</ol>
              </details>
            )}
            {left.dropped > 0 && (
              <details className="rv-more">
                <summary>{count(left.dropped, "candidate note")} left out</summary>
                <p className="small muted">What the passes wrote and the editor did not put in the review, by reason. Kept here so nothing is hidden; not in the export.</p>
                {left.groups.map((g) => (
                  <section key={g.key} className="rv-left" aria-label={g.title}>
                    <h3>{g.title}</h3>
                    <p className="small muted">{g.note}</p>
                    <ol className="rv-list">{g.notes.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} evidence={picked === n.id ? playable : null} onPick={pick} />)}</ol>
                  </section>
                ))}
              </details>
            )}
            {left.old.length > 0 && (
              <details className="rv-more">
                <summary>{count(left.old.length, "more finding")}, not part of the review</summary>
                <p className="small muted">Measurements and character changes no pass confirmed, and lower-confidence notes. They are left out of the review and the export.</p>
                <ol className="rv-list">{left.old.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} evidence={picked === n.id ? playable : null} onPick={pick} />)}</ol>
              </details>
            )}
            <Receipt result={result} />
          </div>
        </section>
      </div>
    </main>
  );
}

function NoteRow({ n, active, evidence, onPick }: { n: Note; active: boolean; evidence: string | null; onPick: (n: Note, at?: number) => void }) {
  const back = backing(n);
  return (
    <li id={n.id} className="rv-note" data-active={active} data-sev={n.severity} aria-current={active ? "true" : undefined}>
      <button className="rv-at" onClick={() => onPick(n)} aria-label={`Play from ${n.timecode}`}>{n.timecode}</button>
      <div className="rv-body">
        <p className="rv-meta">
          {n.severity === "critical" && <span className="rv-crit">Critical</span>}
          <span className="rv-cat">{n.category}</span>
          {back && <span className="rv-back">{back}</span>}
        </p>
        <p className="rv-text">{n.text}</p>
        {n.fix && n.left !== "contradicted" && <p className="rv-fix"><span>Fix</span>{n.fix}</p>}
        {n.left === "contradicted" && n.check && <p className="rv-fix"><span>Observer</span>{n.check}</p>}
        {n.also?.length ? (
          <p className="rv-also">
            <span>Also at</span>
            {n.also.map((a) => <button key={a.t} onClick={() => onPick(n, a.t)} aria-label={`Play from ${a.timecode}, the same problem`}>{a.timecode}</button>)}
          </p>
        ) : null}
        {evidence && n.evidence && <Evidence src={evidence} frames={n.evidence.frames} />}
      </div>
    </li>
  );
}

// The whole episode at a glance: shots as bands, loudness, silences, sudden changes inside shots, and one
// tick per note. A slider for the keyboard; a click near a tick opens that note.
function Timeline({ result, shots, shotNow, notes, active, playhead, slider, onSeek, onPick }: {
  result: ReviewResult; shots: Shot[]; shotNow: number; notes: Note[]; active: string | null;
  playhead: React.RefObject<HTMLDivElement | null>; slider: React.RefObject<HTMLDivElement | null>;
  onSeek: (t: number) => void; onPick: (n: Note) => void;
}) {
  const { signals: s, file } = result;
  const W = 1000, H = 56, d = file.duration || 1;
  const x = (t: number) => (t / d) * W;
  const y = (l: number) => H - 4 - ((Math.max(-60, Math.min(-10, l)) + 60) / 50) * (H - 10);
  const path = s.loudness.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.lufs).toFixed(1)}`).join(" ");
  const hover = useRef<HTMLDivElement>(null);
  const at = (e: React.MouseEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); return { t: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d, perPx: d / r.width }; };
  const near = (t: number, perPx: number) => { let best: Note | null = null; for (const n of notes) if (Math.abs(n.t - t) <= 5 * perPx && (!best || Math.abs(n.t - t) < Math.abs(best.t - t))) best = n; return best; };
  const step = (dir: 1 | -1, cur: number) => (dir > 0 ? notes.find((n) => n.t > cur + 0.2) : [...notes].reverse().find((n) => n.t < cur - 0.2));
  return (
    <div className="rv-tl rv-enter" style={{ "--i": 1 } as React.CSSProperties}>
      <div className="rv-tl-plot" ref={slider} role="slider" tabIndex={0} aria-label="Position in the episode" aria-orientation="horizontal"
        aria-valuemin={0} aria-valuemax={Number(d.toFixed(1))} aria-valuenow={0} aria-valuetext={`${tc(0)}, shot 1 of ${shots.length}`}
        onClick={(e) => { const { t, perPx } = at(e); const n = near(t, perPx); if (n) onPick(n); else onSeek(t); }}
        onMouseMove={(e) => { const { t, perPx } = at(e); const h = hover.current; if (!h) return; const n = near(t, perPx); h.style.left = `${(t / d) * 100}%`; h.dataset.on = "true"; h.dataset.side = t > d * 0.7 ? "left" : "right"; h.firstElementChild!.textContent = n ? `${n.timecode} · ${n.category}` : tc(t); }}
        onMouseLeave={() => { if (hover.current) hover.current.dataset.on = "false"; }}
        onKeyDown={(e) => {
          const cur = Number(e.currentTarget.getAttribute("aria-valuenow") ?? 0);
          const move: Record<string, number | undefined> = { ArrowLeft: cur - (e.shiftKey ? 5 : 1), ArrowRight: cur + (e.shiftKey ? 5 : 1), Home: 0, End: d, PageUp: step(-1, cur)?.t, PageDown: step(1, cur)?.t };
          if (e.key in move) { e.preventDefault(); const t = move[e.key]; if (t !== undefined) onSeek(t); }
        }}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {shots.map((c, i) => <rect key={c.n} className="rv-band" data-odd={i % 2 === 1} data-now={i === shotNow} x={x(c.start)} width={Math.max(0.5, x(c.end) - x(c.start))} y={0} height={H} />)}
          {s.silences.map((z, i) => <rect key={`s${i}`} className="rv-sil" x={x(z.start)} width={Math.max(1, x(z.end) - x(z.start))} y={0} height={H} />)}
          {s.glitchWindows.map((g, i) => <rect key={`g${i}`} className="rv-glitch" x={x(g.start)} width={Math.max(2, x(g.end) - x(g.start))} y={H - 3} height={3} />)}
          <path className="rv-loud" d={path} />
        </svg>
        <div className="rv-ticks" aria-hidden="true">
          {notes.flatMap((n) => [n.t, ...(n.also ?? []).map((a) => a.t)].map((t, k) => <i key={`${n.id}-${k}`} data-sev={n.severity} data-active={n.id === active} style={{ left: `${(t / d) * 100}%`, "--x": t / d } as React.CSSProperties} />))}
        </div>
        <div className="rv-hover" ref={hover} data-on="false" aria-hidden="true"><span /></div>
        <div className="rv-now" ref={playhead} aria-hidden="true" />
      </div>
      <p className="rv-tl-key small muted">
        <span data-k="shot">Shots</span><span data-k="loud">Loudness</span><span data-k="sil">Silence</span><span data-k="glitch">Sudden change inside a shot</span><span data-k="crit">Critical note</span><span data-k="minor">Minor note</span>
      </p>
    </div>
  );
}

// Thumbnails for the shots that have notes, drawn one after another from a second, hidden copy of the player.
function useShotThumbs(src: string | null, shots: Shot[]) {
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const key = shots.map((s) => s.n).join(",");
  useEffect(() => {
    if (!src || !shots.length) return;
    let off = false;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.playsInline = true; v.src = src;
    const run = async () => {
      await new Promise<void>((ok, no) => { v.onloadeddata = () => ok(); v.onerror = () => no(new Error("media")); });
      const c = document.createElement("canvas");
      c.width = 108; c.height = Math.round((108 * v.videoHeight) / Math.max(1, v.videoWidth));
      const ctx = c.getContext("2d");
      let batch: Record<number, string> = {};
      for (let i = 0; i < shots.length && !off; i++) {
        const s = shots[i];
        const t = Math.min(s.start + Math.min(0.5, (s.end - s.start) / 2), Math.max(0, v.duration - 0.05));
        await new Promise<void>((ok) => { const done = () => { v.removeEventListener("seeked", done); ok(); }; v.addEventListener("seeked", done); v.currentTime = t; setTimeout(done, 2000); });
        ctx?.drawImage(v, 0, 0, c.width, c.height);
        batch[s.n] = c.toDataURL("image/jpeg", 0.6);
        if (i % 6 === 5 || i === shots.length - 1) { const b = batch; batch = {}; if (!off) setThumbs((o) => ({ ...o, ...b })); }
      }
    };
    run().catch(() => {});
    return () => { off = true; v.removeAttribute("src"); v.load(); };
    // the list of shots is identified by its numbers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, key]);
  return thumbs;
}

// Frames drawn in the browser around a measured defect.
function Evidence({ src, frames }: { src: string; frames: number[] }) {
  const [imgs, setImgs] = useState<string[]>([]);
  useEffect(() => {
    let off = false;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.src = src;
    const grab = async () => {
      const out: string[] = [];
      for (const t of frames.slice(0, 3)) {
        await new Promise<void>((r) => { v.onseeked = () => r(); v.currentTime = t; });
        const c = document.createElement("canvas");
        c.width = 160; c.height = Math.round((160 * v.videoHeight) / Math.max(1, v.videoWidth));
        c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
        out.push(c.toDataURL("image/jpeg", 0.7));
      }
      if (!off) setImgs(out);
    };
    v.onloadeddata = () => { grab().catch(() => {}); };
    return () => { off = true; v.removeAttribute("src"); v.load(); };
  }, [src, frames]);
  if (!imgs.length) return null;
  return <div className="rv-evidence">{imgs.map((u, i) => <figure key={i}><img src={u} alt="" width={80} /><figcaption className="small muted">{tc(frames[i])}</figcaption></figure>)}</div>;
}

function DeleteReview({ id, name }: { id: string; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const remove = async () => {
    if (state === "busy") return;
    setState("busy");
    const r = await fetch(`/api/review/${id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) router.push("/reviews");
    else setState("failed");
  };
  return (
    <>
      <button className="btn btn--quiet" onClick={() => { setState("idle"); dialog.current?.showModal(); }}>Delete review</button>
      <dialog ref={dialog} className="rv-dialog" aria-labelledby="rv-del-title">
        <h2 id="rv-del-title">Delete the review of “{name}”?</h2>
        <p>The notes, the playback copy and the poster frame are removed from this workspace. This cannot be undone.</p>
        {state === "failed" && <p className="rv-error" role="alert">The review could not be deleted. Check your connection and try again.</p>}
        <div className="rv-dialog-actions">
          <button className="btn btn--quiet" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="btn btn--danger" onClick={remove} aria-disabled={state === "busy"}>{state === "busy" ? "Deleting" : "Delete review"}</button>
        </div>
      </dialog>
    </>
  );
}

function Receipt({ result }: { result: ReviewResult }) {
  return (
    <details className="rv-receipt">
      <summary>How this review was made</summary>
      <div className="table-scroll">
        <table className="sheet small">
          <thead><tr><th>Step</th><th className="num">Notes</th><th className="num">Time</th><th className="num">Cost</th></tr></thead>
          <tbody>
            <tr><td>Measured with ffmpeg: {count(result.counts.shots, "shot")}, {count(result.signals.silences.length, "silence")}, {count(result.counts.glitchWindows, "sudden change")}</td><td className="num">–</td><td className="num">–</td><td className="num">$0</td></tr>
            {result.views.map((v) => <tr key={v.name}><td>{passLabel(v.name)}{!v.ok && <span className="rv-partial"> did not finish: {v.error}</span>}</td><td className="num">{v.notes}</td><td className="num">{secs(v.ms)}</td><td className="num">{money(passCost(result.trace, v.name, v.costUsd))}</td></tr>)}
          </tbody>
          <tfoot><tr><td>Total: {count(result.trace.length, "model call")}, pipeline {result.version}</td><td className="num">{result.notes.length}</td><td className="num">{secs(result.ms)}</td><td className="num">{money(result.costUsd)}</td></tr></tfoot>
        </table>
      </div>
      <button className="btn btn--quiet" onClick={() => download(`trace-${result.id.slice(0, 8)}.json`, JSON.stringify(result.trace, null, 2), "application/json")}>Download the trace</button>
    </details>
  );
}

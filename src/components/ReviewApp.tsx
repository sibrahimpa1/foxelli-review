"use client";
// Upload -> streamed review -> inspect. The video plays from the user's own file (an object URL), so the
// result page never needs our copy; evidence frames are drawn in the browser from that same file.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { upload as blobUpload } from "@vercel/blob/client";
import type { Note, Progress, ReviewResult, ViewStatus } from "@/review/schema";

const MAX_MB = 400;
const MAX_MIN = 6;
type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "reviewing" } | { kind: "done" } | { kind: "error"; message: string };

const tc = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const money = (x: number) => `$${x.toFixed(x < 0.1 ? 3 : 2)}`;
const secs = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

type UploadMode = "direct" | "blob";
type Uploaded = { upload: string; id: string } | { blob: string };

// Vercel: straight to private Blob storage (multipart, resumable parts). Local: one streamed POST.
async function uploadFile(file: File, mode: UploadMode, onPct: (p: number) => void): Promise<Uploaded> {
  if (mode === "direct") return uploadDirect(file, onPct);
  const ext = (file.name.split(".").pop() ?? "mp4").toLowerCase();
  const safeExt = ["mp4", "mov", "m4v", "mkv", "webm"].includes(ext) ? ext : "mp4";
  const r = await blobUpload(`incoming/episode.${safeExt}`, file, {
    access: "private",
    handleUploadUrl: "/api/upload/blob",
    multipart: file.size > 20e6,
    contentType: file.type || "video/mp4",
    onUploadProgress: (e) => onPct(e.percentage / 100),
  });
  return { blob: r.pathname };
}

function uploadDirect(file: File, onPct: (p: number) => void): Promise<Uploaded> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/api/upload");
    x.upload.onprogress = (e) => e.lengthComputable && onPct(e.loaded / e.total);
    x.onload = () => {
      const j = JSON.parse(x.responseText || "{}");
      if (x.status === 200) resolve(j);
      else reject(new Error(j.error ?? `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new Error("Upload failed: network error"));
    x.send(file);
  });
}

function probeLocal(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.src = URL.createObjectURL(file);
    v.onloadedmetadata = () => { resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); URL.revokeObjectURL(v.src); };
    v.onerror = () => reject(new Error("This browser cannot read the file as video. Use MP4, MOV or WebM."));
  });
}

export function ReviewApp({ initial, uploadMode = "direct" }: { initial?: ReviewResult | null; uploadMode?: UploadMode }) {
  const [phase, setPhase] = useState<Phase>(initial ? { kind: "done" } : { kind: "idle" });
  const [stages, setStages] = useState<{ stage: string; detail?: string }[]>([]);
  const [views, setViews] = useState<ViewStatus[]>([]);
  const [result, setResult] = useState<ReviewResult | null>(initial ?? null);
  const [src, setSrc] = useState<string | null>(initial ? `/api/media/${initial.id}` : null);
  const [name, setName] = useState<string>("");
  const started = useRef(0);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (phase.kind !== "reviewing" && phase.kind !== "uploading") return;
    const i = setInterval(() => setElapsed(Date.now() - started.current), 500);
    return () => clearInterval(i);
  }, [phase.kind]);

  const start = useCallback(async (file: File) => {
    setStages([]); setViews([]); setResult(null); setName(file.name);
    try {
      if (file.size > MAX_MB * 1e6) throw new Error(`The file is ${Math.round(file.size / 1e6)} MB; the limit is ${MAX_MB} MB.`);
      const m = await probeLocal(file);
      if (m.duration > MAX_MIN * 60) throw new Error(`The video is ${Math.round(m.duration)} s long; the limit is ${MAX_MIN} minutes.`);
      setSrc((old) => { if (old?.startsWith("blob:")) URL.revokeObjectURL(old); return URL.createObjectURL(file); });
      started.current = Date.now();
      setPhase({ kind: "uploading", pct: 0 });
      const up = await uploadFile(file, uploadMode, (pct) => setPhase({ kind: "uploading", pct }));
      setPhase({ kind: "reviewing" });
      const res = await fetch("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(up) });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `Review failed (${res.status})`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const p = JSON.parse(line) as Progress;
          if (p.type === "stage") setStages((s) => [...s, { stage: p.stage, detail: p.detail }]);
          else if (p.type === "view") setViews((v) => [...v, p.view]);
          else if (p.type === "result") { setResult(p.result); setPhase({ kind: "done" }); history.replaceState(null, "", `/r/${p.result.id}`); }
          else if (p.type === "error") throw new Error(p.message);
        }
      }
    } catch (e) {
      setPhase({ kind: "error", message: (e as Error).message });
    }
  }, [uploadMode]);

  if (phase.kind === "done" && result) return <ResultView result={result} src={src} name={name} onNew={() => { setPhase({ kind: "idle" }); history.replaceState(null, "", "/"); }} onFile={setSrc} />;

  return (
    <main className="page rv">
      <div className="page-head">
        <h1>Review an episode</h1>
        <p className="lead muted">Upload a cut. The tool measures every shot and the soundtrack, watches the episode in parts, and returns timecoded notes with a category and a severity.</p>
      </div>
      {phase.kind === "idle" || phase.kind === "error" ? (
        <>
          <Drop onFile={start} />
          {phase.kind === "error" && <p className="rv-error" role="alert">{phase.message}</p>}
          <p className="small muted rv-terms">MP4, MOV, MKV or WebM, up to {MAX_MB} MB and {MAX_MIN} minutes. The file is deleted when the review ends; only the notes are kept, for 7 days.</p>
        </>
      ) : (
        <section className="rv-progress" aria-live="polite">
          <p className="row-title">{name} <span className="muted small">{secs(elapsed)}</span></p>
          <ol className="rv-stages">
            <li data-done={phase.kind !== "uploading"}>{phase.kind === "uploading" ? `Uploading, ${Math.round(phase.pct * 100)}%` : "Uploaded"}</li>
            {stages.map((s, i) => <li key={i} data-done="true">{s.detail ?? s.stage}</li>)}
            {views.map((v) => <li key={v.name} data-done="true" data-failed={!v.ok}>{v.ok ? `${v.name}: ${v.notes} notes, ${secs(v.ms)}` : `${v.name} failed: ${v.error}`}</li>)}
          </ol>
        </section>
      )}
    </main>
  );
}

function Drop({ onFile }: { onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className="rv-drop" data-over={over}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}>
      <input ref={input} type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mkv" className="visually-hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
      <span className="row-title">Drop an episode here</span>
      <span className="btn btn--primary">Choose a file</span>
    </label>
  );
}

const CATS = ["Character consistency", "Continuity", "Visual defects", "Audio", "Story", "Editing", "Performance"];

function ResultView({ result, src, name, onNew, onFile }: { result: ReviewResult; src: string | null; name: string; onNew: () => void; onFile: (u: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const [active, setActive] = useState<string | null>(null);
  const [cat, setCat] = useState<string | null>(null);
  const [sev, setSev] = useState<"critical" | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [mediaOk, setMediaOk] = useState(true);
  const notes = useMemo(() => result.notes.filter((n) => (!cat || n.category === cat) && (!sev || n.severity === sev)), [result.notes, cat, sev]);
  const d = result.file.duration;

  const seek = useCallback((n: Note) => {
    setActive(n.id);
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, n.t - 1); // a strategist needs the lead-in to see a cut or a jump
    v.play().catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      if (e.key !== "n" && e.key !== "p") return;
      const list = notes;
      const i = list.findIndex((n) => n.id === active);
      const next = e.key === "n" ? list[Math.min(list.length - 1, i + 1)] : list[Math.max(0, i - 1)];
      if (next) { seek(next); document.getElementById(next.id)?.scrollIntoView({ block: "nearest" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notes, active, seek]);

  const crit = result.notes.filter((n) => n.severity === "critical").length;
  const modelsFailed = result.views.length === 0 || result.views.every((v) => !v.ok);
  return (
    <main className="rv-result">
      <header className="rv-head">
        <div>
          <h1>{name || "Episode review"}</h1>
          <p className="small muted">
            {tc(d)} · {result.counts.shots} shots · {result.notes.length} notes ({crit} critical) · {money(result.costUsd)} · {secs(result.ms)}
            {result.partial.length > 0 && <span className="rv-partial"> · incomplete: {result.partial.join(", ")}</span>}
          </p>
        </div>
        <div className="rv-actions">
          <button className="btn btn--quiet" onClick={() => download(`review-${result.id.slice(0, 8)}.csv`, toCsv(result.notes), "text/csv")}>CSV</button>
          <button className="btn btn--quiet" onClick={() => download(`review-${result.id.slice(0, 8)}.json`, JSON.stringify(result.notes.map(({ timecode, category, severity, text }) => ({ timecode, category, severity, description: text })), null, 2), "application/json")}>JSON</button>
          <button className="btn" onClick={onNew}>New review</button>
        </div>
      </header>
      <div className="rv-grid">
        <section className="rv-player" aria-label="Player">
          {src && mediaOk ? (
            <video ref={video} src={src} controls playsInline preload="auto" onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onError={() => setMediaOk(false)} />
          ) : (
            <label className="rv-reopen">
              <span className="small muted">Open the same file to play it next to the notes. It stays on your computer.</span>
              <input type="file" accept="video/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) { onFile(URL.createObjectURL(f)); setMediaOk(true); } }} />
            </label>
          )}
          <SignalStrip result={result} now={now} active={active} onSeek={(t) => { if (video.current) video.current.currentTime = t; }} />
          <p className="small muted rv-keys"><kbd>N</kbd> next note · <kbd>P</kbd> previous · a note opens one second before its moment</p>
          <Receipt result={result} />
        </section>
        <section className="rv-notes" aria-label="Notes">
          <div className="rv-filters" role="group" aria-label="Filter notes">
            <button className="btn btn--quiet" aria-pressed={!cat && !sev} onClick={() => { setCat(null); setSev(null); }}>All {result.notes.length}</button>
            <button className="btn btn--quiet" aria-pressed={sev === "critical"} onClick={() => setSev(sev ? null : "critical")}>Critical {crit}</button>
            {CATS.map((c) => {
              const k = result.notes.filter((n) => n.category === c).length;
              return k ? <button key={c} className="btn btn--quiet" aria-pressed={cat === c} onClick={() => setCat(cat === c ? null : c)}>{c} {k}</button> : null;
            })}
          </div>
          <ol className="rv-list">
            {notes.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} src={mediaOk ? src : null} onSeek={seek} />)}
            {!notes.length && (result.notes.length || !modelsFailed
              ? <li className="muted small">No notes in this filter.</li>
              : <li className="rv-error small">The model views did not run ({result.views.find((v) => !v.ok)?.error ?? "not configured"}), so there is no review. The measurements are listed below.</li>)}
          </ol>
          {result.more.length > 0 && (
            <details className="rv-more" open={showMore} onToggle={(e) => setShowMore(e.currentTarget.open)}>
              <summary>{result.more.length} more findings, not part of the review</summary>
              <p className="small muted">Measurements no model view confirmed, notes over the one-per-5-seconds limit, and audio-only notes nothing else backed. Left out of the review and the export.</p>
              <ol className="rv-list">{result.more.map((n) => <NoteRow key={n.id} n={n} active={active === n.id} src={mediaOk ? src : null} onSeek={seek} />)}</ol>
            </details>
          )}
        </section>
      </div>
    </main>
  );
}

function NoteRow({ n, active, src, onSeek }: { n: Note; active: boolean; src: string | null; onSeek: (n: Note) => void }) {
  return (
    <li id={n.id} className="rv-note" data-active={active} data-sev={n.severity}>
      <button className="rv-at" onClick={() => onSeek(n)} aria-label={`Play from ${n.timecode}`}>{n.timecode}</button>
      <div>
        <p className="rv-meta"><span>{n.category}</span>{n.severity === "critical" && <span className="rv-crit">critical</span>}<span className="muted">{n.why}</span></p>
        <p className="rv-text">{n.text}</p>
        {n.fix && <p className="small muted">Fix: {n.fix}</p>}
        {active && src && n.evidence && <Evidence src={src} frames={n.evidence.frames} />}
      </div>
    </li>
  );
}

// Frames drawn in the browser from the user's own file: nothing derived from the footage is stored server-side.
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

function SignalStrip({ result, now, active, onSeek }: { result: ReviewResult; now: number; active: string | null; onSeek: (t: number) => void }) {
  const { signals: s, file } = result;
  const W = 1000, H = 64, d = file.duration || 1;
  const x = (t: number) => (t / d) * W;
  const y = (l: number) => H - 14 - ((Math.max(-60, Math.min(-10, l)) + 60) / 50) * (H - 22);
  const path = s.loudness.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.lufs).toFixed(1)}`).join(" ");
  return (
    <figure className="rv-strip">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Shots, loudness and notes over time"
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * d); }}>
        {s.silences.map((z, i) => <rect key={`s${i}`} className="rv-sil" x={x(z.start)} width={Math.max(1, x(z.end) - x(z.start))} y={0} height={H - 12} />)}
        {s.glitchWindows.map((g, i) => <rect key={`g${i}`} className="rv-glitch" x={x(g.start)} width={Math.max(2, x(g.end) - x(g.start))} y={H - 12} height={4} />)}
        {s.shots.map((c, i) => <line key={`c${i}`} className="rv-cut" x1={x(c)} x2={x(c)} y1={0} y2={H - 12} />)}
        <path className="rv-loud" d={path} />
        {result.notes.map((n) => <rect key={n.id} className="rv-mark" data-active={n.id === active} data-sev={n.severity} x={x(n.t) - 2} width={4} y={H - 7} height={7} />)}
        <line className="rv-now" x1={x(now)} x2={x(now)} y1={0} y2={H} />
      </svg>
      <figcaption className="small muted">Cuts, loudness, silences (shaded), sudden changes inside shots (bars) and notes (ticks). Click to seek.</figcaption>
    </figure>
  );
}

function Receipt({ result }: { result: ReviewResult }) {
  return (
    <details className="rv-receipt">
      <summary className="small">How this review was made</summary>
      <table className="sheet small">
        <thead><tr><th>Step</th><th className="num">Notes</th><th className="num">Time</th><th className="num">Cost</th></tr></thead>
        <tbody>
          <tr><td>Measure (ffmpeg): {result.counts.shots} shots, {result.signals.silences.length} silences, {result.counts.glitchWindows} sudden changes</td><td className="num">–</td><td className="num">–</td><td className="num">$0</td></tr>
          {result.views.map((v) => <tr key={v.name}><td>{v.name}{!v.ok && <span className="rv-partial"> failed: {v.error}</span>}</td><td className="num">{v.notes}</td><td className="num">{secs(v.ms)}</td><td className="num">{money(v.costUsd)}</td></tr>)}
          <tr><td>Total, {result.trace.length} model calls, pipeline {result.version}</td><td className="num">{result.notes.length}</td><td className="num">{secs(result.ms)}</td><td className="num">{money(result.costUsd)}</td></tr>
        </tbody>
      </table>
      <button className="btn btn--quiet" onClick={() => download(`trace-${result.id.slice(0, 8)}.json`, JSON.stringify(result.trace, null, 2), "application/json")}>Download the trace</button>
    </details>
  );
}

// Spreadsheet-safe CSV: a cell starting with = + - @ is prefixed so it cannot run as a formula.
function toCsv(notes: Note[]) {
  const cell = (s: string) => { const v = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return `"${v.replace(/"/g, '""')}"`; };
  return ["timecode,category,severity,description", ...notes.map((n) => [n.timecode, n.category, n.severity, n.text].map(cell).join(","))].join("\n");
}
function download(name: string, body: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

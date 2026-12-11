"use client";
// Upload, then the streamed review, then the result. During a fresh run the video plays from the user's own
// file (an object URL); a review opened from the list plays the small copy kept with it.
import { useCallback, useEffect, useRef, useState } from "react";
import { upload as blobUpload } from "@vercel/blob/client";
import type { Progress, ReviewResult, ViewStatus } from "@/review/schema";
import { count, passLabel, secs } from "@/lib/review-ui";
import { ResultView } from "./ResultView";
import { ReviewList } from "./ReviewList";

const MAX_MB = 400;
const MAX_MIN = 6;
type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "reviewing" } | { kind: "done" } | { kind: "error"; message: string };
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
      else reject(new Error(j.error ?? `The upload failed (${x.status}). Try again.`));
    };
    x.onerror = () => reject(new Error("The upload failed. Check your connection and try again."));
    x.send(file);
  });
}

function probeLocal(file: File): Promise<{ duration: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.src = URL.createObjectURL(file);
    v.onloadedmetadata = () => { resolve({ duration: v.duration }); URL.revokeObjectURL(v.src); };
    v.onerror = () => reject(new Error("This browser cannot read the file as video. Use MP4, MOV or WebM."));
  });
}

const STEPS = ["Upload", "Measure", "Watch", "Write up"];

export function ReviewApp({ uploadMode = "direct" }: { uploadMode?: UploadMode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [stages, setStages] = useState<{ stage: string; detail?: string }[]>([]);
  const [views, setViews] = useState<ViewStatus[]>([]);
  const [result, setResult] = useState<ReviewResult | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [name, setName] = useState("");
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
      if (file.size > MAX_MB * 1e6) throw new Error(`The file is ${Math.round(file.size / 1e6)} MB; the limit is ${MAX_MB} MB. Export a smaller copy and upload that.`);
      const m = await probeLocal(file);
      if (m.duration > MAX_MIN * 60) throw new Error(`The video is ${Math.round(m.duration)} s long; the limit is ${MAX_MIN} minutes. Upload one episode at a time.`);
      setSrc((old) => { if (old?.startsWith("blob:")) URL.revokeObjectURL(old); return URL.createObjectURL(file); });
      started.current = Date.now();
      setElapsed(0);
      setPhase({ kind: "uploading", pct: 0 });
      const up = await uploadFile(file, uploadMode, (pct) => setPhase({ kind: "uploading", pct }));
      setPhase({ kind: "reviewing" });
      const res = await fetch("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...up, name: file.name }) });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `The review could not start (${res.status}). Upload the file again.`);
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

  if (phase.kind === "done" && result) return <ResultView result={{ ...result, name: result.name || name }} src={src} fresh onFile={setSrc} />;

  const running = phase.kind === "uploading" || phase.kind === "reviewing";
  return (
    <main className="page rv">
      {running ? (
        <Run phase={phase} name={name} src={src} elapsed={elapsed} stages={stages} views={views} />
      ) : (
        <>
          <div className="page-head">
            <h1>Review an episode</h1>
            <p className="lead muted">Upload a cut. The tool measures every shot and the soundtrack, watches the episode several times, and returns timecoded notes with a category and a severity.</p>
          </div>
          <Drop onFile={start} />
          {phase.kind === "error" && <p className="rv-error" role="alert">{phase.message}</p>}
          <p className="small muted rv-terms">MP4, MOV, MKV or WebM, up to {MAX_MB} MB and {MAX_MIN} minutes. The original file is deleted when the review ends. The notes and a small playback copy stay in this password-protected workspace, so a review can be reopened; the copy expires after 30 days, and a review can be deleted at any time.</p>
          <ReviewList limit={3} heading="Recent reviews" />
        </>
      )}
    </main>
  );
}

function Run({ phase, name, src, elapsed, stages, views }: { phase: Phase; name: string; src: string | null; elapsed: number; stages: { stage: string; detail?: string }[]; views: ViewStatus[] }) {
  const has = (s: string) => stages.some((x) => x.stage === s);
  const step = phase.kind === "uploading" ? 0 : has("merge") ? 3 : has("views") ? 2 : 1;
  const measured = stages.find((s) => s.stage === "measured")?.detail;
  const found = views.reduce((a, v) => a + (v.ok ? v.notes : 0), 0);
  const detail = [
    phase.kind === "uploading" ? `${Math.round(phase.pct * 100)}% sent` : "Sent",
    measured ?? (step === 1 ? "Finding every cut, silence and volume jump" : ""),
    step >= 2 ? (views.length ? `${count(views.length, "pass")} back, ${count(found, "note")} so far` : "Several passes over the episode, in parallel") : "",
    step === 3 ? "Merging what the passes found into one list" : "",
  ];
  return (
    <section className="rv-run">
      <div className="rv-preview" data-scan={phase.kind === "reviewing"}>
        {src && <video src={`${src}#t=2`} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" />}
      </div>
      <div className="rv-run-body">
        <p className="label">Reviewing</p>
        <h1>{name}</h1>
        <p className="rv-elapsed"><span className="rv-time">{secs(elapsed)}</span> <span className="muted small">A 90-second episode takes about two minutes.</span></p>
        {phase.kind === "uploading" && <progress className="rv-bar" max={1} value={phase.pct} aria-label="Upload progress" />}
        <ol className="rv-steps">
          {STEPS.map((s, i) => (
            <li key={s} data-state={i < step ? "done" : i === step ? "active" : "pending"} aria-current={i === step ? "step" : undefined}>
              <span className="rv-step-name">{s}</span>
              {i <= step && detail[i] && <span className="rv-step-detail">{detail[i]}</span>}
              {i === 2 && views.length > 0 && (
                <ul className="rv-passes">
                  {views.map((v) => <li key={v.name} data-failed={!v.ok}>{v.ok ? `${passLabel(v.name)} · ${count(v.notes, "note")}` : `${passLabel(v.name)} did not finish`}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ol>
        <p className="visually-hidden" role="status">{`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}</p>
      </div>
    </section>
  );
}

function Drop({ onFile }: { onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label className="rv-drop" data-over={over}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}>
      <input type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mkv" className="visually-hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
      <span className="row-title">Drop an episode here</span>
      <span className="btn btn--primary">Choose a file</span>
    </label>
  );
}

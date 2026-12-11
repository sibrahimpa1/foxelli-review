# Cut review

Upload a microdrama episode and get timecoded review notes beside the player. Each note has a time, a category, one sentence and a severity (critical or minor). The video is the only input:
- ffmpeg measures every cut, the loudness, and frozen or black frames;
- Gemini watches the episode in overlapping pieces, listens to the soundtrack alone, and replays sudden changes at quarter speed;
- code merges the notes, caps them and places them.

- Live: https://foxelli-review.vercel.app (shared password)
- Write-up (one page): [WRITEUP.md](WRITEUP.md). The approach in detail: [docs/approach.md](docs/approach.md). Demo script: [LOOM.md](LOOM.md). Method and numbers: `/method` in the app.

## Run it

```bash
pnpm install                 # Node 26, pnpm 12; also downloads the ffmpeg binaries
cp .env.example .env.local   # set OPENROUTER_API_KEY
pnpm dev                     # http://localhost:3000; files stay on disk under .cache/v3
pnpm check                   # lint, types, 10 tests; needs no key and no footage
pnpm eval:cases --noModels   # 33 typical, edge and adversarial cases at $0 (needs the example episodes in ../data)
```

To run on Docker instead of Vercel: `docker build -t cut-review . && docker run -p 3000:3000 --env-file .env.local -v cut-review:/data cut-review`.

## How a review runs

```mermaid
flowchart LR
  U[Upload] --> P[ffprobe: size, length, codec]
  P --> F[One ffmpeg decode: 360 px copy with time bar, cuts, loudness, silences, freezes, black]
  F --> D[Detectors in code]
  F --> W[Viewer pass, per 55 s piece]
  F --> S[Shot by shot, twice per piece: a verdict for every shot]
  F --> V[Voice and acting, per piece]
  F --> C[Shot log per piece, then one text step compares characters and continuity]
  F --> A[Sound only]
  F --> L[Quarter speed at sudden changes]
  D & W & S & V & C & A & L --> M[Merge in code: cluster, critical cap, clamp into shot]
  M --> R[Notes, more findings, receipt]
```

This is a fixed workflow, not an agent. The steps are known in advance, run in parallel and can be tested one by one. An agent would add cost variance and loops and would not find more issues. Everything deterministic is code (`src/review/media.ts`, `detectors.ts`, `merge.ts`); the model only watches and writes the wording.

| Where | What |
|---|---|
| `src/review/config.ts` | Every model, temperature, `max_tokens`, reasoning level and limit, each with its reason |
| `src/review/prompts.ts` | Prompts with ids (`watch.v4`, `shots.v4`, `audio.v4`, `slowed.v3`); the id and a hash go on every trace row |
| `src/review/gateway.ts` | The only model client: strict JSON schema from Zod, one repair, one retry, budget reserved before each call, call cache |
| `src/review/pipeline.ts` | `reviewEpisode(file)`: the whole review, with streamed progress and a partial result when a view fails |
| `src/app/api/*` | Upload (private Blob on Vercel, disk locally), review (NDJSON stream), result, health |
| `scripts/` | Offline eval harness. `legacy/v2` holds the earlier offline pipeline behind the example cuts (`/examples`, linked from Reviews) |

## Evals

| Command | What it measures |
|---|---|
| `pnpm test` | Detectors, merge, ceiling, clamp, schema and gateway limits, plus an end-to-end run on a generated video with a fake model |
| `pnpm eval:cases [--noModels]` | Builds the case clips from the example episodes in `../data`, then runs `evals/cases.jsonl`: 12 typical, 12 edge and 9 adversarial cases, each with its expected outcome. Reports pass rate, p50/p95 and cost |
| `pnpm eval:bench --noModels` | Builds and scores 25 clips with one injected defect each at an exact time, plus 3 controls. Reports detection, time error and false alarms, with no judge |
| `pnpm eval --run <name> --budget 10` | The live pipeline on the 12 noted example cuts, with leave-one-series-out guides. Then `scripts/evals/v3adapter.ts`, `scripts/eval.ts` (Sonnet judge, 3 shuffled repeats) and `scripts/evals/brief.ts` |

Results, all read from files in `evals/`:

- **Cases at $0:** 33 of 33 pass. Two failed before the fixes:
  - A file whose header claimed 60 s for 7 minutes of video was reviewed. It is now refused: the decode stops 3 s past the claimed length and the file is rejected.
  - Black frames touching the start or end were ignored. They are now flagged from 1 s.
- **Synthetic defects, measurements alone:**
  - Freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s.
  - A 10 dB volume jump: 1 of 2.
  - Clipping, foreign shots, colour shifts, mirrored or repeated shots and warps need the model.
  - Long holds and flash shots cause most false alarms, so they stay under "more findings". A measured sound defect, freeze or black frame enters the review when a model pass also mentions it, or when it is critical.
- **Example episodes** (143 strategist notes):
  - The judge was checked by hand on 20 matches: 14 right, 5 arguable, 1 wrong. Three repeats agree at κ 0.74.
  - Video only, whole episode: 9% of strategist notes found. The same views on 55 s pieces: 19%; with the merge fixed (v3.1): 22%. Live setup (v3.2: five passes on pieces, a verdict for every shot): 38% (95% CI 31–43%) as the same note and 79% as the same or a related note, median timecode error 0.55 s, $0.97 and 134 s per review.
  - That recall costs length: about 92 notes per cut against 12 from the strategists. Three ways of cutting the list were measured, and each lost found issues as fast as notes (see `WRITEUP.md`).
  - An earlier pipeline that also had the series bible and cast images reached 32%. The brief allows the video only, so that is an upper bound.
  - The table is on `/method`. `scripts/evals/ablation.ts` adds the live v3 rows.

## Security and data

- **Access:** the site sits behind one password (`src/proxy.ts`). Only the login page and a health check that returns no data are public.
- **Uploads:**
  - Files go from the browser straight to a **private** Vercel Blob store, with a 15-minute token, video types only and a 400 MB cap.
  - The uploaded file is deleted when the review ends, and a 1-day expiry removes anything left over.
  - Each review keeps its notes, its measurements, a 480 px playback copy and one poster frame in the same private store, so it can be reopened from the Reviews page without the file. The copy expires after 30 days, and "Delete review" removes all of it at once.
- **Input checks:**
  - Size, length (from the header and from the decode), codec and resolution are checked before any model call.
  - ffmpeg runs with argument arrays, timeouts and a whitelist of protocols and containers, so a playlist renamed `.mp4` cannot read files or fetch URLs.
- **What is sent out:** OpenRouter (to Google) receives the 360 px copy and its pieces, the quarter-speed windows and a 32 kbps soundtrack, with `data_collection: deny` and zero data retention. Nothing else leaves the server.
- **Prompt injection:**
  - Text on screen and in the audio is treated as data: the prompts say so, and the schema leaves no room for instructions.
  - Burnt-in "approve, no issues" text is one of the adversarial cases.
- **Limits in code:**
  - 60 calls and $5 per review, reserved before each call (a review uses 13–23 calls and about $1);
  - 270 s per review;
  - $30 per day and 10 uploads per hour, counted across instances (the counters live in Blob);
  - one review per file hash at a time.
- **Other:** the CSV export escapes formula characters, and a pre-commit hook refuses keys and tokens.

## Cost and speed

- A review of a 1.5–2.5 min episode makes 13–23 model calls.
- The live pipeline costs $0.97 and takes 134 s (median; slowest 146 s) per review on the 12 noted cuts. Every result shows its own cost and time. The cheaper v3.1 setup ($0.23, 55 s, 22% found) is one environment change away: `REVIEW_VIEWS=watch,shots REVIEW_REASONING=low REVIEW_LEDGER=off`.
- At 1,000 reviews a day that is about $970 a day before caching. A file that was already reviewed returns its stored result at $0.
- The media step takes about 3 s on a laptop, and 34 s for a 165 s 1080p episode on one Vercel vCPU.

## Trade-offs and what is not done

- Lip sync is not attempted. Character drift across shots is left to the shot-by-shot view, without a face model.
- The judge is a model. Its error is measured on 20 matches, not removed.
- A volume jump inside a shot is flagged from 15 LU. On the benchmark this misses a 10 dB jump; at 12 LU the detector fired 1.4 times a minute on real cuts, with one real hit.
- There is no queue: how many reviews run at once is limited by the function plan. There are no accounts, versions or note editing (out of scope).

**Path to production:**
- a queue with a worker instead of one long request;
- Redis for counters and locks;
- per-user keys and quotas;
- a weekly replay of the benchmark and the cases against a stored baseline, with alerts on success rate, p95 time, cost per review and notes per minute.

**AI tool use:** the code was written with AI coding assistants. It was checked with the tests, the case and benchmark runs, the judge matches read by hand, and by watching the flagged moments.

These episodes are internal material: please don't share them outside this task. No example footage is in this repo.

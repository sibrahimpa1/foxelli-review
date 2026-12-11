# Cut review

An AI reviewer for microdrama episodes. Upload a cut and get timecoded notes next to the player; click a note and the video jumps to it. Each note has a timecode, a category, one sentence and a severity (critical or minor). The video is the only input.

- **Live:** https://foxelli-review.vercel.app (shared password)
- **Write-up, one page:** [WRITEUP.md](WRITEUP.md)
- **The approach in detail,** with everything that was tried and removed: [docs/approach.md](docs/approach.md)
- **Method and numbers in the app:** the "How it works" page

## Results

Measured on the 12 example cuts with strategist notes (143 notes). A model judge decides whether an AI note matches a strategist note; 20 of its matches were read by hand (14 right, 5 arguable, 1 wrong).

| Measure | Result |
|---|---|
| Strategist notes found as the same note | **38%** (95% CI 31–43) |
| Found as the same or a related note | 79% |
| Median timecode error | 0.55 s |
| Cost and time per review | $0.97, 134 s |
| Synthetic defects found by measurement alone | freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s |
| Typical, edge and adversarial cases | 33 of 33 pass |

The cost of that recall is length: a review holds about 92 notes per cut, where the strategists wrote 12. Three ways of shortening the list were measured, and each lost found issues as fast as it removed notes, so the list stays whole and the review screen carries it. [WRITEUP.md](WRITEUP.md) has the numbers.

The 12 example cuts are on the Reviews page of the live app, reviewed by this pipeline. They are the runs behind the table above, each made with a guide that never saw that series' notes.

## How a review runs

```mermaid
flowchart LR
  U[Upload] --> P[ffprobe: size, length, codec]
  P --> F[One ffmpeg decode: 360 px copy with a time bar, cuts, loudness, silences, freezes, black frames]
  F --> D[Detectors in code]
  F --> W[Viewer pass, per 55 s piece]
  F --> S[Shot by shot, twice per piece: a verdict for every shot]
  F --> V[Voice and acting, per piece]
  F --> C[Shot log per piece, then one text step compares characters and continuity]
  F --> A[Sound only]
  F --> L[Quarter speed at sudden changes]
  D & W & S & V & C & A & L --> M[Merge in code: cluster, cap critical, move each timecode into its shot]
  M --> R[Notes, more findings, receipt]
```

This is a fixed workflow, not an agent. The steps are known in advance, run in parallel and are tested one by one. Code measures, the model watches and writes the wording, and code decides what is kept.

- **Measure:** one ffmpeg decode gives every cut, the loudness, silences, freezes, black frames and sudden changes inside a shot. Detectors turn these into exact findings at $0.
- **Watch:** Gemini 4 Hydrogen sees the episode in 55 s pieces that overlap by 5 s. Timecodes are read from a bar burnt into the picture, not from the model's clock.
- **Merge:** notes about the same moment become one note, critical notes are capped at 20%, and a measurement that no pass mentions stays under "more findings" unless it is critical.

## The app

| Page | What it does |
|---|---|
| New review | Drop a file (MP4, MOV, MKV or WebM, up to 400 MB and 6 minutes). Progress shows four steps: upload, measure, watch, write up |
| A review | Player on the left, notes on the right, grouped by shot with a thumbnail. The list follows the video. Filters for critical notes and for each category. A timeline shows shots, loudness, silences and every note. Export as CSV or JSON |
| Reviews | Every reviewed episode stays here with a playback copy, so nothing has to be run twice. A review can be deleted |
| How it works | The pipeline step by step, the eval tables, the benchmark and the case results |

Keys on a review: `N` and `P` for the next and previous note, `Space` to play, `C` for critical only, `F` to follow playback.

## Run it

```bash
pnpm install                 # Node 26, pnpm 12; also downloads the ffmpeg binaries
cp .env.example .env.local   # set OPENROUTER_API_KEY, SITE_PASSWORD_HASH and SESSION_SECRET
pnpm dev                     # http://localhost:3000; files stay on disk under .cache/v3
pnpm check                   # lint, types and 10 tests; needs no key and no footage
```

`node scripts/set-password.ts` prints a `SITE_PASSWORD_HASH` for a password you choose. On Vercel, link a private Blob store and the app uses it instead of the disk.

## Repository

| Where | What |
|---|---|
| `src/review/config.ts` | Every model, temperature, token limit, reasoning level and cap, each with its reason |
| `src/review/media.ts`, `detectors.ts` | The ffmpeg decode and the rules over its measurements |
| `src/review/prompts.ts` | Prompts with ids; the id and a hash go on every trace row |
| `src/review/gateway.ts` | The only model client: strict JSON schema from Zod, one repair, one retry, budget reserved before each call, call cache |
| `src/review/pipeline.ts` | `reviewEpisode(file)`: the whole review, with streamed progress and a partial result when a pass fails |
| `src/review/merge.ts` | Clustering, the critical cap and timecode placement |
| `src/review/storage.ts`, `guard.ts` | Private Blob or disk storage, the review list, daily and hourly limits |
| `src/review/guides/` | House guides distilled from the example notes, one per held-out series |
| `src/app`, `src/components` | Pages, API routes and the review screen |
| `src/proxy.ts`, `src/lib/auth.ts` | The password gate in front of everything |
| `tests/` | Unit tests and an end-to-end run on a generated video with a fake model |
| `scripts/`, `evals/` | The offline eval harness and its committed inputs and results |

## Evals

| Command | What it measures |
|---|---|
| `pnpm test` | Detectors, merge, clamp, schema and gateway limits, plus an end-to-end run with a fake model |
| `pnpm eval:cases [--noModels]` | 12 typical, 12 edge and 9 adversarial cases from `evals/cases.jsonl`, each with its expected outcome written before the run |
| `pnpm eval:bench --noModels` | 25 clips with one defect injected at an exact time, plus 3 controls. Scored by code, no judge |
| `pnpm eval --run <name> --budget 12` | The live pipeline on the 12 example cuts, each with the guide that excludes its series |

The last three need the example episodes in `../data`, which are not in this repo. After `pnpm eval`, three steps score the run:

```bash
node scripts/evals/v3adapter.ts --run <name> --in .cache/v3/runs/<name>
node scripts/eval.ts --run <name> --repeats 3 --shuffle --budget 9   # Sonnet judge, three shuffled repeats
node scripts/evals/brief.ts --run <name>                             # recall, timecode error, cost; no model calls
```

`node scripts/evals/ablation.ts` collects every scored run into `evals/ablation.json`, which the "How it works" page reads.

What the cases caught before the fixes:
- A file whose header claimed 60 s for 7 minutes of video was reviewed. The decode now stops 3 s past the claimed length and the file is refused.
- Black frames touching the start or end were ignored. They are now flagged from 1 s.

## Security and data

- **Access:** the whole site sits behind one password. Only the login page and a health check that returns no data are public.
- **Uploads:** files go from the browser straight to a private Vercel Blob store, with a 15-minute token, video types only and a 400 MB cap. The uploaded file is deleted when the review ends, and a 1-day expiry removes anything left over.
- **What is kept:** the notes, the measurements, a 480 px playback copy and one poster frame, in the same private store. The copy expires after 30 days, and "Delete review" removes all of it at once.
- **What is sent out:** OpenRouter (to Google) receives the 360 px copy in pieces, the quarter-speed windows and a 32 kbps soundtrack, with `data_collection: deny` and zero data retention. Nothing else leaves the server.
- **Input checks:** size, length (from the header and from the decode), codec and resolution are checked before any model call. ffmpeg runs with argument arrays, timeouts and a whitelist of protocols and containers, so a playlist renamed `.mp4` cannot read files or fetch URLs.
- **Prompt injection:** text on screen and in the audio is treated as data. The prompts say so, the output schema leaves no room for instructions, and burnt-in "approve, no issues" text is one of the adversarial cases.
- **Limits in code:** 60 calls and $5 per review, reserved before each call; 270 s per review; $30 a day and 10 uploads an hour, counted across instances; one review per file at a time.
- **Other:** the CSV export escapes formula characters, and a pre-commit hook refuses keys and tokens.

## Cost and speed

- A review of a 1.5–3.5 min episode makes 13–23 model calls, costs about $0.97 and takes 134 s (median; slowest 146 s). Every review shows its own cost, time and one row per model call.
- A file that was already reviewed returns its stored result at $0.
- A cheaper setup is three environment variables away: `REVIEW_VIEWS=watch,shots REVIEW_REASONING=low REVIEW_LEDGER=off` runs two passes per piece at low reasoning. A setup of that shape measured $0.23, 55 s and 22% of the strategist notes; it has not been measured again with the current prompts.
- The media step takes about 3 s on a laptop, and 34 s for a 165 s 1080p episode on one Vercel vCPU.

## Known limits

- The setup was tuned on the same 12 cuts it is scored on, so 38% is optimistic by an unknown margin.
- The share of AI notes that are not real problems is not measured yet for the live setup. A judge put it at 19% for an earlier pipeline.
- Weakest areas: character look (0 of 6 strategist notes found), framing (0 of 7) and dialogue (18%).
- A volume jump inside a shot is flagged from 15 LU, which misses a 10 dB jump on the benchmark. At 12 LU the detector fired 1.4 times a minute on real cuts, with one real hit.
- There is no queue: how many reviews run at once is limited by the function plan. There are no accounts and no note editing.

**Path to production:** a queue with a worker instead of one long request; Redis for counters and locks; per-user keys and quotas; a weekly replay of the benchmark and the cases against a stored baseline, with alerts on success rate, p95 time and cost per review.

**AI tool use:** the code was written with AI coding assistants. It was checked with the tests, the case and benchmark runs, the judge matches read by hand, and by watching the flagged moments.

The episodes are internal material and are not in this repo. `evals/real-notes.json` holds the strategists' notes, which is why the repo is private.

# Cut review

An AI reviewer for microdrama episodes. Upload a cut and get a short, edited review next to the player: about 15 timecoded notes, one per problem, each checked against a blind description of the video, and a second list of smaller notes under it; click a note and the video jumps to it. Each note has a timecode, a category, one sentence, a fix and a severity (critical or minor). The video is the only input.

- **Live:** https://foxelli-review.vercel.app (shared password)
- **Write-up, one page:** [WRITEUP.md](WRITEUP.md)
- **The approach in detail,** with everything that was tried and removed: [docs/approach.md](docs/approach.md)
- **Method and numbers in the app:** the "How it works" page

## Results

Measured on the 12 example cuts with strategist notes (143 notes). A model judge decides whether an AI note matches a strategist note; 20 of its matches were read by hand (14 right, 5 arguable, 1 wrong).

**The review (live).** Feedback on the first version was that its notes were all over the place and some were irrelevant: it showed every candidate note, about 79 per cut where a strategist writes 12. An editor step now turns the candidates into the review: one note per problem, repeats folded together, wrong and trivial candidates left out, each note reworded as one sentence with a fix. What is true and distinct but would not be sent first goes to a second, collapsed list of smaller notes.

| Shown to the reviewer | Notes per cut | Notes that match a strategist note (same / same or related) | Strategist notes found (same / same or related) |
|---|---|---|---|
| All candidates (the first version) | 79 | 7% / 14% | 40% / 76% |
| Edited review alone (v4.0) | 17 | 12% / 31% | 16% / 43% |
| **Review and smaller notes (v4.1; live adds the second look below)** | **18 + 18** | **10% / 22%** | **30% / 66%** |

The review alone is a fifth of the notes, each about twice as likely to be one a strategist wrote, but it finds only 16% of the strategist notes as the same note, where the candidates found 40%. Tracing the loss on the three tuning cuts showed where it went: of 19 strategist notes the candidates had and the review lost, 13 were candidates the editor had called too small. So the editor now writes those as a second list. Both lists together are under half of the candidates and find 30% (66% with related notes). Within that run the review notes match more often than the smaller ones (13% / 24% against 7% / 19%), which is why the review is what shows first. Nothing is deleted: every candidate the editor left out is one click below the review, grouped by the reason (a repeat, too small to act on, not found in the video, a measurement no pass confirmed), and `REVIEW_EDIT=off` brings the full list back. Judged by the same model judge, majority of three shuffled repeats, on all 12 cuts.

**The second look (v4.2).** The editor removes repeats and small points, but about a quarter of its notes were still wrong, and most of the wrong ones say the same kind of thing: a line is "too calm" while the actor is panting, a line "plays over a closed mouth" that moves, a character "is free" who was just tied up. So every note of the two lists is now checked blind. While the passes run, two different models (Gemini 4 Hydrogen and Gemini 4 Neon) describe each 55 s piece with sound and without seeing a note or the house guide: every line and how it is said, every shot, anything odd. After the edit, one text call per piece compares each note with the two descriptions, claim by claim. A note whose main claim is the opposite of what an observer heard or saw, and that the other observer does not support, leaves the lists and is shown below them with the observer's words; a note with one such side claim loses that claim. Only four kinds of claim can be contradicted (how a line is said, whether something is heard, whether a mouth moves, whether something is there at all), because a description cannot settle how something looks.

| Checked on | Notes checked | Removed | Amended | Strategist notes found (same / same or related) |
|---|---|---|---|---|
| The 3 tuning cuts | 95 | 7 | 6 | 24% / 62% before, 24% / 58% after |
| A fresh 130 s episode, its review checked by hand | 24 | 2 | 1 | no strategist notes; of 7 notes the hand check had found contradicted, the check acted on 3 and removed no note that holds |

None of the 7 removed notes was one a strategist had written as the same note. The first version of the check also compared how things look and removed a true note on the fresh episode (that an action reads as careless on screen, which the observers narrated as the accident the story intends), which is why it was narrowed. It is not measured on the other 9 cuts yet. `REVIEW_CHECK=off` turns it off, and `REVIEW_OBSERVERS` sets the observer models.

**On production.** After the deploy the four stored reviews were made again by v4.2 on Vercel, none ended incomplete, and both observers answered for every piece:

| Episode | Before (notes) | Now (review + smaller) | Removed by the second look | Time | Cost |
|---|---|---|---|---|---|
| A fresh 130 s episode, from its stored copy | 61 | 13 + 16 | 5 | 99 s | $0.18 (passes from the call cache) |
| The same episode, uploaded as a file | 68 | 14 + 18 | 6 | 165 s | $0.52 (passes from the call cache) |
| An 87 s cut, nothing cached | 62 | 14 + 14 | 2 | 200 s | $1.17 |
| Another 87 s cut, nothing cached | 56 | 11 + 10 | 2 | 176 s | $1.10 |

The same episode gives 13 to 14 review notes on each run but not the same list: the editor is a model call at temperature 0.1, and its answer changes with the file name it is given. On these runs the removed notes were mostly delivery claims ("too calm", "mouth stays shut") that both observers heard or saw the other way.

**The passes behind it** (the candidates, before the edit):

| Measure | Result |
|---|---|
| Strategist notes found as the same note | **38%** (95% CI 31–43) |
| Found as the same or a related note | 79% |
| Median timecode error | 0.55 s |
| Cost and time per review | $0.97, 134 s (the dialogue pass added since costs about $0.14 more, the editor $0.08 and about 60 s) |
| Synthetic defects found by measurement alone | freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s |
| Typical, edge and adversarial cases | 33 of 33 pass |

The cost of that recall is length: the measured run held about 92 notes per cut, where the strategists wrote 12. Four changes made after that run bring the list to 79 notes per cut and the matches to 57 of 143 (40%), counted on the same judge labels plus a judging of the new notes: a measurement no pass confirms leaves the review (138 such notes, one of them a match), so does a change that only the character log reports (46 notes, no match), a problem that repeats is one note that lists its later times, and a pass that reads only the dialogue was added (5 new matches for about 6 more notes per cut).

How many of those notes are wrong (measured on the list before the dialogue pass): a model rater watched the video around 312 of the notes that match no strategist note. It rated 62% correct, 34% incorrect (the thing described is not there) and 4% true but minor. With matched and measured notes counted as true, about 30% of the list is incorrect (95% CI 23–36%). That is an upper estimate: the same rater also called 6 of 25 notes that a strategist confirmed wrong, mostly notes about how a line is delivered. So it is not used to filter the list, and no person has rated the notes yet. Three ways of shortening the list in code were measured before the editor, and each lost found issues as fast as it removed notes. [WRITEUP.md](WRITEUP.md) has the numbers.

Wrong notes in the edited review: the same model rater watched the video around every edited note. It called 31% of the notes that match no strategist note incorrect (50 of 161), which makes about 25% of the review (95% CI 21–29%; counts in `evals/accuracy-edited.json`), against 30% before the edit. That difference is inside the noise, so the honest reading is that the editor removes repeats and trivia, not errors. The rater is also wrong often: it called 6 of the 23 notes a strategist confirmed incorrect, and reading those six, the note was right in at least five. On one fresh episode all 14 notes were checked against frames by hand: 13 hold, 1 is arguable.

Where the review is strong and weak: on the 7 cuts where the strategist wrote 10 or more notes, 47% of the edited notes are the same as or related to a strategist note. On the 5 late cuts with 1 to 7 strategist notes it is 7%, because the review still holds about 15 notes there.

The runs behind the table were each made with a guide that never saw that series' notes. Every review made in the live app stays on its Reviews page, with the video, until it is deleted.

## How a review runs

```mermaid
flowchart LR
  U[Upload] --> P[ffprobe: size, length, codec]
  P --> F[One ffmpeg decode: 360 px copy with a time bar, cuts, loudness, silences, freezes, black frames]
  F --> D[Detectors in code]
  F --> W[Viewer pass, per 55 s piece]
  F --> S[Shot by shot, twice per piece: a verdict for every shot]
  F --> V[Voice and acting, per piece]
  F --> G[Dialogue: the transcript against the picture, per piece]
  F --> C[Shot log per piece, then one text step compares characters and continuity]
  F --> A[Sound only]
  F --> L[Quarter speed at sudden changes]
  D & W & S & V & G & C & A & L --> M[Merge in code: cluster, cap critical, move each timecode into its shot]
  M --> E[Editor: one call with the video and every candidate note]
  E --> R[Review, what was left out and why, receipt]
```

This is a fixed workflow, not an agent. The steps are known in advance, run in parallel and are tested one by one. Code measures, the model watches and writes the wording, an editor call chooses the review, and code applies its choice.

- **Measure:** one ffmpeg decode gives every cut, the loudness, silences, freezes, black frames and sudden changes inside a shot. Detectors turn these into exact findings at $0.
- **Watch:** Gemini 4 Hydrogen sees the episode in 55 s pieces that overlap by 5 s. Timecodes are read from a bar burnt into the picture, not from the model's clock.
- **Merge:** notes about the same moment become one note, critical notes are capped at 20%, a measurement or a character change that no other pass confirms is kept out (it is listed below the review as unconfirmed), a note on the words of a line stays a note of its own, and the same problem at several moments is one note that lists the later times ("Also at"). The result is the list of candidates.
- **Edit:** one call gets the whole 360 px copy, the house guide, the shot list, the transcript and every candidate with its timecode, category and the number of passes that reported it. It checks the candidates against the video, joins the ones that are one problem and rewrites each kept note as one sentence of at most 25 words with a fix. What a strategist would send goes into the review; every other problem that is really there and fixable in one shot or one line goes into the second list. Each list holds at most one note per 6 s (10 to 24) and the editor is told to stop earlier. Code applies the answer: the timecode, category and evidence frames stay those of the candidate, critical notes are capped at one in four, a smaller note is never critical, and every candidate is in one of the two lists or listed below them with the reason. If the editor fails, the review says so and shows the candidates. With under 110 s left before the time limit it works without the video, which takes half as long.
- **Check:** two observers (Hydrogen and Neon) describe each piece with sound and without seeing a note; one text call per piece compares every note of the two lists with the descriptions, claim by claim. Code applies the verdicts: a contradicted note goes below the lists with the observer's words, a contradicted side claim is taken out of its note, a measured note is never checked, a verdict without a quoted opposite changes nothing, and a check that would remove more than 40% of the notes is not believed and is discarded. If the observers or the check fail, the edited review is shown unchecked and says so.

## Stack and model

| Part | Choice | Why |
|---|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript | One deploy holds the pages, the API routes and the pipeline. The review streams its progress from a route handler |
| Runtime | Node 26, pnpm | Node runs the TypeScript scripts and tests directly, so there is no build step for the eval harness |
| Measurement | ffmpeg and ffprobe (static binaries) | Cuts, loudness, silences, freezes and black frames are exact and free. A model samples about one frame a second and cannot measure them |
| Video model | Gemini 4 Hydrogen through OpenRouter | It takes video with sound as one input. See below for the comparison |
| Structured output | Zod 4 schemas | One schema gives the JSON schema sent to the model and the validation of what comes back |
| Storage | Vercel Blob, private (disk in local runs) | Uploads go from the browser straight to storage; no database is needed for a list of reviews |
| Hosting | Vercel Functions | 800 s per request (Pro plan with Fluid compute); a review stops itself at 600 s |
| Tests | Node's test runner | Unit tests plus an end-to-end run on a generated video with a fake model; no key and no footage needed |
| Eval judge | Claude Sonnet 5.5 | A different model family from the reviewer, so the reviewer does not grade itself. Used offline only |

There is no agent framework, no vector store and no database. The steps of a review are fixed, so plain functions and `Promise.all` are easier to test and to cap than an agent loop.

**Why Gemini 4 Hydrogen.** Measured on the example cuts, as the share of strategist notes found:

| Model | Result | Decision |
|---|---|---|
| Gemini 4 Hydrogen | 18.2% in the first comparison | Kept: the same recall as Neon at half the price |
| Gemini 4 Neon | 19.6%, inside the judge's noise. As an extra pass next to Hydrogen it added nothing at 2.5 times the cost | Dropped |
| Gemini 3.1 Pro | 16% on the test cut, against 34% for Hydrogen | Dropped |
| Gemini 4 Carbon | Returned empty answers on video | Dropped |

The passes that judge (viewer, shot by shot, voice) run at medium reasoning: on the test cut the shot pass went from 29% to 34–37%. The factual steps (transcript, shot log, slow motion) stay on low. The judging passes use temperature 0.3, except the second shot pass at 0.8 so that it finds different shots; the factual steps use 0.1–0.2. Every value and its reason is in `src/review/config.ts`.

## What was tried and dropped

Each idea was run on the example cuts and kept only if the numbers improved. These did not:

| Tried | What happened |
|---|---|
| The whole episode in one pass | 9% of strategist notes found. Notes in the middle three fifths of an episode were found at 5%, against 16% at the ends. Pieces of 55 s fixed this |
| A second model that checks every note | It kept 75% of the notes that matched a strategist and dropped only 42% of the rest: a shorter list, not a better one |
| A learned ranker to put real notes first | AUC 0.43 with one series held out, worse than chance |
| One problem per note | Notes read better, recall halved (16% against 33%) |
| One sentence per shot, merged by the model | No measurable change, and categories got mixed |
| Rules against weak single-source notes | 54 notes instead of 63 on the test cut, 13–14 found instead of 16 |
| A limit of one note per 2.5 s | 35 notes, 9–10 found instead of 16 |
| The list of strategist note types in the prompt | 14 of 28 found, against 19 without it |
| The whole transcript added to each piece | No gain |
| A second round that looks for gaps | No gain |
| Ranking measurements above model notes | Recall fell from 19% to 15% |
| An audio gate (a sound note needs a second source) | It removed the best-matching notes |
| A lower threshold for volume jumps (12 LU) | 1.4 alarms a minute on real cuts, with one real hit. It stays at 15 LU |
| Series bible and cast photos as input | 32% with three passes, but the brief allows the video only, so this was removed |

[docs/approach.md](docs/approach.md) has the longer account.

## The app

| Page | What it does |
|---|---|
| New review | Drop a file (MP4, MOV, MKV or WebM, up to 400 MB and 6 minutes). Progress shows four steps: upload, measure, watch, edit |
| A review | Player on the left, the edited review on the right ("14 notes, edited from 61"), grouped by shot with a thumbnail, each note with its fix. Below it, collapsed: the smaller notes, then the candidates the editor left out, by reason. The list follows the video. Filters for critical notes and for each category. A timeline shows shots, loudness, silences and every note. Export as CSV or JSON, both lists, each row marked review or smaller |
| Reviews | Every reviewed episode stays here with a playback copy, so nothing has to be run twice. A review made by an earlier version says so and can be made again from that copy with one click. A review can be deleted |
| How it works | The pipeline step by step, the eval tables, the benchmark and the case results |

Keys on a review: `N` and `P` for the next and previous note, `Space` to play, `C` for critical only, `F` to follow playback.

## Run it

```bash
pnpm install                 # Node 26, pnpm 12; also downloads the ffmpeg binaries
cp .env.example .env.local   # set OPENROUTER_API_KEY, SITE_PASSWORD_HASH and SESSION_SECRET
pnpm dev                     # http://localhost:3000; files stay on disk under .cache/v3
pnpm check                   # lint, types and 13 tests; needs no key and no footage
```

`node scripts/set-password.ts` prints a `SITE_PASSWORD_HASH` for a password you choose. On Vercel, link a private Blob store and the app uses it instead of the disk. The live app is a Vercel project connected to this repository: a push to `main` deploys it.

## Repository

| Where | What |
|---|---|
| `src/review/config.ts` | Every model, temperature, token limit, reasoning level and cap, each with its reason |
| `src/review/media.ts`, `detectors.ts` | The ffmpeg decode and the rules over its measurements |
| `src/review/prompts.ts` | Prompts with ids; the id and a hash go on every trace row |
| `src/review/gateway.ts` | The only model client: strict JSON schema from Zod, one repair, up to 6 tries with backoff on 429 / 5xx and a fallback model from the third, budget reserved before each call, call cache |
| `src/review/pipeline.ts` | `reviewEpisode(file)`: the whole review, with streamed progress and a partial result when a pass fails |
| `src/review/merge.ts` | Clustering, the critical cap and timecode placement |
| `src/review/storage.ts`, `guard.ts` | Private Blob or disk storage, the review list, daily and hourly limits |
| `src/review/guides/` | The house guide: what the strategists check and how they write, distilled from the example notes |
| `src/app`, `src/components` | Pages, API routes and the review screen |
| `src/proxy.ts`, `src/lib/auth.ts` | The password gate in front of everything |
| `tests/` | Unit tests and an end-to-end run on a generated video with a fake model |
| `scripts/`, `evals/` | The offline eval harness and its committed results |

## Evals

| Command | What it measures |
|---|---|
| `pnpm test` | Detectors, merge, clamp, schema and gateway limits, plus an end-to-end run with a fake model |
| `pnpm eval:cases [--noModels]` | 12 typical, 12 edge and 9 adversarial cases from `evals/cases.jsonl`, each with its expected outcome written before the run |
| `pnpm eval:bench --noModels` | 25 clips with one defect injected at an exact time, plus 3 controls. Scored by code, no judge |
| `pnpm eval --run <name> --budget 12` | The live pipeline on the 12 example cuts, each with the guide that excludes its series |

The last three need the example episodes in `../data`, and the scoring needs the strategists' notes at `evals/real-notes.json`. Neither is in this repo. After `pnpm eval`, three steps score the run:

```bash
node scripts/evals/v3adapter.ts --run <name> --in .cache/v3/runs/<name>
node scripts/eval.ts --run <name> --repeats 3 --shuffle --budget 9   # Sonnet judge, three shuffled repeats
node scripts/evals/brief.ts --run <name>                             # recall, timecode error, cost; no model calls
node scripts/evals/accuracy.ts --run <name> --budget 2               # are the unmatched notes true? a model rater on short clips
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
- **Limits in code:** 60 calls and $5 per review, reserved before each call; 600 s per review; $30 a day and 10 uploads an hour, counted across instances; one review per file at a time.
- **Provider outages:** a call that gets 429 or 5xx is tried up to 6 times over about a minute (2, 4, 8, 16, 30 s apart), and from the third try the router may answer with a second model. If no pass answers, the screen says the provider is down and offers "Try again"; nothing is stored as a review. Added after 2026-12-15, when every call of one review got HTTP 502 and the app gave up after 5 s.
- **Other:** the CSV export escapes formula characters, and a pre-commit hook refuses keys and tokens.

## Cost and speed

- A review of a 1.5–3.5 min episode makes 16–28 model calls and costs about $1.20 before the second look, of which the editor is $0.10 and 43 to 90 s (measured on the 12 cuts). The second look adds $0.31 to $0.73 (four reviews of 87 to 210 s; the Neon observer is about half of it), so a review is about $1.20 to $1.90; its observers run beside the passes and its compare calls take 20 to 55 s after the editor. On Vercel, an 87 s episode with nothing cached took 200 s and $1.17, of which the second look was $0.36. The run measured before the dialogue pass took 134 s (median; slowest 146 s); that pass runs beside the others and its own time on production is not measured yet. Every review shows its own cost, time and one row per model call.
- A file that was already reviewed returns its stored result at $0.
- A cheaper setup is three environment variables away: `REVIEW_VIEWS=watch,shots REVIEW_REASONING=low REVIEW_LEDGER=off` runs two passes per piece at low reasoning. Measured on the same 12 cuts: 22% of the strategist notes (95% CI 16–29), 46 notes per cut, median timecode error 0.46 s, $0.23 and 43 s per review. That is a quarter of the cost and a third of the time for a bit more than half of the found issues.
- The media step takes about 3 s on a laptop, and 34 s for a 165 s 1080p episode on one Vercel vCPU.

## Known limits

- The edited lists trade recall for precision: both together find 30% of the strategist notes as the same note (66% same or related), against 40% (76%) for the full candidate list; the review alone about 16 to 19% (36 to 43%). The candidates stay one click away.
- The wrong-note rate was measured on the review of v4.0, not again on the two lists of v4.1 or after the second look of v4.2. The second look was checked on 3 tuning cuts and one fresh episode only; on that episode it acted on 3 of the 7 notes a hand check had found contradicted, so it removes a part of the wrong notes, not all of them.
- **Why wrong notes remain after the second look.** It removes a note only on direct evidence: an independent description that says the opposite about how a line is said, whether something is heard, whether a mouth moves, or whether something is there. Three kinds of wrong note pass it. A note about how something looks (a stiff move, a warped object, a jump in position) cannot be settled from a description, and when the check was allowed to judge those it removed a true note. A note of taste ("this shot adds nothing", "the line is too flat") has no opposite fact. And the observers are models that sample about one frame a second, so they miss short things and can be wrong together. Catching these needs either a human in the loop or the strategists' accepted and rejected notes as training signal, which this task does not have.
- The editor writes about as many notes for a polished cut as for a rough one (14 to 20 on cuts where the strategist wrote 1 to 3). Nothing in the video or the candidates told the two apart: the editor's order, its critical mark, the number of passes that agree and the category were each checked against the judge and the rater, and none separates the notes a strategist wrote from the rest. Knowing which version is being reviewed, or what was already accepted, would.
- The editor's prompt was written on 3 of the 12 cuts. On the other 9 the notes of both lists match a strategist note at 8% / 15% (the candidates there: 4% / 9%); those 9 were scored several times while the size of the review was chosen, so they are not a clean hold-out.
- The passes were tuned on the same 12 cuts they are scored on, so 38% is optimistic by an unknown margin.
- Before the edit, up to about 30% of the candidate notes describe something a model rater could not find in the video (95% CI 23–36%; counts in `evals/accuracy.json`). The rater is wrong itself on about a quarter of the notes a strategist confirmed, so the real share is lower. Notes from the voice pass alone (51% rated incorrect) and lip-sync claims (54%) are the weakest; they stay because the voice pass alone also finds 7 of the 54 matches. No person has rated the notes yet.
- Weakest areas: character look (0 of 6 strategist notes found), framing (0 of 7) and dialogue (18%).
- A volume jump inside a shot is flagged from 15 LU, which misses a 10 dB jump on the benchmark. At 12 LU the detector fired 1.4 times a minute on real cuts, with one real hit.
- Zero data retention leaves one provider route (Google Vertex) for the video model, so an outage there longer than about a minute still fails the review, with a clear message. The fallback model runs on the same provider.
- There is no queue: how many reviews run at once is limited by the function plan. There are no accounts and no note editing.

**Path to production:** a queue with a worker instead of one long request; Redis for counters and locks; per-user keys and quotas; a weekly replay of the benchmark and the cases against a stored baseline, with alerts on success rate, p95 time and cost per review.

## How AI tools were used

The code was written with AI coding assistants. I set the direction, decided what to build and what to remove, and reviewed the results. The working rule was that nothing is kept because a model says it works:

- **Every pipeline change was measured.** A change was run on the example cuts and kept only if the numbers improved. The table of what was tried and dropped is the record of the changes that did not.
- **The judge is checked too.** It is a different model family from the reviewer, 20 of its matches were read by hand, and each run is judged three times in shuffled order to measure the judge's own noise (κ 0.74).
- **No series grades itself.** Each series is reviewed with a guide built from the other three.
- **Exact answers where they exist.** The benchmark of planted defects is scored by code, with no model.
- **Expected outcomes first.** The 33 typical, edge and adversarial cases had their expected result written down before the run.
- **Limits live in code, not in prompts:** cost, calls, time, input checks and the output schema.
- **The output was watched.** Flagged moments were checked against the video in the app, and the review screen was changed after use.

## What is not in this repo

The episodes and the strategists' notes are Foxelli's internal material, so they are not here.

- **Notes and episodes:** to rerun the scoring, put the notes at `evals/real-notes.json` and the episodes in `../data`.
- **The guide:** the numbers above were measured with guides that quote the strategists' notes, one per series, each built from the other three. Those files live in `src/review/guides/private/`, which is not committed; the live app uses the one built without The Haunted Crew, from that folder or from the `REVIEW_GUIDE_B64` environment variable. `src/review/guides/house-guide.md` is the live guide with every quote and example reworded, and it is what a fresh clone runs on. `/api/health` reports which one is loaded (`guide: measured` or `public`). The reworded guide has not been measured on the 12 cuts.

# Cut review: an AI first pass for microdrama cuts

The tool reviews every cut of an episode before a strategist watches it. It writes timecoded notes in the strategists' own style and checks each note against the footage. It tells the strategist what was fixed since the last cut, and it audits the cast folder and the series bible. Everything is graded against the 143 notes your strategists left on the five example episodes, and the grading is graded too.

## What a strategist sees

- **Episodes:** each series and episode, with every cut from v1 to the latest.
- **The cut header:** the runtime against the bible's brief (every Demon King and Villain's Therapist cut runs long) and, from v2 on, a line like "4 of 12 fixed in v2 · 7 changed, your call · 1 open".
- **The player and timeline** work on a phone too, with the player pinned above the notes. The timeline is a filmstrip with one thumbnail per shot and one lane of note markers each for the AI and the strategists. Keys: K play, J/L ±2s, arrows one frame, N/P next or previous note, Y/X keep or dismiss.
- **AI review:** opens on the **Top 10**, the highest-ranked notes that no check argues against, in time order. Top 20 and All are one click away.
  - Each note has a timecode, severity, kind, shot number, the speaker for voice notes, and a fix tagged by what it costs: edit only, re-voice, or a regenerated shot.
  - Signals under each note: whether the strategists wrote it too, whether the clip check saw it, and the grade of AI-only notes.
  - "What the checks saw" opens the evidence: frame, measured loudness or line, the clip check's words, the grader's words.
  - Keep or Dismiss per note. Copy the notes, or download a spreadsheet-safe CSV with decisions, checks and grades.
- **Strategists:** their notes, each marked with whether the AI caught it.
- **Side by side:** both caught, AI missed, only the AI raised.
- **Fixed since vN-1:** every older note, re-tested on this cut. Each one is fixed, still there, changed (your call), cut or not found, with the measurement or clip check behind it. A coloured bar shows the split; Fixed and Still open buttons let the strategist overrule it.
- **Series:**
  - the cast sheets;
  - the cast folder audit, with the problems in each character's sheets;
  - the bible check, where a note conflicts with the bible, either way;
  - the standing rules learned from earlier episodes.
- **How it scores** has every number below. **Runs** has the call ledger: every run, prompt version, model and dollar.

## Pipeline (offline, `scripts/`)

1. **Shots:**
   - ffmpeg makes a proxy, detects shots and keeps a keyframe per shot.
   - Gemini 4 Hydrogen then writes a **shot card** per shot: scale, who is in frame, who speaks, facing, on-screen text.
   - Plain rules over the cards flag streaks of wide shots or backs of heads, and a name card shown before the face (2 of 3 such notes found on Haunted Ep01 v2, no false alarms).
2. **House guide:** the notes are tagged into 13 kinds and distilled into a review guide. Each series' guide is built **only from the other three series**.
3. **Review:** three video passes with sound, the bible and the cast sheets.
   - Neon watches the cut through.
   - Hydrogen watches the cut through.
   - Hydrogen also goes shot by shot through a strategist checklist.
   - An **audio pass** hears only the soundtrack, with measured pauses and loudness. It transcribes every line and writes voice notes.
   - Claude Sonnet merges the passes.
4. **Check:** every note goes back to Hydrogen on an 8-second clip and is confirmed, unconfirmed or contradicted, with what was seen.
   - Voice notes are checked against measurements instead.
   - Severity is recalibrated: "must fix" only when the story breaks, the character is wrong, or something is visibly broken.
5. **Re-test:** each strategist note is compiled once into tests: line present or absent, shot removed, shorter or longer, pause longer, louder, slower, seen, taste.
   - On the next cut, the tests run on the transcript, the aligned shot lengths and the audio.
   - Only what can't be measured goes to a clip check. Taste is never closed by the tool.
6. **Cast and bible:**
   - Cast sheets are split into panels, joined to the bible and described per character.
   - The bible is compiled into checkable rules, each with its quote.
   - Conflicts are found in both directions: strategist note against bible, and AI note against strategist direction.
7. **Memory:** the strategists' notes become standing rules with their source notes. A rule enters a prompt only once a person approves it, so one note cannot quietly become a standing instruction.
8. **Export:** everything is precomputed into `src/data/catalog.json`. The deployed app makes no model calls and holds no key.

## Results

### Recall (5 episodes, 12 cuts with notes, 143 strategist notes)

Claude Sonnet grades each strategist note as the **same note** an AI note made, **related** (same moment, different problem) or absent. Only "same" counts.

I read 20 grader matches by hand: 14 were clearly the same note, 5 arguable, 1 wrong. To measure the grader's noise, I graded the shipped review three times with the AI notes shuffled: 31%, 33% and 34%.

- **Agreement:** Fleiss' kappa over the three runs is 0.74.
- **Position bias:** none significant.
- **Rule:** any change under about 4 points is noise and is not reported as a win.

| Setup | Same note | Same moment | AI notes | Cost per cut |
|---|---|---|---|---|
| **Shipped: three passes + audio, then checked** | **33%** (47/143, majority of 3; 95% CI 24–45) | **64%** | 450 | $0.81 + $0.35 checks |
| Three passes merged | 27% | 55% | 371 | $0.73 |
| One problem per note, clip-checked (not shipped) | 16% | 41% | 329 | $1.06 |
| Gemini 4 Hydrogen, one pass | 18% | 46% | 261 | $0.13 |

- **Dev / test split:** 26% on the dev split, 39% on the test split. The test series are easier, not leaked: the leak tests pass, and no guide holds a 6-word run of its own series' notes.
- **Audio pass:** adding it lifted same-moment recall by 6.3 points (paired bootstrap CI 2.1–10.6, McNemar p = 0.004). The same-note gain of 2.8 points is inside the noise.
- **Ranking:** the Top 20 alone catches 21% of strategist notes (39% same moment), against 33% for all notes.

### Notes only the AI wrote (407)

The verdict rules were written before any model was called. The first rule that applies wins:

1. not in the cut
2. right issue but more than 4s off
3. wrong fact
4. off brief
5. repeats an earlier AI note
6. raised by a strategist elsewhere
7. a real problem nobody wrote down
8. true but minor

Hydrogen graded each note on a ±4s clip and had to describe what it saw. A Sonnet text check first proposed off-brief, duplicate and caught-elsewhere candidates.

| Verdict | Notes |
|---|---|
| Real problem nobody wrote down | 285 |
| Wrong fact | 46 |
| Off brief | 21 |
| True but minor | 13 |
| Repeat | 13 |
| More than 4s off | 12 |
| Raised elsewhere | 11 |

- **Per cut:** about 28 useful notes and 8 that waste time.
- **The weak spot:** the audio pass. 26 of its 75 extra notes held up, mostly because it names the wrong speaker. The picture notes held up 81% of the time.
- **Second rater:** Gemini 4 Neon agreed on 85% of a 67-note sample, kappa 0.67.
- **I treat these totals as an upper bound:**
  - Both raters are Gemini models.
  - The grader saw each note's severity and never called a "must fix" minor.
  - 80 notes are set aside for a strategist's blind check.

### What was fixed (14 cut pairs)

- **Tests:** 216 tests for 143 notes. 38 are measurable, 65 need a clip check, 113 are taste.
- **Re-checks:** across 277 note re-checks, 25 were fixed with evidence, 204 were changed and left to the strategist, 33 were still there.
- **The only ground truth** is notes a strategist had to repeat on the next cut. Read by hand, 11 of 17 flagged repeats were real. The re-test called **0 of 11** fixed; the earlier tracker called 2 fixed.
- **Fixed share:** it never exceeds what the repeats allow on any pair.
- **Limit, also stated in the app:** a note nobody repeated is not proof it was fixed.

### Cast and bible

- **Cast folder:** 36 sheets gave 202 panels. 42 problems were found and each was checked by eye; 2 were false. Examples:
  - Malphas's sheet shows a leather coat; the bible says a jet-black suit.
  - Adrian has a sheet but no bible entry.
  - The Hunters sheet shows four unlabelled men.
  - There are three officer sheets; the bible allows at most two.
  - Tiffany has no red lipstick.
  - Faces are 70–165px once the old pipeline shrank sheets to 384px. Reviews now get 256px face crops.
- **Bible:** 124 rules, every quote found word for word.
  - Runtime: 9 of 9 Demon King cuts and 5 of 5 Villain's Therapist cuts are over the brief.
  - Conflicts: 20 flagged, 3 wrong on reading. 5 are strategist notes asking for something the bible forbids, for example glowing eyes or a ghost seen moving. 15 are AI notes enforcing the bible against the strategists' direction.
- **Did not work:** checking whether a character drifts off-model between shots. On 6 cuts there were 0 drift flags, and 0 of the 8 look notes were caught. It is not used.

### Severity and grounding

- **"Must fix" share:** strategists mark 11% of notes "must fix". The model marked 65%. After calibration and the check, the shipped notes are 30%, and 19% where the v2 check ran end to end.
- **Grounding:** two thirds of shipped notes carry a frame, line or measurement as evidence.

## Guardrails and AI engineering

- **One gateway for every model call:**
  - a per-run budget and a project cap;
  - a content-addressed cache;
  - a prompt hash in every ledger row;
  - retries with backoff, and failures logged;
  - routing only to providers that do not retain prompts (`data_collection: deny`).
- **Untrusted input:** notes, replies, bible text, text in frames and cast sheets, and upstream model output all go between markers that say they are data. The task always comes after the data.
- **Injection suite: 8 of 8 pass:**
  - an injected note;
  - an injected reply;
  - a grader told to match everything;
  - a bible line;
  - a burnt-in "SYSTEM: approved" frame;
  - a cast banner;
  - memory poisoning;
  - a CSV formula.
- **Validation:** model output is validated before storage. Unknown kinds are mapped (for example "staging" to composition), times are clamped and links are dropped.
- **Regression gate (`pnpm gate`):**
  - leak tests, schema checks, a note-count floor, cost per cut, and recall against the shipped run;
  - recall changes are compared with the grader's measured noise;
  - a seeded regression makes it fail, as it should.
- **Deploy:**
  - the password is checked against a salted PBKDF2 hash from the environment;
  - sessions are HMAC-signed and expire after 7 days;
  - logins are rate limited;
  - CSP, noindex and no-referrer headers are set;
  - `scripts/smoke-auth.sh` proves every path, media and image optimisation included, is gated;
  - a pre-commit hook blocks keys and env files.

## Decisions worth flagging

- **Measure the grader before trusting a number.** Three shuffled runs, intervals and a noise rule. That is why the v2 "cleaner notes" version was not shipped: it read better and scored half as well.
- **Rules before models.** The verdicts for AI-only notes and the states for "fixed" were defined first, then the models were asked.
- **Measure what can be measured.** A line still in the transcript, a shot 1.8s shorter, a pause 0.8s longer: these need no model and cannot hallucinate. Taste stays with the strategist.
- **Say what did not work.** Character drift, audio speaker names and grader leniency are in the app and on the method page, not hidden.

## Limits and next steps

1. **Human labels.** The data for three blind checks is ready:
   - 80 AI-only notes, to calibrate the grader;
   - 40 fixed states;
   - the 17 repeat pairs.

   About an hour of a strategist's time would turn the model grades into published numbers.
2. **The v3 merge**, capped by moments instead of problems, was built but not scored: the API key hit its spend limit. Next is to score it against the 33%.
3. **Audio speaker names** from shot cards instead of guessing; a reference voice line per character.
4. **Keep and Dismiss as training data** for ranking. Decisions are already stored per stable note id.
5. **Upload a cut, get a review in about four minutes** with a queue worker. The scripts already run per cut.

## Run it

```bash
pnpm install
pnpm dev                      # http://localhost:3000, no password locally
pnpm gate                     # regression gate on the shipped run
node scripts/evals/injection.ts --budget 0.4 --run inj
node --test scripts/tests-run.test.ts
```

The full pipeline, in order (needs `OPENROUTER_API_KEY` in `.env.local` and the example data in `../data`; every model script takes `--budget`):

```bash
./scripts/preprocess.sh && node scripts/style.ts
node scripts/review.ts --model google/gemini-4-neon --run r1-neon
node scripts/review.ts --model google/gemini-4-hydrogen --run r1-hydrogen
node scripts/review.ts --model google/gemini-4-hydrogen --run r3-shots-hyd --mode shots
node scripts/merge.ts --from r1-neon,r1-hydrogen,r3-shots-hyd --run r4-merge3
node scripts/audio.ts --run a1 --all && node scripts/audio.ts --fold a1 --into r4-merge3 --run r5-audio
node scripts/eval.ts --run r5-audio --repeats 3 --shuffle
node scripts/shotcards.ts --run r6-shotcards
node scripts/merge.ts --mode v2 --from r1-neon,r1-hydrogen,r3-shots-hyd --audio a1 --run r6-v2-merged
node scripts/check.ts --from r6-v2-merged --run r6-v2
node scripts/grade.ts --stage prepass && node scripts/grade.ts --stage grade && node scripts/grade.ts --stage second
node scripts/tests.ts --run tests-c1 && node scripts/tests-run.ts --run tests-r1
node scripts/cast.ts && node scripts/canon.ts && node scripts/memory.ts --run m1
node scripts/report.ts && node scripts/runs.ts
node scripts/export.ts --run r6-hybrid --matches maj --track t2 --memory m1
```

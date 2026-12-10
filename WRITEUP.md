# Cut review: an AI first pass for microdrama cuts

The tool reviews every cut of an episode before a strategist watches it. It writes timecoded notes in the strategists' own style and follows each note from one cut to the next. It also keeps per-series memory of what strategists asked for, and it is graded against the 143 notes your strategists left on the five example episodes.

## What a strategist sees

- **Episodes:** each series and episode, with every cut from v1 to the latest.
- **A cut** (works on a phone too, with the player pinned above the notes): the vertical player next to the notes, with a filmstrip timeline underneath that has one thumbnail per detected shot and one lane of note markers each for the AI and the strategists. Keys: K play, J/L ±2s, arrows step one frame, N/P jump to the next or previous note.
  - *AI review:* a verdict plus notes. Each note has a timecode, a severity, a kind and a concrete fix. If a strategist wrote the same note, it is shown underneath. A strategist can mark each note Keep or Dismiss (Y/X on the note under the playhead), copy the kept notes with timecodes, or download the whole review as CSV with their decisions.
  - *Strategists:* their notes, each marked with whether the AI caught it.
  - *Side by side:* what both caught, what the AI missed, and what only the AI raised.
  - *From vN-1:* every note from the previous cut, located in this cut and grouped into still there, changed (your call), fixed, or cut. Each has one sentence of evidence.
  - *Series:* the cast sheets and the standing rules learned from earlier episodes.
- **How it scores:** every number below, with the method.

## Pipeline (offline, `scripts/`)

1. **Preprocess:** a 540×960 proxy per cut, ffmpeg scene-change shot detection, and one keyframe per shot. The shot list goes into every prompt so the model can pin notes to a shot (median timecode error is 1.6s).
2. **House guide:** the 143 notes are tagged into 13 kinds, and a model distils them into a review guide (tests to apply, voice, what strategists ignore, example notes). The guide for each series is built **only from the other three series' notes**, so grading never sees its own answers.
3. **Review:** three passes per cut, each with the video and its audio, the series bible, the cast reference images and the shot list.
   - Gemini 4 Neon watches it through.
   - Gemini 4 Hydrogen watches it through.
   - Hydrogen also goes shot by shot through a seven-question strategist checklist.
   - Claude Sonnet then merges the passes. It clusters duplicates, keeps the most specific wording, drops vague notes, ranks issues several passes raised above the rest, and caps density at about 12 notes a minute.
   - **Audio pass:** the soundtrack alone (no picture) goes to Gemini 4 Hydrogen with ffmpeg-measured silences and per-second loudness. It transcribes every line, then writes only voice notes: wrong emotion, robotic or pause-less delivery, wrong stress, rushed lines, VO too quiet. Up to eight per cut are added to the merged review, marked "from the audio pass" in the app. About $0.08 a cut.
4. **Tracking v→v+1:** frame-level alignment (DTW over 4fps thumbnails) finds footage the editor reused unchanged. A video model then watches both cuts and places every old note in the new cut. Every note it wants to close is re-checked on two 8-second clips by a model told to assume nothing changed unless it can point at the difference. Notes on acting, voice, pacing, character and story beats are never auto-closed: they go to "changed, your call".
5. **Series memory:** after an episode, the strategists' notes become checkable standing rules ("Malphas must stay dominant, mysterious, teasing, never ordinary"). Later reviews check against them.
6. **Export:** everything is precomputed into `src/data/catalog.json`. The deployed app makes no model calls and holds no API key.

## Results (5 episodes, 12 cuts with notes, 143 strategist notes)

Grading: for each strategist note, Claude Sonnet decides whether an AI note is the **same note** (same problem, same moment), **related** (same moment, different problem) or absent. Only "same" counts. I read 20 of the grader's matches by hand: 14 were clearly the same note, 5 were arguable and 1 was wrong. An earlier, looser grader scored the same reviews almost twice as high, so I dropped it.

| Setup | Same note | Same moment | AI notes | Time error | Cost, 12 cuts |
|---|---|---|---|---|---|
| **Three passes merged + audio pass (shipped)** | **30%** (43/143) | **61%** | 450 | 1.8s | $9.71 |
| Three passes merged | 27% (39/143) | 55% | 371 | 1.6s | $8.75 |
| Hydrogen, shot by shot | 20% | 57% | 413 | 1.4s | $1.56 |
| Gemini 4 Neon, one pass | 20% | 48% | 302 | 2.4s | $4.25 |
| Gemini 4 Hydrogen, one pass | 18% | 46% | 261 | 2.6s | $1.51 |
| Gemini 3.8 Flash, one pass | 5% | 27% | 133 | 1.3s | $0.56 |
| Audio pass alone (voice only) | 5% | 20% | 84 | 3.5s | $0.96 |

The shipped row is graded from each pass's own grades: every note keeps the grade it got when its pass was judged. Re-judging the longer combined list in one go gave 24–29%. That is the grader's run-to-run noise, a few points either way, and worth keeping in mind for every row.

- **Same-note recall is 30%.** That sounds low, but strategist density varies about tenfold: one strategist left 38 notes on a 90-second cut and another left one note on a whole cut. The more useful figure for the product is that the AI marks **61% of the moments a strategist stopped at**, so the strategist lands on the right shot.
- **By kind:** it is strongest on clarity and story logic (12/25 clarity, 4/8 story beat). Voice delivery was the biggest miss for the picture passes (2/17); the audio pass alone catches 6/17. It is weakest on character drift from earlier episodes (0/6) and the AI look (0/7). It raises AI-look notes, just not on the shots strategists picked.
- **Precision against strategists is low (10%).** That number undersells the AI, because strategists write the notes that matter most to them that day, not every problem. The "Only the AI raised" list on each cut shows these notes, and many of them are real issues: continuity breaks, garbled on-screen text, wrong-room geography.
- **Tracking:** 142 notes were carried across 11 cut pairs. The tracker closed 55 (38 fixed, 17 cut), marked 53 "changed, your call" and kept 34 open. The only ground truth is indirect: notes strategists raised again on the next cut were certainly not fixed. A single pass kept only 4 of those 17 open. With the two-step check and taste notes held back, **13 of 17 stay open**, and the 4 wrongly closed are the main thing to fix.
- **Series memory:** Demon King Ep06 reviewed with rules from Ep04 got 5/20 strategist notes, against 2/20 without. That points the right way, but it is one episode pair, which is not a claim.
- **Cost:** about $0.81 per cut with the shipped setup and about four minutes, mostly waiting on the video model. A single Hydrogen pass costs $0.13 and catches about two thirds as much. The whole build, every experiment included, cost about $27.

## Decisions worth flagging

- **Grading honesty first.** Leave-one-series-out guides, a strict grader, a hand audit, and dropping the flattering numbers once the audit showed the grader was too lenient.
- **Taste stays with the strategist.** The tracker never closes a note about acting, voice, pacing or character on its own, because an editor changing a shot is not the same as the strategist being happy with it. This one rule turned "1 of 4 repeated notes kept open" into "13 of 17".
- **A separate ear.** The video passes write about what they see. Giving the soundtrack to a model that hears nothing else, with pauses and loudness measured, tripled voice-delivery hits for about $0.08 a cut.
- **Several cheap passes, merged.** Neon, Hydrogen and the shot-by-shot pass miss different things. Merging them beat the best single pass by 7 points (27% vs 20%) without flooding the editor: the merged review has about as many notes as one pass.
- **Precomputed, private deploy.** The example material is internal, so everything, media included, sits behind one password, and the build holds no model key.

## What I'd do next

1. **Calibrate per strategist.** Density and focus differ a lot between strategists. Let each one's past notes set the cap and the emphasis.
2. **Teach the audio pass each character's voice.** It now catches 6 of 17 voice notes. Giving it a reference line per character from earlier episodes would let it flag accent and tone drift, the voice notes it still misses.
3. **Use a feedback loop as training data.** Every "dismiss" or "keep" a strategist clicks on an AI note becomes training data for the merge and ranking step.
4. **Make memory editable.** Let strategists edit the series rules in the UI and version them per episode.
5. **Upload a new cut and get a review.** A queue worker runs the same pipeline in about four minutes. The scripts already do this per cut.

## Run it

```bash
pnpm install
pnpm dev            # http://localhost:3000, no password locally
# pipeline (needs OPENROUTER_API_KEY in .env.local and the example data in ../data)
./scripts/preprocess.sh
node scripts/style.ts
node scripts/review.ts --model google/gemini-4-neon --run r1-neon
node scripts/review.ts --model google/gemini-4-hydrogen --run r1-hydrogen
node scripts/review.ts --model google/gemini-4-hydrogen --run r3-shots-hyd --mode shots
node scripts/merge.ts --from r1-neon,r1-hydrogen,r3-shots-hyd --run r4-merge3
node scripts/eval.ts --run r4-merge3
node scripts/track.ts --run t1 && node scripts/verify.ts --from t1 --run t2
node scripts/memory.ts --run m1
node scripts/audio.ts --run a1 --all
node scripts/audio.ts --fold a1 --into r4-merge3 --run r5-audio
node scripts/audio.ts --union a1 --base r4-merge3 --run r5-audio && node scripts/eval.ts --run r5-audio
node scripts/report.ts && node scripts/export.ts --run r5-audio --track t2 --memory m1
```

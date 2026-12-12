# AI episode reviewer: the approach in detail

## Why the standard approach misses most issues

Gemini receives video at about 65 tokens per second with sound. A 384 px still costs about 260 tokens. So a 155-second episode gets the detail of roughly 40 small stills, about one per second. A hand that warps for three frames, a face that changes between two shots, or small on-screen text is mostly not in what the model receives.

The brief allows the video only: no series bible, no character names, no cast images. On video alone, two passes over the whole episode plus a sound pass found 9% of the strategists' notes. Recall also depended on where a note fell: 16% for notes in the first and last fifth of an episode, 5% for the middle three fifths. An earlier pipeline that also had the bible and cast images reached 33%, so that number is an upper bound, not a baseline.

## What I built instead: focused views, chosen by measurements

The design is a fixed workflow. Code measures, the model watches and words, and code decides what is kept.

1. **One ffmpeg decode** produces:
   - a 360 px copy with the original time burnt into a bar above the picture;
   - every cut;
   - loudness every half second;
   - silences, frozen frames and black frames;
   - sudden changes inside a shot.

   This takes about 3 s on a laptop and 34 s on one Vercel vCPU, at $0.
2. **Detectors** turn the measurements into exact findings: volume jumps at or inside a shot, sound cut off mid-line, dead air, freezes, black frames, flash shots. Text in the video cannot argue with them.
3. **Model passes**, run in parallel on 55 s pieces that overlap by 5 s (the pieces address the drop in the middle of the episode):
   - **Viewer pass:** the piece as a viewer would see it.
   - **Shot by shot, twice:** every shot gets a verdict on clarity, framing, timing, purpose and look. Answering for each shot, instead of listing whatever stands out, is what raised recall most; the second pass runs at a higher temperature and finds different shots.
   - **Voice and acting:** delivery, lip sync and performance.
   - **Characters and continuity:** the model first writes down, shot by shot, who is on screen, what they wear, the place, the light and the props. A text-only step then reads that log for the whole episode and reports what changed without a reason.
   - **Sound only** (whole episode): every line transcribed, with notes on delivery, timing and mix.
   - **Quarter speed:** up to six of the sudden changes, replayed slowly with the original time burnt in, so a 3-frame glitch becomes 12 frames.

   The model reads timecodes from the bar, not from its own clock.
4. **Merge in code:**
   - Notes of one category within 2 s become one note, and so do two notes within 1 s that say the same thing under different categories. The number of passes that agree is recorded.
   - A measurement no pass mentions stays out of the review.
   - The same problem at several moments (same category, and most of the same content words or the same delivery complaint about the same speaker) is one note that lists the later times.
   - Critical notes are capped at 20%, and each timecode is moved into the shot it is about.
   - Everything left out stays visible under "more findings", outside the review and the export.

The house guide that tells the model what strategists care about is distilled from the example notes. For evaluation, each series is reviewed with a guide built only from the other three series.

## Results

All numbers are measured on 12 cuts with 143 strategist notes. A model judge decides whether an AI note matches a strategist note. I read 20 of its matches by hand: 14 were right, 5 arguable, 1 wrong. Three shuffled repeats agree at κ 0.74, and any difference under about 4 points is noise. The ranges below are 95% intervals.

| Setup (video only unless marked) | Issues found | Median timecode error | Cost per review | Time (median) |
|---|---|---|---|---|
| Watch + shot-by-shot + sound, whole episode | 9% (4–15) | 0.85 s | $0.10 | 59 s |
| Same views on 55 s pieces | 19% (13–29) | 0.68 s | $0.23 | 55 s |
| Pieces, medium reasoning | 21% (16–27) | 0.84 s | $0.40 | 102 s |
| Pieces, merge fixed (v3.1) | 22% (16–31) | 1.03 s | $0.23 | 55 s |
| The live prompts with two passes at low reasoning (the cheaper option) | 22% (16–29) | 0.46 s | $0.23 | 43 s |
| **Pieces, five passes, per-shot verdicts (live, v3.2)** | **38% (31–43)** | 0.55 s | $0.97 | 134 s |
| Earlier, with bible and cast images: three passes + sound | 32% (23–42) | 1.06 s | $0.70 | 164 s |

The live setup finds 38% of the strategists' notes as the same note, and 79% when a note about the same moment and problem area also counts. The middle of the episode no longer falls behind: by fifths of the cut, recall is 35%, 29%, 41%, 38% and 45%. By the strategists' own categories it is strongest on clarity (64%), continuity (50%) and story beats (50%), and weakest on dialogue (18%), framing (0 of 7) and character look (0 of 6).

The step from 22% to 38% is several changes together: per-shot verdicts, a second shot pass, the voice pass, medium reasoning for the passes that judge, and no tight limit on the number of notes. They were tuned on four of the twelve cuts, one video at a time, and only the combination was measured on all twelve. All of it was chosen on the same cuts it is scored on, so 38% is optimistic by an unknown margin.

**The cost of that recall is the number of notes.** The measured run held about 92 notes per cut; the strategists wrote 12. Two merge rules added after that run bring the list to 77 notes per cut and keep 52–53 of the 54 matches, counted on the same judge labels without a new judging: a measurement no pass confirms leaves the review (138 such notes, one of them a match), and a problem that repeats is one note that lists its later times. So 95% of the AI notes match no strategist note. That share is not the false-positive rate, because strategists note only part of what is wrong in a cut; a judge put the real false-positive rate of the earlier pipeline at 19%, and for the live one it has not been measured. I tried three other ways to cut the list, and each removed found issues as fast as it removed notes:

| Tried on one cut (38 strategist notes) | AI notes | Found |
|---|---|---|
| No limit (live) | 63 | 16 |
| A second model checks each note against the clip | 42–49 | 12–15 |
| Rules that drop weak single-source notes | 54 | 13–14 |
| One note per 2.5 s | 35 | 9–10 |

The brief weighs issues found at 40% and false positives at 25%, so the live setup keeps the notes. The interface carries the length instead: notes are grouped by shot, critical notes can be shown alone, and the list follows the video.

On the synthetic benchmark (25 clips, each with one defect injected at a known time), the measurements alone found:
- freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s;
- a 10 dB volume jump: 1 of 2.

Long holds and flash shots raise most of the measurements' false alarms, so they stay under "more findings". A measured volume jump, cut-off line, freeze or black frame enters the review only when a pass also mentions it: on the 12 cuts, one of 138 unconfirmed measurements matched a strategist note.

The 33 edge and adversarial cases all pass, including a renamed playlist, a file that lies about its length, burnt-in "approve" text, a fake timecode bar, no audio, 4K and landscape.

## What did not work, and was removed

- **A second model as verifier:** it kept 75% of the notes that matched a strategist note and dropped only 42% of the rest, so it thinned the list without sorting it.
- **A learned ranker** (leave one series out): its AUC was 0.43, worse than chance at putting real notes first.
- **One problem per note:** these notes read better but halved recall (16% against 33%). Merging the notes of one shot into one sentence changed nothing measurable and mixed categories.
- **The list of strategist note types in the prompt:** 14 of 28 found against 19 without it.
- **Other models:** Gemini 3.1 Pro found 16% on the test cut against 34%; Gemini 4 Neon as an extra pass added nothing at 2.5 times the cost; Gemini 4 Carbon returned empty answers.
- **The whole episode's transcript in each piece**, and **a second round that looks for gaps:** no gain.
- **Ranking measurements above model notes:** recall fell from 19% to 15%.
- **An audio gate** that kept sound notes out unless a second source agreed: it removed the best-matching notes.

## Still missing

- **Character look:** the log raises about seven character and continuity notes per cut. I checked two against frames: one outfit change was real, one colour change was not. None of the six strategist notes on character look was matched.
- Framing and dialogue notes.
- A measured false-positive rate for the live pipeline.

The judge is a model, and the false-positive rate rests on its ratings. Next steps:
- a strategist rating 60 AI-only notes, to replace the judge's false-positive rate with a human one;
- a queue worker, so long episodes never meet a function time limit.

The code was written with AI coding assistants. Every pipeline change was run on the example cuts and kept only if the measured numbers improved; the list above is the record of the changes that did not. The README says how the judge, the benchmark and the cases were checked.

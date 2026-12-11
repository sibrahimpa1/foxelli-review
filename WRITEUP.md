# AI episode reviewer: write-up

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
3. **Model views**, run in parallel:
   - **Watch:** the episode as a viewer would see it, in 55 s pieces that overlap by 5 s. The pieces address the drop in the middle of the episode.
   - **Shot by shot:** the same pieces again, against a strategist checklist.
   - **Sound only:** the soundtrack with the measured silences. Every line is transcribed, and notes cover delivery, timing and mix.
   - **Quarter speed:** up to six of the sudden changes, replayed at quarter speed with the original time burnt in, so a 3-frame glitch becomes 12 frames.

   The model reads timecodes from the bar, not from its own clock.
4. **Merge in code:**
   - Notes of one category within 2 s become one note, and the number of views that agree is recorded.
   - The review holds at most one note per 5 s, and critical notes are capped at 20%.
   - Each timecode is moved into the shot it is about.
   - Everything cut stays visible under "more findings", outside the review and the export.

The house guide that tells the model what strategists care about is distilled from the example notes. For evaluation, each series is reviewed with a guide built only from the other three series.

## Results

All numbers are measured on 12 cuts with 143 strategist notes. A model judge decides whether an AI note matches a strategist note. I read 20 of its matches by hand: 14 were right, 5 arguable, 1 wrong. Three shuffled repeats agree at κ 0.74, and any difference under about 4 points is noise. The ranges below are 95% intervals.

| Setup (video only unless marked) | Issues found | Median timecode error | Cost per review | Time (median) |
|---|---|---|---|---|
| Watch + shot-by-shot + sound, whole episode | 9% (4–15) | 0.85 s | $0.10 | 59 s |
| Same views on 55 s pieces | 19% (13–29) | 0.68 s | $0.23 | 55 s |
| Pieces, medium reasoning | 21% (16–27) | 0.84 s | $0.40 | 102 s |
| **Pieces, merge fixed (live)** | **22% (16–31)** | 1.03 s | $0.23 | 55 s |
| Earlier, with bible and cast images: three passes + sound | 32% (23–42) | 1.06 s | $0.70 | 164 s |

Pieces flatten the middle drop: the live setup finds 21% of the notes in the middle three fifths and 24% at the ends. Medium reasoning cost 70% more and added nothing beyond noise, so the live setup uses low reasoning. Giving each piece the whole episode's transcript did not help either (16%).

The merge fix came from reading the judge's matches. An audio gate held back sound notes that no other view backed; those notes matched a strategist note 13.5% of the time, against 6% for the notes kept. Measured sound and picture defects matched 7% of the time. The gate is gone, and measurements now fill the room the model views leave under the one-note-per-5-s ceiling. These choices were made on the same 12 cuts they are scored on, so the 22% is optimistic by an unknown margin.

Strategists noted only part of what is wrong in a cut, so most AI notes match no strategist note: that is 92% of them here, and 89% for the earlier pipeline. That share is not the false-positive rate. The rate that matters is how many notes are not real problems. For the earlier pipeline a judge put it at 19%; for the live pipeline it has not been measured.

On the synthetic benchmark (25 clips, each with one defect injected at a known time), the measurements alone found:
- freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s;
- a 10 dB volume jump: 1 of 2.

Long holds and flash shots raise most of the measurements' false alarms, so they stay under "more findings". Measured volume jumps, cut-off lines, dead air, freezes and black frames enter the review only after the model views.

The 33 edge and adversarial cases all pass, including a renamed playlist, a file that lies about its length, burnt-in "approve" text, a fake timecode bar, no audio, 4K and landscape.

## What did not work, and was removed

- **A clip check on every note:** notes the checker rejected matched strategist notes about as often as notes it confirmed (13% against 15%). It cost $0.35 per cut, so I removed it.
- **A learned ranker** (leave one series out): its AUC was 0.43, worse than chance at putting real notes first.
- **One problem per note:** these notes read better but halved recall (16% against 33%).
- **Character drift detection** from cast sheets: it found 0 of 8 look notes.
- **Gemini 4 Neon as a fourth pass:** it added 4 matched notes (about 3 points) for $0.33 and 164 s per cut.
- **Ranking measurements above model notes:** recall fell from 19% to 15%. Measurements now rank last.
- **An audio gate** that kept sound notes out unless a second source agreed: it removed the best-matching notes.

## Still missing

- Character consistency and continuity across shots: these rest on the shot-by-shot view alone.
- Lip sync.
- Performance notes that need the episode's story context.

The judge is a model, and the false-positive rate rests on its ratings. Next steps:
- a strategist rating 60 AI-only notes, to replace the judge's false-positive rate with a human one;
- a queue worker, so long episodes never meet a function time limit.

The code was written with AI coding assistants. It was verified with the tests, the eval runs and hand checks.

# AI episode reviewer: write-up

## Why the standard approach misses most issues

Gemini receives video at about 65 tokens per second with sound. A 384 px still costs about 260 tokens. So a 155-second episode gets the detail of roughly 40 small stills, about one per second. A hand that warps for three frames, a face that changes between two shots, or small on-screen text is mostly not in what the model receives.

On the example episodes, one pass over the whole episode found 18% of the strategists' notes. Recall also depended on where a note fell: 51% for notes in the first and last fifth of an episode, 23% for the middle three fifths. All three picture passes showed the same pattern.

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
   - A sound-only note needs a picture view or a measurement behind it.
   - The review holds at most one note per 5 s, and critical notes are capped at 20%.
   - Each timecode is moved into the shot it is about.
   - Everything cut stays visible under "more findings", outside the review and the export.

The house guide that tells the model what strategists care about is distilled from the example notes. For evaluation, each series is reviewed with a guide built only from the other three series.

## Results

All numbers are measured on 12 cuts with 143 strategist notes. A model judge decides whether an AI note matches a strategist note. I read 20 of its matches by hand: 14 were right, 5 arguable, 1 wrong. Three shuffled repeats agree at κ 0.74, and any difference under about 4 points is noise. The ranges below are 95% intervals.

| Setup | Issues found | False positives | Median timecode error | Cost per review |
|---|---|---|---|---|
| One whole-episode pass | 18% (11–27) | – | 2.54 s | $0.12 |
| Three picture passes + sound | 33% (24–44) | 23% | 1.73 s | $0.70 |
| Same, one note per 5 s, clamped into the shot | 32% (23–42) | 19% (13–26) | 1.06 s | $0.70 |
| **v3 live pipeline** (chunked views, quarter-speed view, detectors, low reasoning) | *pending the final run* | | | |

On the synthetic benchmark (25 clips, each with one defect injected at a known time), the measurements alone found:
- freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s;
- a 10 dB volume jump: 1 of 2.

The measurements also raise 3 false alarms per minute, which is why a measurement alone never enters the review.

The 33 edge and adversarial cases all pass, including a renamed playlist, a file that lies about its length, burnt-in "approve" text, a fake timecode bar, no audio, 4K and landscape.

## What did not work, and was removed

- **A clip check on every note:** notes the checker rejected matched strategist notes about as often as notes it confirmed (13% against 15%). It cost $0.35 per cut, so I removed it.
- **A learned ranker** (leave one series out): its AUC was 0.43, worse than chance at putting real notes first.
- **One problem per note:** these notes read better but halved recall (16% against 33%).
- **Character drift detection** from cast sheets: it found 0 of 8 look notes.
- **Gemini 4 Neon as a fourth pass:** it added 4 matched notes (about 3 points) for $0.33 and 164 s per cut.
- **Detectors in the main list:** they put 289 findings on the 12 cuts, and only 3 sat near a strategist note about the same thing. Measurements now enter the review only when a model view agrees.

## Still missing

- Character consistency and continuity across shots: these rest on the shot-by-shot view alone.
- Lip sync.
- Performance notes that need the episode's story context.

The judge is a model, and the false-positive rate rests on its ratings. Next steps:
- a strategist rating 60 AI-only notes, to replace the judge's false-positive rate with a human one;
- a queue worker, so long episodes never meet a function time limit.

The code was written with AI coding assistants. It was verified with the tests, the eval runs and hand checks.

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
   - **Dialogue** (added after the measured run): the words only. It gets the transcript from the sound-only pass and reads it against the picture, line by line: unclear, contradicting, stiff or missing lines.
   - **Characters and continuity:** the model first writes down, shot by shot, who is on screen, what they wear, the place, the light and the props. A text-only step then reads that log for the whole episode and reports what changed without a reason.
   - **Sound only** (whole episode): every line transcribed, with notes on delivery, timing and mix.
   - **Quarter speed:** up to six of the sudden changes, replayed slowly with the original time burnt in, so a 3-frame glitch becomes 12 frames.

   The model reads timecodes from the bar, not from its own clock.
4. **Merge in code:**
   - Notes of one category within 2 s become one note, and so do two notes within 1 s that say the same thing under different categories. The number of passes that agree is recorded.
   - A measurement no pass mentions stays out of the review.
   - A note on the words of a line stays a note of its own, unless another pass says the same thing at that moment.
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
| **Pieces, five passes, per-shot verdicts (measured run, v3.2)** | **38% (31–43)** | 0.55 s | $0.97 | 134 s |
| Earlier, with bible and cast images: three passes + sound | 32% (23–42) | 1.06 s | $0.70 | 164 s |

The live setup finds 38% of the strategists' notes as the same note, and 79% when a note about the same moment and problem area also counts. The middle of the episode no longer falls behind: by fifths of the cut, recall is 35%, 29%, 41%, 38% and 45%. By the strategists' own categories it is strongest on clarity (64%), continuity (50%) and story beats (50%), and weakest on dialogue (18%), framing (0 of 7) and character look (0 of 6).

The step from 22% to 38% is several changes together: per-shot verdicts, a second shot pass, the voice pass, medium reasoning for the passes that judge, and no tight limit on the number of notes. They were tuned on four of the twelve cuts, one video at a time, and only the combination was measured on all twelve. All of it was chosen on the same cuts it is scored on, so 38% is optimistic by an unknown margin.

**The cost of that recall is the number of notes.** The measured run held about 92 notes per cut; the strategists wrote 12. So 95% of the AI notes match no strategist note. That share is not the false-positive rate, because strategists note only part of what is wrong in a cut. Three merge rules added after that run bring the list to 74 notes per cut and keep 52–53 of the 54 matches, counted on the same judge labels without a new judging: a measurement no pass confirms leaves the review (138 such notes, one of them a match), so does a change that only the character log reports (46 notes, no match), and a problem that repeats is one note that lists its later times.

**A pass for the dialogue, added after the measured run.** The passes above found 5 of the 21 strategist notes about the wording of a line. A pass that reads only the words was written without reading those notes and then run on all 12 cuts: 90 notes at $0.14 per cut. Judged on their own, 11 match a strategist note and 5 of those are notes the other passes miss. Merged by time, 64 of the 90 disappeared into another pass's note about the same moment, which kept its own sentence, and only 2 of the 5 survived. So a dialogue note now joins another note only when both say the same thing. Re-run from the call cache with that rule, the list is 79 notes per cut instead of 74 and holds 57 matches instead of 52 (40% of the strategists' notes), counted on the saved judge labels plus a judging of the new notes. All 5 new matches are in the two series whose strategists comment on lines; on a third series the pass matched nothing. The measurement of the pass and its judging cost $2.04.

**How many notes are wrong.** Measured on the list before the dialogue pass. `scripts/evals/accuracy.ts` takes 26 notes per cut from those that match no strategist note (312 of 774) and asks a model rater whether what each says is true. The rater sees a 9-second clip around the note, with sound; character and continuity notes, and claims the clip cannot settle, are rated on the whole cut. Measured notes are not sent to it, since it cannot measure loudness by ear, and count as true.

| Rated | Notes | Share |
|---|---|---|
| Correct | 192 | 62% |
| Incorrect: the thing described is not there | 106 | 34% |
| True but minor | 13 | 4% |
| Could not tell | 1 | |

With matched and measured notes counted as true, about 30% of the whole list is incorrect (95% CI 23–36%, bootstrap over cuts) and 34% is incorrect or minor. By category the incorrect share is 44% for audio, 39% for performance, 36% for continuity, 32% for visual defects, 27% for story and 26% for editing. Notes from the voice pass alone are wrong 51% of the time and lip-sync claims 54%; they stay, because the voice pass alone also finds 7 of the 54 matches. The first run of this check still held the notes only the character log wrote: 15 of 16 were rated wrong, which is why the merge now leaves them out.

The rater is the reviewer's own model, so it shares its blind spots, and nothing checks the notes it rated correct. I compared five of its "incorrect" ratings with frames: three were clearly right, one probably, and one could not be decided from stills.

**The control: the rater on notes a strategist confirmed.** The same rater graded 32 notes that match a strategist note, on the clip only. It rated 17 correct, 6 wrong, 2 minor and could not tell on 7. So it rejects 24% of the notes a strategist confirmed (6 of 25 decided), against 34% of the others. Three of the six are voice notes where it heard a normal delivery and the strategist did not. Two things follow. The 30% above is an upper estimate: if the rater caught every wrong note, the real share among unmatched notes would be about 13%. And the rater cannot be the filter that leaves only correct notes: it would remove a third of the list and about a quarter of the matches. It is used only where it was nearly unanimous and no match was at stake, the notes that the character log alone wrote. Both checks together cost $1.83.

I tried three other ways to cut the list, and each removed found issues as fast as it removed notes:

| Tried on one cut (38 strategist notes) | AI notes | Found |
|---|---|---|
| No limit (live) | 63 | 16 |
| A second model checks each note against the clip | 42–49 | 12–15 |
| Rules that drop weak single-source notes | 54 | 13–14 |
| One note per 2.5 s | 35 | 9–10 |

The brief weighs issues found at 40% and false positives at 25%, so the live setup keeps the notes. The interface carries the length instead: notes are grouped by shot, critical notes can be shown alone, and the list follows the video.

**Where to begin.** The list cannot be cut, but it can say where to start. Which kind of note a strategist is most likely to have written was learned on three series and tried on the fourth, for each series in turn: story and clarity notes came first every time. "Start here" lists 15 notes per cut, story first and critical before the rest. On the 12 cuts those 15 held 21 of the 53 matches before the dialogue pass, where 15 picked at random held 11; with the dialogue notes in the list they hold 18 of 57, against 12. That is 13% of the strategists' notes, below the baseline, so they are a shortlist on top of the full review and not a replacement for it. The number of passes that agree on a note, its severity alone and its source gave no such order.

On the synthetic benchmark (25 clips, each with one defect injected at a known time), the measurements alone found:
- freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s;
- a 10 dB volume jump: 1 of 2.

Long holds and flash shots raise most of the measurements' false alarms, so they stay under "more findings". A measured volume jump, cut-off line, freeze or black frame enters the review only when a pass also mentions it: on the 12 cuts, one of 138 unconfirmed measurements matched a strategist note. A change only the character log reports is treated the same way.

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

- **Character look:** the log raises about seven character and continuity notes per cut, and a rater called 15 of 16 of the ones no other pass confirmed wrong, so they now stay under "more findings". I checked two against frames: one outfit change was real, one colour change was not. None of the six strategist notes on character look was matched.
- Framing notes (0 of 7 found).
- A human false-positive rate. The measured one rests on a model rater.

The judge is a model, and the false-positive rate rests on its ratings. Next steps:
- a strategist rating 60 AI-only notes, to replace the judge's false-positive rate with a human one;
- a queue worker, so long episodes never meet a function time limit.

The code was written with AI coding assistants. Every pipeline change was run on the example cuts and kept only if the measured numbers improved; the list above is the record of the changes that did not. The README says how the judge, the benchmark and the cases were checked.

# AI episode reviewer: the approach in detail

## Why the standard approach misses most issues

Gemini receives video at about 65 tokens per second with sound. A 384 px still costs about 260 tokens. So a 155-second episode gets the detail of roughly 40 small stills, about one per second. A hand that warps for three frames, a face that changes between two shots, or small on-screen text is mostly not in what the model receives.

The brief allows the video only: no series bible, no character names, no cast images. On video alone, two passes over the whole episode plus a sound pass found 9% of the strategists' notes. Recall also depended on where a note fell: 16% for notes in the first and last fifth of an episode, 5% for the middle three fifths. An earlier pipeline that also had the bible and cast images reached 33%, so that number is an upper bound, not a baseline.

## What I built instead: focused views, chosen by measurements

The design is a fixed workflow. Code measures, the model watches and words, an editor call chooses the review, and code applies its choice.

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
   - What this leaves is the list of candidates, about 79 per cut.
5. **Edit, one call:** the model gets the whole 360 px copy, the house guide, the shot list, the transcript and every candidate (timecode, category, how many passes reported it, text, fix). It is asked to:
6. **Check, blind:** while the passes run, two observers (Gemini 4 Hydrogen and Gemini 4 Neon) describe each piece with sound: every line with its delivery, audibility and whether the mouth moves, the sound, every shot, anything odd. They get no note and no house guide, so they cannot agree with a note out of politeness. A third call writes a neutral summary of the whole episode for story notes. After the edit, one text call per piece compares each note of the two lists with the descriptions, claim by claim, and code applies the verdicts.
   - check each candidate against the video and name the ones it cannot see or hear;
   - write one note per problem, also when the candidates for it sit at different times or under different categories;
   - keep what this studio's strategists would write (an unclear line or moment first, then lines, acting, shots, character look and plainly AI-made shots; sound levels, lip-sync and background details only when any viewer would be thrown);
   - reword each kept note as one sentence of at most 25 words, with a fix of at most 12;
   - put in the review the notes it would send if it could send only those, the most important first; the ceiling is one note per 6 s, between 10 and 24;
   - put in a second list every other problem that is really in the video, not covered by a note, and fixable in one shot or one line, under the same ceiling.
   Code applies the answer. A note keeps the timecode, category and evidence frames of the candidate it is placed at; the later moments of the same problem are listed with it; critical notes are capped at one in four, in the editor's order. A note the review has no room for moves to the second list, and a note there is never critical. Every candidate is in one of the two lists or listed below them as a repeat, too small to act on, not found in the video, or an unconfirmed measurement. An id the model made up is ignored, an answer with no usable note counts as a failure, and a failed editor returns the candidates with a notice.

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

The brief weighs issues found at 40% and false positives at 25%, so the first version kept the notes. The interface carried the length instead: notes are grouped by shot, critical notes can be shown alone, and the list follows the video.

**Where to begin** (shown only when a review has 20 notes or more, that is, when the editor did not run). The list could not be cut in code, but it could say where to start. Which kind of note a strategist is most likely to have written was learned on three series and tried on the fourth, for each series in turn: story and clarity notes came first every time. "Start here" lists 15 notes per cut, story first and critical before the rest. On the 12 cuts those 15 held 21 of the 53 matches before the dialogue pass, where 15 picked at random held 11; with the dialogue notes in the list they hold 18 of 57, against 12. That is 13% of the strategists' notes, below the baseline, so they are a shortlist on top of the full review and not a replacement for it. The number of passes that agree on a note, its severity alone and its source gave no such order.

**The editor, added after the first feedback.** The feedback on the first version: the notes were all over the place, and some were irrelevant. Reading the review of a fresh 130 s episode showed why. Of 62 notes, the same problem was written up to four times by different passes at different moments, a measured volume jump was marked critical, and some notes were cut off at a full stop inside a quoted line. The saved judge labels said the same from the other side: 7% of the 953 notes on the 12 cuts match a strategist note as the same note and 14% as the same or a related one; the 58 notes that carried a measurement matched none; and a note more passes agreed on was not more likely to match (16%, 11% and 6% as the same or a related note, for one, two and three passes), so no rule on sources or categories could pick the good ones.

The editor step (5 above) was written on three cuts of two series and then run on all twelve. Judged by the same model judge, majority of three shuffled repeats:

| Shown to the reviewer | Notes per cut | Notes that match a strategist note (same / same or related) | Strategist notes found (same / same or related) |
|---|---|---|---|
| All candidates (the first version) | 79 | 7% / 14% | 40% / 76% |
| Edited review alone (v4.0) | 17 | 12% / 31% | 16% / 43% |
| **Review and smaller notes (v4.1; live adds the second look)** | **18 + 18** | **10% / 22%** | **30% / 66%** |

By series group: on the three cuts the prompt was written on, the edited notes match at 24% / 65% (the candidates there: 14% / 29%); on the other nine at 8% / 20% (candidates: 4% / 9%). Most of those nine are late versions with one to three strategist notes, so a review of 15 notes cannot score high there. The median timecode error of the 23 same-note matches is 1.2 s: a merged note sits where the problem first shows, which is not always where the strategist put it. The editor costs $0.08 and takes 42 to 85 s.

What was tried on the way, each on the three tuning cuts unless noted:

| Tried | Result |
|---|---|
| Medium reasoning and a verdict for every candidate | 218 s and $0.24 per cut, hit the output limit, and kept volume and background notes: 2 matches of 19, the same as picking at random. Low reasoning and a prompt that names what strategists write: $0.08 and about a minute |
| A ceiling of one note per 10 s | 13 notes per cut, 9 of 72 strategist notes on the saved labels. With a loose ceiling the editor stopped at 15 to 18 by itself and found 15 |
| The editor without the video (candidates, shot list and transcript only) | 37 s instead of 60 s, but 31% of its notes matched instead of 50%. Kept only as the fallback when under 110 s remain |
| A stronger model as the editor (Gemini 4 Neon) | The same result on the saved labels (48% of its notes matched, against 46%) at 2.7 times the cost and 94 s. Not used |
| A short review of the editor's first 8 to 12 notes, the rest below as "smaller notes" (all 12 cuts) | The first notes matched no more often than the whole list (14% against 16% as the same note, on the saved labels), so the split lost found notes (19 against 33) and bought no precision. Dropped. The second list of v4.1 is a different thing: it adds notes the editor had left out, it does not split its list |

**Wrong notes after the edit.** The model rater used above watched the video around all 184 edited notes that are not measurements. Of the 161 that match no strategist note it called 50 incorrect (31%; before the edit 34%). With matched and measured notes counted as true that is about 25% of the review (95% CI 21–29%), against 30% (23–36%) before: inside the noise. The editor removes repeats and trivia; it does not remove errors, although its prompt asks it to check each candidate against the video. The rater's own error stays large: it called 6 of the 23 notes a strategist confirmed incorrect, and reading those six, the note was right in at least five (the rater saw a 9 s clip, or objected to one detail). So the rater is still not usable as a filter, and the real share of wrong notes is below 25% by an unknown margin. Counts are in `evals/accuracy-edited.json`.

**Rough cuts and late cuts.** On the 7 cuts where the strategist wrote 10 or more notes, 47% of the edited notes are the same as or related to a strategist note (18% the same). On the 5 late cuts with 1 to 7 strategist notes it is 7% (2%), because the editor still writes about 15 notes there. Four signals were checked for a way to shorten the review on a clean cut or to put the right notes first, each against the judge's labels and the rater's verdicts:

| Signal | Same or related, by group | Rated wrong, by group |
|---|---|---|
| The editor's order (notes 1–4, 5–8, 9–12, later) | 29%, 33%, 25%, 35% | no difference |
| Critical or minor | 30%, 31% | 29%, 31% |
| Passes that agree (1, 2, 3, 4) | 39%, 30%, 31%, 27% | 33%, 27%, 33%, 38% |
| A quoted line that is not in the transcript | 27% against 31% | 18% against 30% (they are on-screen text, read correctly) |

None separates the notes. Category does a little: story and editing notes are the same as a strategist note 20% and 18% of the time, audio, continuity and picture notes 0 to 3%, but those categories are in the brief, so they stay. What would help is not in the video: which version this is and what was already accepted.

**The second list (v4.1).** The review alone fell below the brief's baseline on the heaviest criterion, so I traced where the matches went, on the three tuning cuts only. The candidates there match 30 of 72 strategist notes as the same note; the review kept 11. Of the 19 lost, 13 were candidates the editor had called too small to act on (a line said too flat, a reaction cut before it lands, a voice-over to remove), 3 were folded into a broader note and 2 were kept with a different point. Two things followed. The editor's prompt now says that these short notes belong in a review when they are true, and that a note about a line contradicting the picture is kept only when the viewer would be lost. And the editor writes a second list: every other problem that is really there and fixable in one shot or one line.

Judged once, both lists together, on all 12 cuts (majority of three shuffled repeats): 36 notes per cut (18 + 18), 43 of 143 strategist notes found as the same note (30%) and 94 as the same or a related one (66%); 10% / 22% of the notes match. On the three tuning cuts 24% / 62% found, on the other nine 37% / 69%. Inside that run the review notes match more often than the smaller ones (13% / 24% against 7% / 19%), so the split carries some signal, where the editor's order inside one list carried none. The review's own share in that run (19% / 36% found) is a lower bound, since the judge gives each strategist note to one AI note across both lists. On rough cuts 35% of the review notes and 29% of the smaller ones match; on late cuts 10% and 4%. Median timecode error of the 43 same-note matches: 1.45 s. The editor now costs $0.10 and takes 43 to 90 s; with an 8,000-token output limit 2 of 12 answers were cut off and repaired by a second call, so the limit is 14,000. The wrong-note rater was not run again on these lists.

One idea was dropped before any run: one problem per note. On the tuning cuts the edited notes that name two things matched as the same note more often than the single-claim ones (43% against 8%), so splitting them had nothing to gain.

**The second look (v4.2).** The rater above says the editor does not remove errors, and reading the wrong notes showed a pattern: most are claims about how a line is said ("too calmly", "flat") or about something missing ("the sound is not heard", "the line plays over a closed mouth"). The passes that write those notes are asked to find problems, and a model asked to find problems finds them. So I checked the review of the fresh episode a different way: two models described it with sound without seeing a note, and I compared the 25 notes of the two lists with the descriptions by hand. 14 hold, 4 are arguable and 7 are contradicted (a character said to speak calmly is out of breath in both descriptions; a character said to be free was just tied up).

That comparison is now a step. What was tried, on the fresh episode and two tuning cuts unless noted:

| Tried | Result |
|---|---|
| A clip of 10 to 18 s around each note, described after the editor | The same verdicts as whole 55 s pieces on 73 of 78 notes, at twice the cost and 60 to 70 s more after the editor. Not used |
| One observer, one compare call for the whole episode | Caught 3 of the 7 on the fresh episode; 2 of 9 removals questionable |
| One observer, claim by claim, one call per piece | Caught more, and removed a true note and an arguable one on the fresh episode |
| Two observers, a note removed only when one says the opposite and the other does not support the note | 6 of the 7 acted on in the trial, none wrong. Used |
| The same in the pipeline, any factual claim can be contradicted | 5 removed on the fresh episode: 3 right, 1 arguable, 1 wrong (a note that an action reads as careless on screen, which both observers narrated as the accident the story intends). An observer tells what happens, not how it looks |
| Only four kinds of claim can be contradicted: delivery, audibility, mouth movement, presence | 2 removed and 1 amended on the fresh episode, all right; 3 of the 7 acted on. Live |

On the three tuning cuts the live version checked 95 notes, removed 7 and took a claim out of 6. Against the saved judge labels none of the 7 was the same note as a strategist's and 3 were related ones, so strategist notes found stay at 24% as the same note and go from 62% to 58% with related ones. The removed notes are of the kind the pattern predicted: a line "said far too calmly" that both observers heard as tense and urgent, two lines "over a closed mouth" that moves, a story note that a character is never introduced where the summary has the introduction.

On production (Vercel, v4.2) the four stored reviews were made again: a 130 s episode went from 61 notes to 13 + 16 with 5 removed (and to 14 + 18 with 6 removed when uploaded as a file: the editor is a model call and does not write the same list twice), two 87 s cuts from 62 and 56 notes to 14 + 14 with 2 removed and 11 + 10 with 2 removed. A cut with nothing cached took 200 s and $1.17; none ended incomplete.

Why wrong notes remain: the check acts only on direct evidence. A note about how something looks cannot be settled from a description (the version that tried removed a true note), a note of taste has no opposite fact, and the observers sample about one frame a second and can be wrong together. What would catch the rest is not in the video: which notes the strategists accepted and which they threw away.

What this does not show: the check is not run on the other nine cuts, the observers are models and can be wrong together, and mouth movement is judged from about one frame a second. It removes a part of the wrong notes (3 of 7 on the one episode with a hand check). It costs $0.31 to $0.73 a review, about half of it the Neon observer, and its compare calls take 20 to 55 s. This work cost about $3.60 in model calls.

On the fresh 130 s episode I checked the 14 notes of its v4.0 review against frames: 13 hold, and one (a setup the note says goes nowhere) is a matter of reading. The whole editor work cost about $9.50 in model calls: $1.23 for the judge, $1.35 for the rater.

On the synthetic benchmark (25 clips, each with one defect injected at a known time), the measurements alone found:
- freezes, black frames and sound cuts: 2 of 2 each, within 0.6 s;
- a 10 dB volume jump: 1 of 2.

Long holds and flash shots raise most of the measurements' false alarms, so they stay out of the review, listed below it as unconfirmed measurements. A measured volume jump, cut-off line, freeze or black frame enters the review only when a pass also mentions it: on the 12 cuts, one of 138 unconfirmed measurements matched a strategist note. A change only the character log reports is treated the same way.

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

- **Character look:** the log raises about seven character and continuity notes per cut, and a rater called 15 of 16 of the ones no other pass confirmed wrong, so they now stay out of the review, listed below it. I checked two against frames: one outfit change was real, one colour change was not. None of the six strategist notes on character look was matched.
- Framing notes (0 of 7 found).
- A human false-positive rate. The measured one rests on a model rater.

The judge is a model, and the false-positive rate rests on its ratings. Next steps:
- a strategist rating 60 AI-only notes, to replace the judge's false-positive rate with a human one;
- a queue worker, so long episodes never meet a function time limit.

The code was written with AI coding assistants. Every pipeline change was run on the example cuts and kept only if the measured numbers improved; the list above is the record of the changes that did not. The README says how the judge, the benchmark and the cases were checked.

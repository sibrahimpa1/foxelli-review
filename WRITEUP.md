# AI episode reviewer: write-up

## The problem

Gemini receives video as roughly one small still per second, so a hand that warps for three frames or a face that changes between two shots is mostly not in what it sees. With the video alone, as the brief requires, passes over the whole episode found 9% of the strategists' notes.

## The approach: code measures, the model watches, an editor decides

A fixed workflow, not an agent: the steps are known in advance and tested one by one.

1. **Measure.** One ffmpeg decode gives a 360 px copy with the time burnt into a bar, every cut, loudness, silences, freezes and black frames. Detectors turn these into exact findings at $0.
2. **Watch.** Gemini 4 Hydrogen sees the episode in 55 s pieces: a viewer pass, two shot-by-shot passes where every shot gets a verdict, a voice and acting pass and a dialogue pass. A shot log is compared across the episode for continuity; a sound-only pass and quarter-speed replays run beside them. Timecodes are read from the bar.
3. **Merge.** Code joins notes about the same moment. About 79 candidate notes per cut remain.
4. **Edit.** One more call watches the episode with the candidates in hand and writes the review a strategist would send: one note per problem, each one sentence with a fix. Smaller true problems go to a second list; the rest stays one click away.
5. **Check.** Two other models describe the episode with sound without seeing a note; a note that says the opposite of what they heard or saw (a line "too calm" where the actor pants) is taken out, with the observer's words.

## Results

Measured on the 12 example cuts (143 strategist notes). A model judge decides whether an AI note matches a strategist note; of 20 matches I read by hand, 14 were right, 5 arguable, 1 wrong. Differences under 4 points are noise.

| Passes, before the edit | Issues found | Timecode error | Cost | Time |
|---|---|---|---|---|
| Whole episode, three passes | 9% | 0.85 s | $0.10 | 59 s |
| 55 s pieces | 22% | 1.03 s | $0.23 | 55 s |
| **Pieces, a verdict for every shot** | **38%** (95% CI 31–43) | **0.55 s** | $0.97 | 134 s |

The largest gain came from making the model answer for every shot. All 33 edge and adversarial cases pass.

## The trade-off: a review, not a list

The first version showed every candidate: 79 notes per cut, where a strategist writes 12. The feedback: notes all over the place, some irrelevant. The editor and the check answer that. Pairs are same note / same or related.

| Shown | Notes per cut | Notes matching a strategist note | Strategist notes found |
|---|---|---|---|
| All candidates (first version) | 79 | 7% / 14% | 40% / 76% |
| Edited review alone | 17 | 12% / 31% | 16% / 43% |
| **Review + smaller notes** | **18 + 18** | **10% / 22%** | **30% / 66%** |

The review alone lost recall, mostly candidates the editor called too small, so those form a second, collapsed list: both lists are under half of the candidates and find 30% (66%). The editor adds $0.10 and a minute. The check then removed 7 of 95 notes on the three tuning cuts, none a strategist had written as the same note, for $0.31 to $0.73 a review.

## Limits and next steps

- The passes were tuned on the 12 cuts they are scored on, the editor's prompt on 3 of them. On the other 9 the notes of both lists match at 8% / 15% (candidates: 4% / 9%).
- Wrong notes: a model rater calls about 25% of the review incorrect. The check removes a part (3 of 7 on a hand-checked episode); it is not measured on the other 9 cuts. Late cuts: 10% of the review matches; rough cuts: 35%.

What else was tried is in [docs/approach.md](docs/approach.md). Written with AI coding assistants; verified by tests, eval runs and hand checks.

# AI episode reviewer: write-up

## The problem

Gemini receives video as roughly one small still per second, so a hand that warps for three frames or a face that changes between two shots is mostly not in what it sees. With the video alone, as the brief requires, passes over the whole episode found 9% of the strategists' notes.

## The approach: code measures, the model watches, code decides

A fixed workflow, not an agent: the steps are known in advance, run in parallel and are tested one by one.

1. **Measure.** One ffmpeg decode gives a 360 px copy with the time burnt into a bar, every cut, loudness, silences, freezes, black frames and sudden changes inside a shot. Detectors turn these into exact findings at $0.
2. **Watch.** Gemini 4 Hydrogen sees the episode in 55 s pieces: a viewer pass, two shot-by-shot passes where every shot gets a verdict, and a voice and acting pass. A shot log (who is on screen, clothes, place, light, props) is compared across the episode for character consistency and continuity. A sound-only pass and quarter-speed replays of the sudden changes run beside them. Timecodes are read from the bar, not from the model's clock.
3. **Merge.** Code joins notes about the same moment, caps critical notes at 20% and moves each timecode into its shot. A measurement or character change no pass confirms stays under "more findings"; a repeated problem is one note with its later times.

## Results

Measured on the 12 example cuts (143 strategist notes). A model judge decides whether an AI note matches a strategist note; I read 20 of its matches by hand (14 right, 5 arguable, 1 wrong). Differences under about 4 points are noise.

| Setup (video only) | Issues found | Timecode error | Cost | Time |
|---|---|---|---|---|
| Whole episode, three passes | 9% | 0.85 s | $0.10 | 59 s |
| 55 s pieces | 22% | 1.03 s | $0.23 | 55 s |
| **Pieces, a verdict for every shot (live)** | **38%** (95% CI 31–43) | **0.55 s** | $0.97 | 134 s |

- Counting notes on the same moment and problem area, the live setup finds 79%. The largest gain came from making the model answer for every shot instead of listing what stands out.
- On synthetic clips with one injected defect, the measurements alone found freezes, black frames and sound cuts 2 of 2 times, within 0.6 s. All 33 edge and adversarial cases pass.

## The trade-off: recall costs length

The measured run held about 92 notes per cut; the strategists wrote 12, so 95% of the AI notes match no strategist note. That is not the false-positive rate, because strategists note only part of what is wrong. A model rater (the reviewer's own model, not a person) checked 312 of them against the video and called 34% wrong, about 30% of the whole list (95% CI 23–36%). That overstates it: the rater also rejected 6 of 25 notes a strategist confirmed, so it is not used as a filter. Three merge rules added since cut the list to 74 and keep 52–53 of the 54 matches (same judge labels, not judged again).

Three other ways to shorten the list, tried on one cut (63 notes, 16 of 38 found), each lost found issues as fast as notes: a second model checking every note (42–49 notes, 12–15 found), rules against weak notes (54 notes, 13–14 found) and one note per 2.5 s (35 notes, 9–10 found). The brief weighs issues found above false positives, so the list stays long and the interface carries it: a "Start here" shortlist of 15 (twice the matches of a random 15), notes grouped by shot, a list that follows the video, a critical-only filter. A two-pass setup (three environment variables) finds 22% with 46 notes per cut, at $0.23 and 43 s per review.

## Limits and next steps

- The setup was tuned on the same 12 cuts it is scored on, so 38% is optimistic by an unknown margin.
- Weakest areas: character look (0 of 6 strategist notes), framing (0 of 7) and dialogue (18%).
- Next: a strategist rates 60 AI-only notes for a human false-positive rate, and a queue worker for long episodes.

What else was tried and removed is in [docs/approach.md](docs/approach.md). The code was written with AI coding assistants and verified with the tests, the eval runs and hand checks.

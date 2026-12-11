# AI episode reviewer: write-up

## The problem

Gemini receives video as roughly one small still per second. A hand that warps for three frames, a face that changes between two shots or small on-screen text is mostly not in what the model sees. The brief allows the video only (no series bible, names or cast images). On video alone, passes over the whole episode found 9% of the strategists' notes, and 5% of those in the middle of an episode.

## The approach: code measures, the model watches, code decides

A fixed workflow, not an agent. The steps are known in advance, run in parallel and are tested one by one.

1. **Measure.** One ffmpeg decode gives a 360 px copy with the time burnt into a bar, every cut, loudness, silences, freezes, black frames and sudden changes inside a shot. Detectors turn these into exact findings at $0.
2. **Watch.** Gemini 4 Hydrogen sees the episode in 55 s pieces that overlap by 5 s:
   - a viewer pass;
   - two shot-by-shot passes, where every shot gets a verdict on clarity, framing, timing, purpose and look;
   - a voice and acting pass;
   - a shot log (who is on screen, clothes, place, light, props) that a text-only step compares across the whole episode for character consistency and continuity.

   A sound-only pass and quarter-speed replays of the sudden changes run beside them. Timecodes are read from the bar, not from the model's clock.
3. **Merge.** Code joins notes about the same moment, caps critical notes at 20% and moves each timecode into the shot it is about. A measurement that no pass mentions stays under "more findings" unless it is critical.

## Results

Measured on the 12 example cuts (143 strategist notes). A model judge decides whether an AI note matches a strategist note; I read 20 of its matches by hand (14 right, 5 arguable, 1 wrong). Differences under about 4 points are noise.

| Setup (video only) | Issues found | Timecode error | Cost | Time |
|---|---|---|---|---|
| Whole episode, three passes | 9% | 0.85 s | $0.10 | 59 s |
| 55 s pieces | 22% | 1.03 s | $0.23 | 55 s |
| **Pieces, a verdict for every shot (live)** | **38%** (95% CI 31–43) | **0.55 s** | $0.97 | 134 s |

- Counting notes on the same moment and problem area, the live setup finds 79%.
- The largest gain came from making the model answer for every shot instead of listing what stands out.
- On 25 synthetic clips with one injected defect each, the measurements alone found freezes, black frames and sound cuts 2 of 2 times, within 0.6 s.
- All 33 edge and adversarial cases pass, including a renamed playlist, a file that lies about its length and burnt-in "approve" text.

## The trade-off: recall costs length

A live review holds about 92 notes per cut; the strategists wrote 12. So 95% of the AI notes match no strategist note. That share is not the false-positive rate, because strategists note only part of what is wrong in a cut. The real rate is not measured yet for the live setup.

I tried three ways to shorten the list on one cut (16 of 38 notes found without a limit). Each lost found issues as fast as it removed notes:

| Tried | AI notes | Found |
|---|---|---|
| No limit (live) | 63 | 16 |
| A second model checks each note against the clip | 42–49 | 12–15 |
| Rules that drop weak single-source notes | 54 | 13–14 |
| One note per 2.5 s | 35 | 9–10 |

The brief weighs issues found above false positives, so the list stays whole and the interface carries the length: notes are grouped by shot, the list follows the video, and critical notes can be shown alone. The $0.23 setup is one environment change away.

## What else did not work

A learned ranker (AUC 0.43), one problem per note (halved recall), the strategists' note types in the prompt, Gemini 3.1 Pro and Gemini 4 Neon, the whole transcript in every piece, and a gate on sound notes. Details are in [docs/approach.md](docs/approach.md).

## Limits and next steps

- The setup was tuned on the same 12 cuts it is scored on, so 38% is optimistic by an unknown margin.
- Character look (0 of 6 strategist notes), framing (0 of 7) and dialogue (18%) are the weakest areas.
- Next: a strategist rates 60 AI-only notes to give a human false-positive rate, and a queue worker so long episodes never meet a function time limit.

The code was written with AI coding assistants and verified with the tests, the eval runs and hand checks.

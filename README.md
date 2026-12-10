# Cut review

An AI first pass for vertical microdrama cuts. It writes timecoded notes in the strategists' style, checks each note on the footage, re-tests strategist notes on the next cut, audits the cast folder and bible, and is graded against real strategist notes with a measured grader.

- `WRITEUP.md`: what it does, results, guardrails, decisions, limits
- `LOOM.md`: demo script
- `PLAN.md`: the v2 plan this build follows; `PROGRESS.md`: build log
- `scripts/`: offline pipeline (review, merge, audio, shot cards, check, grade, tests, cast, canon, memory, export) and `scripts/evals/` (split, leak, stats, gate, injection)
- `src/`: Next.js app (Hallmark, Darkroom theme), reads precomputed `src/data/catalog.json`

Local: `pnpm install && pnpm dev`. Gate: `pnpm gate`. Auth smoke test against a deploy: `pnpm smoke`.

These episodes are internal material: please don't share them outside this task. The example episodes and media are not in this repo.

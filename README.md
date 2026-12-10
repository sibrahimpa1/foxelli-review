# Cut review

An AI first pass for vertical microdrama cuts: timecoded notes in the strategists' style, tracked from cut to cut, graded against real strategist notes.

- `WRITEUP.md`: what it does, results, decisions, next steps
- `LOOM.md`: demo script
- `PROGRESS.md`: build log
- `scripts/`: offline pipeline (preprocess, guide, review, merge, eval, track, verify, memory, export)
- `src/`: Next.js app (Hallmark, Darkroom theme), reads precomputed `src/data/catalog.json`

Local: `pnpm install && pnpm dev`. The example episodes and media are internal and are not in this repo.

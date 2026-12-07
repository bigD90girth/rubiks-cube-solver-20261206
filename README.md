# rubiks-cube-solver-20261206

A Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty ($150, 50 paid).

## Approach

Fresh two-phase Kociemba solver (Node 22, erasable TypeScript, standard library only):

- Runtime-generated move and pruning tables (twist 2187, flip 2048, slice 495; exact phase-2 tables).
- Six whole-cube views (one per face as U), tried cheapest-first by phase-1 lower bound, each with a node-count budget — deterministic, no clock or randomness.
- Exact phase 2 per G1 node, with a G1-state memo.
- Budget: 8,000,000 nodes per view; wall ~19 s for all 10 cubes (cap 60 s); two runs are byte-identical.

## Results (kit's own grader, `grade-local --driver process`)

- Practice set: 692,572 (192 moves, 10/10 answered, passed=1).
- Fresh 10-cube sets drawn from past drand rounds: 754,621 / 700,032 / 718,562 (mean 724,405) — the solver generalises; the practice score is not memorised.

## Run

`node main.ts` with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` set (defaults `/input`, `/output`); reads `<id>/cube.txt`, writes `<id>/solution.txt`.

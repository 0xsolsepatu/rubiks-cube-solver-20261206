# Rubik's Cube solver — rubiks-cube-solver-01-run-20261206

A fresh Kociemba two-phase solver written from scratch (single `main.ts`,
Node 22, standard library only, no network). One run answers all 10 cubes of
a set: it reads `/input/<id>/cube.txt` (54-letter Kociemba facelet string)
and writes `/output/<id>/solution.txt` (moves separated by spaces, half-turn
metric).

## Method

- Cubie model `cp/co/ep/eo`; facelet parsing per the kit's published encoding.
- Phase 1 drives the cube into the subgroup where all edges and corners are
  oriented and the four middle-slice edges sit in the slice. Coordinates:
  edge flip (2048), corner twist (2187), UD-slice placement (11880).
- Phase 2 finishes inside that subgroup with quarter turns of U/D and half
  turns of R/L/F/B. Coordinates: corner permutation (40320), UD edge
  permutation (40320), slice permutation (24).
- All coordinate move tables and BFS pruning tables are generated at program
  start from the move rules, so the repository stays small (~25 KB). The
  slice pruning table is seeded from all 24 orders of the slice edges inside
  the slice, so its 0 means "slice edges in the slice".
- Both phases are depth-first search with fixed move orders (measured 2–4x
  fewer nodes than heuristic-sorted order here) and the usual no-repeat rules
  (never the same face twice; D-after-U, L-after-R, B-after-F skipped since
  opposite faces commute). Phase 1 hands each prefix to phase 2 as soon as
  it is found; phase 2 runs one fixed-depth search per prefix, then shortens
  the completion while it keeps working.
- All budgets are fixed node counts — never the wall clock, no randomness —
  so two runs on the same set write byte-identical output.

## Results (practice set, `grade-local --driver process`)

- Practice score **592,637 / 1,000,000** vs house baseline (two-phase 1.0.0)
  **585,405** — 7,232 points ABOVE the baseline on this practice set, so this
  entry beats the baseline here; the scored set is a fresh draw and the
  outcome there is not decided by this number.
- Per-cube move counts: i001 21, i002 22, i003 22, i004 24, i005 19, i006 22,
  i007 24, i008 19, i009 21, i010 23 (all 10 answered, all verified to solve).
- Deterministic: L1 regrade reproduced byte for byte.
- Wall: ~15 s of the 60 s budget (slowest execution 15.2 s, 25%).
- Repo size: 28,724 bytes (3 files), far under the 1 MiB cap.
- Local `makefun check`: 5 passed, 0 failed, 15 skipped (transcript gate
  does not bind this competition), 5 checked at submission (repo public /
  owner / created-after-open / commit-in-repo / duplicate-snapshot — all
  expected for a build-only workdir with no GitHub repo yet).

## Tuning (6 Dec 2026, practice set)

Starting point was 584,247 (1,158 below baseline). Measured, one change at a
time, each by direct run + `grade-local` on the committed state:

- `SHORTEN_NODE_CAP` 1M → 2M: **584,247 → 592,637** (i003 25 → 22 moves).
  The shortening loop's extra room finds shorter completions that the 1M cap
  missed. Kept (commit e077a7e).
- `SHORTEN_NODE_CAP` 2M → 3M: no change (592,637, identical solutions).
- `PHASE2_NODE_CAP` 400k → 1M alone: **worse, 582,112** (i004 24 → 25) —
  bigger first-try caps burn nodes on failing attempts and starve phase-1
  enumeration. Not kept.
- `CUBE_NODE_BUDGET` 24M → 36M alone: no change (584,247). Combined with
  the 2M shorten cap: no change either (592,637) — the search is saturated
  on this set.
- `FIRST_TARGET` 24 → 25 alone: no change (584,247); with the 2M shorten
  cap: no change (592,637, identical solutions). Not kept.
- `PHASE2_NODE_CAP` 400k → 200k with shorten 2M: worse, 581,202.
- Diagnosis: per cube only 6–42 prefixes are ever tried and ~90% fail
  phase 2; ~18–22M of the 24M node budget goes to phase-1 enumeration
  that finds almost no prefixes, so the shorten cap — not the budget —
  was the binding lever.

## Status

BUILD-ONLY. Not pushed to GitHub, not bundled, not submitted — the
auto-submit window closed 5 Dec 2026 23:59 WIB. Submit only on solsepatu's
tap (needs a public GitHub repo created after the opening + push + submit
before the 8 Dec 2026 07:00 WIB deadline).

## Bugs found while building (fixed)

1. Phase-1 slice goal was over-strict: it demanded the slice edges in their
   exact home order, not just inside the slice — no prefix was found at any
   depth. Fixed with multi-source BFS for the slice pruning table.
2. Iterative-deepening phase 2 wasted its node budget proving short depths
   impossible. Fixed with one fixed-depth search per prefix at the target
   total, plus a shortening loop.
3. Heuristic-sorted phase-1 children cost 2–4x more nodes than fixed order
   here (weak heuristic → greedy dives into dead ends). Fixed order kept.
4. Level caps counted phase-2 nodes too, starving phase-1 search on shallow
   levels. Split the counters: level caps count phase-1 nodes only.

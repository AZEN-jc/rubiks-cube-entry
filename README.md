# rubiks-cube-entry

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/AZEN-jc/rubiks-cube-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/AZEN-jc/rubiks-cube-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A from-scratch Rubik's Cube solver for make.fun's `rubiks-cube-solver-01-run-20261129`
($175 in USDC, 50 places). It reads 10 scrambled cubes and writes a short move
sequence for each — 16–20 moves on the practice set, against the house
two-phase baseline's 21–22.

## How it works

Herbert Kociemba's two-phase search, written from scratch (no min2phase /
kociemba code):

- **Cube model** — cubie form (corner permutation/orientation, edge
  permutation/orientation), 6 quarter-turns as tables, 18 moves by composition.
- **Phase 1** — into the `<U, D, R2, L2, F2, B2>` subgroup, tracked by three
  coordinates: corner twist (2187), edge flip (2048), middle-slice edges (495).
- **Phase 2** — inside the subgroup, tracked by corner permutation (40320),
  UD-edge permutation (40320) and middle-edge permutation (24).
- **Pruning** — combined tables, built at run time by BFS from the solved
  state: slice+flip (495×2048), slice+twist (495×2187), corner+middle
  (40320×24), edge+middle (40320×24). The combined tables are what make the
  search tight enough to find short solutions.
- **Search** — phase-1 depths from 0 upward with phase 2 after each subgroup
  state; a first solution at 22 moves, then one-move-at-a-time shortening
  (21, 20, 19, …) down to 16. Every search is capped by a **deterministic
  node budget** (never the wall clock), so two runs write identical bytes.

`main.ts` is a single file, Node 22, standard library only, no network, no
clock, no environment dependence. Table build ≈ 2 s; the 10-cube practice set
solves in ≈ 33 s (limit 60 s).

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The grader runs `node main.ts` with `/input/<id>/cube.txt` and expects
`/output/<id>/solution.txt` (moves whitespace-separated, half-turn metric).

## Practice-set score

| | score | mean moves |
|---|---|---|
| House baseline (two-phase) | 564,967 | 21.6 |
| This solver | **670,078** | 19.3 |

Per-cube moves: i001 16, i002 20, i003 19, i004 20, i005 19, i006 20,
i007 20, i008 19, i009 20, i010 20. Scored with the competition's official
scorer (`program/scorer/score.ts`).

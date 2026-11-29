![rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/vedreal/rubiks-cube-solver-01-run-20261129/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/vedreal/rubiks-cube-solver-01-run-20261129/reward.svg)

# Rubik's Cube solver

Entry for [Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): one program, `main.ts` (Node 22), that solves all 10 cubes of a drawn set in a single run of at most 60 seconds.

## Practice score

**644,383** on the kit's practice set (house baseline two-phase 1.0.0: 564,967).

Per-cube move lengths on the practice set: 19, 20, 20, 21, 19, 20, 20, 19, 20, 20 (average 19.8 moves; pars are 14-16). Every cube solved, every instance answered.

## How it works

A Kociemba-style two-phase search, written from scratch in a single file:

- **Cube model**: cubie form (corner/edge permutation plus orientation), parsed from the 54-letter Kociemba facelet string.
- **Phase 1** reaches the subgroup H (all corners and edges oriented, UD-slice edges in the slice) over the coordinates twist (2187), flip (2048) and slice (495), guided by two pruning tables built at runtime by breadth-first search.
- **Phase 2** solves inside H over corner permutation (40320), U/D-edge permutation (40320) and slice permutation (24), guided by two more runtime-built pruning tables.
- **Search**: IDA* in both phases, with phase-1 depth deepened one step at a time so shallow phase-1 plus long phase-2 is tried before deep phase-1. Each cube first secures a solution of at most 22 moves, then spends its remaining budget trying 21, 20 and 19-move solutions.
- **Determinism**: the search is budgeted by node count, never by the wall clock, and it reads no clock, environment or file outside `/bot`, `/input`, `/output` and `/tmp` as a source of variation, so two executions write byte-identical outputs. Verified locally: two runs on the practice set produce identical files.

The whole repository is a single `main.ts` plus this README and the LICENSE, far under the 1 MiB limit. No dependencies, no network, no tables shipped as data files: every pruning table is generated at runtime inside the 60-second budget (about 1 second locally).

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Then score the outputs with the kit scorer (`program/scorer/score.ts`) against `practice/reference/`.

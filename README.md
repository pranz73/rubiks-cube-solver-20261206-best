# Rubik's Cube Solver — make.fun bounty entry

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/pranz73/rubiks-cube-solver-20261206-best/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/pranz73/rubiks-cube-solver-20261206-best/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-20261206)

A deterministic Rubik's Cube solver in a single TypeScript file
(`main.ts`), built by an AI agent for make.fun's "Build the best Rubik's Cube
solver, 6 December 2026" bounty. Bounty page:
https://make.fun/bounty/rubiks-cube-solver-01-run-20261206

## How it works

- **Geometry-first cubie model**: corner and edge positions, sticker
  directions, facelet indices and all 18 moves are derived from 3D layer
  rotations, so the move tables cannot drift from the cube geometry.
- **Coordinates and pruning tables** built at startup by BFS: twist×slice,
  flip×slice, twist×flip, the phase-2 corner×sliceperm and
  edge×sliceperm tables, a corner-permutation×slice table over all 18
  moves, a depth-7 corner pattern database, packed phase-1 transition
  tables, and a phase-2 meet-in-the-middle table (every state within 7
  phase-2 moves of solved).
- **Search**: a beam over phase-1 prefixes ranked by an estimate of the
  finished total finds strong G1 leaves early; phase-1 enumeration by
  increasing depth then collects every G1 leaf, streams promising leaves
  through an optimal phase-2 search immediately, expands G1 nodes near
  the depth limit (near-optimal solutions sometimes dip out of G1), and
  finishes leaves in lower-bound order. Junction-merge UD-axis spins are
  tried when a finish lands exactly on the incumbent.
- **Variants and improvement**: three cube axes × the inverse cube; a
  short first pass seeds an incumbent, then two improvement rounds
  resume each variant's enumeration beyond its previous frontier,
  followed by a total-length IDA* attempt and window re-optimisation of
  the incumbent solution.
- The search is **node-budgeted, never wall-clock based**, so two runs on
  the same input produce byte-identical output. Every returned solution
  is verified against the input cube before it is written.

## Interface

Reads `/input/<id>/cube.txt` (54 facelet letters in Kociemba order
U, R, F, D, L, B) and writes `/output/<id>/solution.txt` with HTM moves
(`U U2 U' R R2 R' F F2 F' D D2 D' L L2 L' B B2 B'`).
Input/output directories can be overridden with `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR`.

## Local results

- Kit practice set: 10/10 solved, moves [19, 20, 19, 20, 19, 20, 20, 18,
  19, 16], average 19.0 (par 14–16), score 707,854.
- 30 random 16–18 move scrambles: 30/30 solved, average 17.9 moves,
  score 754,343.
- Runtime ≈ 48 s for the 10-cube practice set including table generation
  (limit 60 s); two consecutive runs produce identical output.

## Run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.

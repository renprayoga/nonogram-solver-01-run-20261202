# nonogram-solver-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/renprayoga/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/renprayoga/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's nonogram-solver-01-run-20261202 (Node 22, no dependencies). One program answers all 10 puzzles of a set in a single run, deterministically — two runs write byte-identical answers — well inside the 60-second wall budget.

## How it works

Four layers, each written from scratch for this bounty:

1. **Exact line solving** — every row and column is solved exactly with a forward/backward dynamic program over its block placements (O(blocks × length), prefix sums make every feasibility test O(1)). A cell every consistent placement agrees on is forced; a line with no consistent placement is a contradiction. The line solver is validated against brute-force placement enumeration on 3,000 random small lines (3,000/3,000 exact).
2. **Propagation** — a dirty-line queue drives line solving to a fixed point; a line is only re-solved when a crossing line changed one of its cells.
3. **Probing** — when propagation stalls near the root, the most constrained line (fewest unknown cells) is probed: each of its unknown cells is tried both ways with propagation, a contradicting value is ruled out, and cells both trials agree on are fixed. This is the "fully probing" idea behind the strongest public solvers (pbnsolve, LalaFrogKK), bounded to the top of the search tree so its cost stays small.
4. **Search** — depth-first backtracking on the line with the fewest consistent placements (counted by a placement DP). When that line has few enough placements to enumerate (≤ 64) the branch is over whole placements, so each child fixes the entire line at once; otherwise the branch is on a single cell — the one whose combined row × column fill marginal is closest to ½ (maximum information gain), trying the likelier value first.

The search is budgeted purely by counted work (line solves), never by the wall clock, so the output is deterministic. The global work budget is shared across the set's 10 puzzles in proportion to their remaining cell counts, so leftover budget from an easy puzzle flows to the harder ones. A puzzle whose budget runs out is still answered with its best partial grid (unknowns empty), so every instance is always answered in the stated format.

## Validation

- Practice set (kit, `grade-local --driver process`): **score 400,000 — 4/10 instances solved** (i001–i004, the 15–30-side puzzles; each in 1–3 search nodes). The 40–70-side puzzles are random grids at ~50% density where exact line solving forces almost nothing (the kit's own line solver leaves 1,874/1,892 cells unknown on i005), so they need search beyond the current budget; they are answered with partial grids and score 0.
- House baseline (line-guess 1.0.0) on the same practice set: **score 200,000** (i001, i003 only). This entry beats it.
- Edge cases tested: all-empty clues, all-filled grid, 1×1, single row/column, ambiguous (multi-solution) puzzles, inconsistent puzzles (answered with a valid-format partial grid, never crashing), and freshly drawn random sets from the kit's own generator.
- Determinism: two runs over the practice set produce byte-identical outputs (verified by `grade-local`, which runs the entry twice).

See BUILD_REPORT.md for the full rubric analysis, the leaderboard study, the edge-case results, and the self-score.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Grade it locally with the bounty kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

No network, no wall clock, no files outside the repository; the same inputs always produce the same answers.

---

<sub>Entered on [make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>

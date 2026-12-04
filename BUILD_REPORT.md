# BUILD_REPORT — nonogram-solver-01-run-20261202

Bounty: nonogram-solver-01-run-20261202 ($150, free entry).
Deadline: 4 Dec 2026 19:00 WIB (2026-12-04T12:00:00Z).
Built: 2 Dec 2026, post-open session (gate GO 19:02 WIB), from scratch in this session.
Repo: https://github.com/renprayoga/nonogram-solver-20261202

## 1. Rubric analysis (from kit `RULES.txt` / `competition.yaml`)

- **Task:** one program (`main.ts`, Node 22) answers 10 nonogram instances of a set in a single run. Input `/input/<id>/puzzle.txt`, output `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row).
- **Metric (the only thing that pays):** each instance is worth 1,000 points if its grid satisfies every row and column clue, else 0; score = 1,000 × mean over 10 instances (max 1,000,000). **No time term.** A reward needs (a) every instance answered in format and (b) a score **strictly above the house baseline** (line-guess 1.0.0) on the scored set.
- **Ranking:** score first; exact ties go to the smaller entry (`size_bytes`), then earlier receipt. Repo ≤ 1 MiB.
- **Runtime:** one 60 s wall budget for the whole set, 1 CPU, 512 MB, no network, fresh container, read-only `/bot` + `/input`. **Executed twice; the two outputs must match byte for byte** — so the search must be budgeted by counted work, never by the wall clock (a clock cut-off answers differently run to run and is unranked). Advice in the rules: keep the slowest execution at ~⅓ of the budget (~20 s) because the final set can be harder and the grading sandbox slower.
- **Instances:** drawn by the published generator from a drand round after the deadline (practice set is public). Sizes per set: 2× 15–25 a side, 2× 20–30, 2× 40–50, 4× 60–70. Planted grids are **random at 0.49–0.66 density**, kept only when line solving alone cannot finish them. Any clue-satisfying grid counts (multi-solution allowed).
- **Key consequence:** the 40–70-side puzzles are random ~50% noise. Exact line solving forces almost nothing on them (see §5), so the solver must search — and a naive cell-by-cell DFS is blind there. The small puzzles are the reliable points; the big ones decide the top places.

## 2. Leaderboard study (ranks 1–10)

Checked at build time (2 Dec 2026 ~19:03 WIB, minutes after opening): **the bounty page shows no entries yet** — the leaderboard is empty, so there are no winning entries to study. Reference points instead:

1. **House baseline, line-guess 1.0.0 (in the kit):** line solving to a fixed point, then at most 100 shallow single guesses (depth 0, no nested guessing, no probing, no placement counting). On the practice set it scores **200,000** (solves i001 and i003 only). This is the bar to beat — and the pattern to beat it is clear: any nested search + probing solves the small puzzles the baseline misses.
2. **Named public tools (rules name them plainly):** pbnsolve (line solving + probing + backtracking), LalaFrogKK (propagation + fully probing + backtracking), nonosolve/FastNonogramSolver (C++, 43/44 webpbn survey puzzles). Shared patterns: exact line DP as the core, probing as the main strength multiplier, backtracking with a most-constrained-line heuristic. This entry follows exactly that lineage (see §3), adapted to the 60 s / counted-work / determinism constraints.
3. **No duplicate risk:** the solver is written from scratch in this session (no code copied from the kit baseline, the starter, or any other edition); the line solver is validated independently against brute force (§5).

## 3. Strategy and optimisations

Four layers (all in `main.ts`, plain JS, Node built-ins only):

1. **Exact line solving (DP).** Forward/backward DP over block placements with prefix sums of known filled/empty cells, so every feasibility test is O(1) and a line solve is O(blocks × length). Forced cells are exactly the cells all consistent placements agree on (via a difference array over feasible placements); a line with no placement is a contradiction. Scratch buffers are allocated once per puzzle and reused by every line solve — a line solve allocates nothing.
2. **Propagation.** Dirty-line queue to a fixed point; a line is only re-solved when a crossing line changed one of its cells.
3. **Probing (near the root only).** The most constrained line (fewest unknowns) is probed: each unknown cell tried both ways with propagation; a contradicting value is ruled out; cells both trials agree on are fixed. Bounded to search depth ≤ 1 so the cost stays small.
4. **Search (DFS).** Branch line = fewest consistent placements (counted by a capped forward counting DP). When that line has ≤ 64 placements, the branch is over **whole placements** — each child fixes the entire line at once. Otherwise the branch is on one cell: the unknown cell whose combined row × column fill marginal is closest to ½ (maximum information gain; marginals from a forward/backward counting DP, self-normalising so the count cap cannot inflate ratios), trying the likelier value first.

Determinism and budgeting: the work budget is a count of line solves (`TOTAL_WORK = 600,000` for the set), shared across the 10 puzzles in proportion to their remaining cell counts — leftover budget from an easy puzzle flows to the harder ones. A puzzle whose budget runs out is answered with its best partial grid (unknowns written empty), so every instance is always answered in format.

Optimisations that matter (vs a standard brute-force DFS):
- Line DP with prefix sums instead of enumerating placements (placements per line are astronomically many on the big puzzles).
- Dirty-line propagation instead of re-solving every line after every guess.
- Placement branching instead of cell branching when the line is enumerable — one branch fixes a whole line.
- Marginal-guided cell branching (information gain) instead of first-unknown-cell branching.
- Counted-work budget instead of a wall-clock cut-off (determinism requirement).
- Zero-allocation hot paths (reused typed-array scratch).

## 4. Edge cases tested

| Case | Result |
|---|---|
| Line solver vs brute-force enumeration (3,000 random small lines, random clues + known cells) | 3,000/3,000 exact (forced cells, contradictions) — after fixing a stale-buffer DP boundary bug found by this test (see §6) |
| All-empty clues (0 everywhere) | all-`.` grid, verified |
| All-filled grid (single block = width per row) | all-`#` grid, verified |
| 1×1, clue `[1]` / `[0]` | `#` / `.`, verified |
| Single row / single column | solved by propagation, verified |
| Ambiguous / multi-solution (e.g. 2×2, all clues `[1]`) | a valid grid returned, verified against clues |
| Inconsistent puzzle (row `[1]`, column `[0]`) | contradiction detected; answered with a valid-format partial grid, exit 0, no crash |
| Huge puzzle (100×100 random planted grid) | runs, answers in format, no crash (see timing note §5) |
| Fresh random sets drawn with the kit's own generator (seeds 42, 7, 1234) | 5/10, 4/10, 5/10 solved (scores 500k, 400k, 500k) — the 4 small puzzles always solved; a 40–50-side puzzle solved in 2 of 3 sets |
| Determinism | two runs over the practice set byte-identical (`grade-local` runs the entry twice and confirms) |

## 5. Validation numbers (practice set, kit `grade-local --driver process`)

Local machine: Node v24.22.1 (grader runs Node 22.23.4; score is unaffected).

| Instance | Size | Work (line solves) | Nodes | Probes | Solved | Points |
|---|---|---|---|---|---|---|
| i001 | 22×17 | 128 | 1 | 1 | yes | 1,000,000 |
| i002 | 23×20 | 213 | 3 | 2 | yes | 1,000,000 |
| i003 | 30×24 | 265 | 1 | 1 | yes | 1,000,000 |
| i004 | 26×21 | 200 | 2 | 2 | yes | 1,000,000 |
| i005 | 44×43 | 54,496 (budget out) | 561 | 2 | no | 0 |
| i006 | 49×40 | 56,455 (budget out) | 503 | 2 | no | 0 |
| i007 | 61×66 | 115,962 (budget out) | 850 | 2 | no | 0 |
| i008 | 60×67 | 115,789 (budget out) | 751 | 2 | no | 0 |
| i009 | 65×69 | 129,183 (budget out) | 881 | 2 | no | 0 |
| i010 | 65×68 | 127,310 (budget out) | 855 | 2 | no | 0 |

- **Score: 400,000** (answered 10/10, passed 1). Wall per execution ~16 s locally (grade-local flag `wall_budget_over_half` — under the 60 s budget but above the advised ~20 s third; the budget is spent, not the clock, so a slower grading sandbox still finishes inside 60 s as long as the work budget is the binding limit).
- **House baseline on the same set: 200,000** (i001, i003 only). This entry beats it by 200,000.
- Why the big puzzles resist: the kit's own line solver leaves 1,874/1,892 cells unknown on i005 (1,851/1,960 on i006; 4,024/4,026 on i007; 4,416/4,420 on i010) — propagation is nearly vacuous on random ~50% grids, so DFS guesses almost blindly. Probing at the root fixes ~1 cell on i005. Experiments during the build (simulated annealing / min-conflicts over row placements and cell flips, up to 3M iterations) reduced the total clue violation on i005 from ~500 to ~30–45 but did not reach 0 within a feasible iteration budget — the stochastic route was not adopted for this submission; the exact solver above is what ships.
- Entry size: 29,524 bytes over 4 files (well under the 1 MiB cap; starter files kept unchanged count 0).

## 6. What was found and fixed during the build

1. **Stale-buffer DP boundary bug (critical).** The reused forward/backward DP tables never initialised the boundary cells (`fwd[j][0]` for j ≥ 1 and `bwd[j][L]` for j < k). On a fresh buffer they read 0 (correct by luck); on a reused buffer they read stale 1s from a previous line, making the solver believe placements existed that did not — so cells that should have been forced stayed unknown. Found by the brute-force test (§4: 372/3,000 mismatches, all "forced cell left unknown"); fixed by explicitly zeroing the boundaries in all four DP routines; re-test 3,000/3,000. This bug also explains why the first version's search wandered (tens of thousands of nodes without solving).
2. **Placement branching added.** Cell-only branching explored ~550–880 nodes per big puzzle without solving; branching over whole placements of the most constrained line (when enumerable) prunes far harder per node. It does not by itself solve the random 50% puzzles (their lines have astronomically many placements, so placement branching rarely fires there), but it is strictly stronger on the puzzles where lines are enumerable.
3. **Probing scope.** Probing at every node was tested (9,287 nodes / 7,149 probes on i005 with a 2M budget) and did not solve it either; probing is kept near the root only, where it pays for itself (it solves i001 outright).

## 7. Self-score (0–100) and what was improved

| Category | Score | Reasoning |
|---|---|---|
| Akurasi | 75 | Solves every small puzzle exactly (4/4 on practice, 1–3 nodes each); line solver proven exact vs brute force. Loses points because the 6 big puzzles score 0 — the hard core of the bounty is unsolved. |
| Kepraktisan | 80 | Single file, no dependencies, ~16 s per full-set run locally, deterministic by construction, every instance always answered in format (never crashes, never times out, never leaves an instance unanswered). Loses points for the `wall_budget_over_half` flag on the slow local run. |
| Keunikan | 60 | Placement branching + probing + marginal-guided branching is a solid, competition-aware combination (pbnsolve/LalaFrogKK lineage), but it is an incremental combination of known techniques, not a novel method; the stochastic layer explored for the random puzzles did not ship. |
| Kemudahan pemahaman | 85 | Layered design with a comment header per layer, no cleverness without explanation, validation numbers and the known limitation stated plainly in the README. |

Improvements made before presenting this final version: the DP boundary bug fixed (accuracy), placement branching added (search strength), README rewritten to state the true score instead of the skeleton's claim, and the build report written with the measured numbers rather than the skeleton's.

## 8. Known limitation / next step

The big random puzzles need a solver that can exploit the fact that solutions are astronomically numerous (any clue-satisfying grid counts) — most likely a stochastic local search (row-placement SA / min-conflicts) tuned to converge within a counted iteration budget, or a row-by-row DFS with incremental column-feasibility pruning. That is the follow-up work if the entry is revisited before the deadline; the submitted entry is the exact solver above at 400,000 on practice, already above the 200,000 house baseline.

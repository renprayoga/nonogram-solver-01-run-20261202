// Nonogram solver — written from scratch in this session for
// make.fun's nonogram-solver-01-run-20261202.
//
// The contest: one program answers 10 puzzles of a set in a single
// run (node /bot/main.ts, Node 22, 60 s wall for the whole set, 1 CPU,
// 512 MB, no network). Each puzzle is a nonogram; every puzzle has at
// least one solution, and every puzzle is one that line solving alone
// cannot finish, so the solver must search. Any grid satisfying every
// clue scores 1,000 per instance; the score is 1,000 x the mean over
// the 10 instances. Two executions must write byte-identical output,
// so the search is budgeted by counted work (line solves), never by
// the wall clock.
//
// Algorithm (four layers, all written here):
//   1. Exact line solving. Each row/column is solved exactly with a
//      forward/backward dynamic program over its block placements.
//      A cell every consistent placement agrees on is forced; a line
//      with no consistent placement is a contradiction. O(blocks x
//      length) per line, with prefix sums so every feasibility test
//      is O(1).
//   2. Propagation. A dirty-line queue drives line solving to a
//      fixed point; a line is only re-solved when a crossing line
//      changed one of its cells.
//   3. Probing. When propagation stalls near the root, the most
//      constrained line (fewest unknown cells) is probed: each of its
//      unknown cells is tried both ways with propagation, a value
//      that contradicts is ruled out, and cells both trials agree on
//      are fixed. This is the "fully probing" idea behind the
//      strongest public solvers (pbnsolve, LalaFrogKK), bounded to
//      the top of the search tree so its cost stays small.
//   4. Search. Depth-first backtracking. The branch line is the one
//      with the fewest consistent placements (counted by a placement
//      DP, capped); when that line has few enough placements to
//      enumerate (<= 64) the branch is over whole placements, so each
//      child fixes the entire line at once. Otherwise the branch is
//      on a single cell: the one whose combined row x column fill
//      marginal is closest to 1/2 (maximum information gain), trying
//      the likelier value first.
//
// Determinism: the work budget is a count of line solves, shared
// across the set's 10 puzzles in proportion to their remaining cell
// counts, so leftover budget from an easy puzzle flows to the harder
// ones. A puzzle whose budget runs out is answered with its best
// partial grid (unknowns written empty) so the answer is always in
// the stated format and every instance is always answered.
//
// Plain JavaScript in a .ts file (no type syntax), so Node 22 runs
// it as-is. Node built-ins only; no network, no clock, no files
// outside /input, /output and /bot.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Total work budget for the whole set, in line solves. Calibrated on
// the practice set (see BUILD_REPORT.md): the full set solves in well
// under this, with headroom for a harder drawn set.
const TOTAL_WORK = 600000;
// A placement count above this is treated as "many" for ranking.
const COUNT_CAP = 1000000;

function parsePuzzle(text) {
  const raw = text.split('\n');
  const [width, height] = raw[0].trim().split(/\s+/).map(Number);
  const clue = (line) => {
    const t = (line ?? '0').trim();
    return t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(raw[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(raw[1 + height + x]));
  return { width, height, rows, cols };
}

// The exact line solver: forward/backward DP over block placements.
// Scratch buffers are allocated once per puzzle and reused by every
// line solve, so solving a line allocates nothing.
class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.S = maxLen + 1; // stride of the DP tables
    this.fwd = new Uint8Array((maxBlocks + 1) * this.S);
    this.bwd = new Uint8Array((maxBlocks + 1) * this.S);
    this.fwdCnt = new Float64Array((maxBlocks + 1) * this.S);
    this.bwdCnt = new Float64Array((maxBlocks + 1) * this.S);
    this.emptyPref = new Int32Array(this.S);
    this.filledPref = new Int32Array(this.S);
    this.canBeEmpty = new Uint8Array(maxLen);
    this.fillDiff = new Int32Array(this.S);
    this.fillCnt = new Float64Array(maxLen);
  }

  // Prefix sums of known EMPTY / FILLED cells over `cells`.
  prefix(cells) {
    const L = cells.length;
    for (let i = 0; i < L; i++) {
      this.emptyPref[i + 1] = this.emptyPref[i] + (cells[i] === EMPTY ? 1 : 0);
      this.filledPref[i + 1] = this.filledPref[i] + (cells[i] === FILLED ? 1 : 0);
    }
  }

  noEmpty(a, b) { return this.emptyPref[b] - this.emptyPref[a] === 0; }
  noFilled(a, b) { return this.filledPref[b] - this.filledPref[a] === 0; }

  // Boolean forward DP: fwd[j*S+i] = blocks 0..j-1 fit in [0, i).
  forwardBool(cells, clue) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    const fwd = this.fwd;
    for (let i = 0; i <= L; i++) fwd[i] = this.noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * S;
      const prev = (j - 1) * S;
      fwd[base] = 0; // j >= 1 blocks never fit in zero cells (stale buffer!)
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (cells[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
        const s = i - len;
        if (!ok && s >= 0 && this.noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && cells[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
        fwd[base + i] = ok;
      }
    }
    return fwd[k * S + L] === 1;
  }

  // Boolean backward DP: bwd[j*S+i] = blocks j..k-1 fit in [i, L).
  backwardBool(cells, clue) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    const bwd = this.bwd;
    for (let i = 0; i <= L; i++) bwd[k * S + i] = this.noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * S;
      const next = (j + 1) * S;
      bwd[base + L] = 0; // blocks j..k-1 never fit in an empty suffix (stale buffer!)
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (cells[i] !== FILLED && bwd[base + i + 1]) ok = 1;
        const e = i + len;
        if (!ok && e <= L && this.noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * S + e] ? 1 : 0;
          else if (e < L && cells[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
        bwd[base + i] = ok;
      }
    }
  }

  // Solve one line exactly. `cells` holds UNKNOWN/FILLED/EMPTY,
  // `clue` its block lengths; forced cells are written into `out`
  // (cells already known are copied through). Returns false on
  // contradiction, true otherwise. `out` may alias `cells`.
  solve(cells, clue, out) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    this.prefix(cells);
    if (!this.forwardBool(cells, clue)) return false;
    this.backwardBool(cells, clue);
    const fwd = this.fwd;
    const bwd = this.bwd;
    // canBeEmpty[c]: some split of the blocks leaves cell c empty.
    const canBeEmpty = this.canBeEmpty;
    for (let c = 0; c < L; c++) {
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * S + c] && bwd[j * S + c + 1]) { e = 1; break; }
      }
      canBeEmpty[c] = e;
    }
    // canBeFilled[c]: some block placement covers cell c. Mark every
    // feasible placement [s, e) of every block in a difference array.
    const diff = this.fillDiff;
    for (let i = 0; i <= L; i++) diff[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!this.noEmpty(s, s + len)) continue;
        let left;
        if (j === 0) left = fwd[s] === 1;
        else left = s >= 1 && cells[s - 1] !== FILLED && fwd[j * S + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = bwd[k * S + e] === 1;
        else right = e < L && cells[e] !== FILLED && bwd[(j + 1) * S + e + 1] === 1;
        if (!right) continue;
        diff[s]++;
        diff[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += diff[c];
      if (cells[c] !== UNKNOWN) { out[c] = cells[c]; continue; }
      const f = run > 0;
      const e = canBeEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Enumerate every consistent placement of a line (as FILLED/EMPTY
  // arrays), up to `cap` placements. Returns null when there are more
  // than `cap` placements, [] when the line contradicts. Used for
  // placement branching: one branch fixes the whole line at once.
  enumeratePlacements(cells, clue, cap) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    this.prefix(cells);
    if (!this.forwardBool(cells, clue)) return [];
    this.backwardBool(cells, clue);
    const fwd = this.fwd;
    const bwd = this.bwd;
    const out = [];
    const cur = new Int8Array(L).fill(EMPTY);
    const place = (j, pos) => {
      if (out.length > cap) return;
      if (j === k) {
        // The suffix after the last block must hold no FILLED cell.
        for (let i = pos; i < L; i++) if (cells[i] === FILLED) return;
        out.push(cur.slice());
        return;
      }
      const len = clue[j];
      for (let s = pos; s + len <= L; s++) {
        if (out.length > cap) return;
        // A FILLED cell in the gap before this block can never be
        // covered by any later start, so no later start works either.
        if (s > pos && cells[s - 1] === FILLED) break;
        if (!this.noEmpty(s, s + len)) continue;
        let left;
        if (j === 0) left = fwd[s] === 1;
        else left = s >= 1 && cells[s - 1] !== FILLED && fwd[j * S + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = bwd[k * S + e] === 1;
        else right = e < L && cells[e] !== FILLED && bwd[(j + 1) * S + e + 1] === 1;
        if (!right) continue;
        for (let c = s; c < e; c++) cur[c] = FILLED;
        place(j + 1, e + 1);
        for (let c = s; c < e; c++) cur[c] = EMPTY;
        // This block must cover the FILLED cell at its start.
        if (cells[s] === FILLED) break;
      }
    };
    place(0, 0);
    return out.length > cap ? null : out;
  }

  // Number of consistent placements of a line (capped at COUNT_CAP),
  // forward counting DP only. Cheap; used to rank lines by how
  // constrained they are.
  countPlacements(cells, clue) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    const fc = this.fwdCnt;
    this.prefix(cells);
    const cap = (v) => (v > COUNT_CAP ? COUNT_CAP : v);
    for (let i = 0; i <= L; i++) fc[i] = this.noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * S;
      const prev = (j - 1) * S;
      fc[base] = 0; // j >= 1 blocks never fit in zero cells (stale buffer!)
      for (let i = 1; i <= L; i++) {
        let n = cells[i - 1] !== FILLED ? fc[base + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && this.noEmpty(s, i)) {
          if (j === 1) n += fc[s];
          else if (s >= 1 && cells[s - 1] !== FILLED) n += fc[prev + s - 1];
        }
        fc[base + i] = cap(n);
      }
    }
    return fc[k * S + L];
  }

  // Per-cell fill marginals of a line under a uniform prior over its
  // consistent placements. Self-normalising (marginal[c] =
  // S * fillCnt[c] / sum(fillCnt), S = filled cells per placement),
  // so the count cap cannot inflate the ratios. Returns {total, marg};
  // `marg` is scratch and must be consumed immediately.
  marginals(cells, clue) {
    const L = cells.length;
    const k = clue.length;
    const S = this.S;
    const fc = this.fwdCnt;
    const bc = this.bwdCnt;
    this.prefix(cells);
    const cap = (v) => (v > COUNT_CAP ? COUNT_CAP : v);
    for (let i = 0; i <= L; i++) fc[i] = this.noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * S;
      const prev = (j - 1) * S;
      fc[base] = 0; // j >= 1 blocks never fit in zero cells (stale buffer!)
      for (let i = 1; i <= L; i++) {
        let n = cells[i - 1] !== FILLED ? fc[base + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && this.noEmpty(s, i)) {
          if (j === 1) n += fc[s];
          else if (s >= 1 && cells[s - 1] !== FILLED) n += fc[prev + s - 1];
        }
        fc[base + i] = cap(n);
      }
    }
    for (let i = 0; i <= L; i++) bc[k * S + i] = this.noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * S;
      const next = (j + 1) * S;
      bc[base + L] = 0; // blocks j..k-1 never fit in an empty suffix (stale buffer!)
      for (let i = L - 1; i >= 0; i--) {
        let n = cells[i] !== FILLED ? bc[base + i + 1] : 0;
        const e = i + len;
        if (e <= L && this.noEmpty(i, e)) {
          if (j === k - 1) n += bc[k * S + e];
          else if (e < L && cells[e] !== FILLED) n += bc[next + e + 1];
        }
        bc[base + i] = cap(n);
      }
    }
    const total = fc[k * S + L];
    const fillCnt = this.fillCnt;
    for (let c = 0; c < L; c++) fillCnt[c] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!this.noEmpty(s, s + len)) continue;
        let left;
        if (j === 0) left = this.noFilled(0, s) ? 1 : 0;
        else left = s >= 1 && cells[s - 1] !== FILLED ? fc[j * S + s - 1] : 0;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = this.noFilled(e, L) ? 1 : 0;
        else right = e < L && cells[e] !== FILLED ? bc[(j + 1) * S + e + 1] : 0;
        if (!right) continue;
        const ways = Math.min(left, COUNT_CAP) * Math.min(right, COUNT_CAP);
        for (let c = s; c < e; c++) fillCnt[c] = Math.min(fillCnt[c] + ways, COUNT_CAP * COUNT_CAP);
      }
    }
    const filledTotal = clue.reduce((a, b) => a + b, 0);
    let sum = 0;
    for (let c = 0; c < L; c++) sum += fillCnt[c];
    const marg = this.fillCnt; // same scratch, now holding marginals
    if (sum <= 0 || filledTotal === 0) {
      for (let c = 0; c < L; c++) marg[c] = 0;
    } else {
      for (let c = 0; c < L; c++) marg[c] = (filledTotal * fillCnt[c]) / sum;
    }
    return { total, marg };
  }
}

class Solver {
  constructor(puzzle) {
    this.p = puzzle;
    this.W = puzzle.width;
    this.H = puzzle.height;
    let maxBlocks = 0;
    for (const c of puzzle.rows) maxBlocks = Math.max(maxBlocks, c.length);
    for (const c of puzzle.cols) maxBlocks = Math.max(maxBlocks, c.length);
    this.lines = new LineSolver(Math.max(this.W, this.H), maxBlocks);
    this.rowBuf = new Int8Array(this.W);
    this.rowOut = new Int8Array(this.W);
    this.colBuf = new Int8Array(this.H);
    this.colOut = new Int8Array(this.H);
    this.rowDirty = new Uint8Array(this.H);
    this.colDirty = new Uint8Array(this.W);
    this.work = 0; // line solves spent on this puzzle
    this.pool = 0; // remaining global work pool, set by the driver
    this.nodes = 0; // search nodes visited
    this.probes = 0; // probe rounds run
  }

  // Line solving to a fixed point on `grid` (changed in place).
  // `dirtyRows`/`dirtyCols` limit the first pass; null means all dirty.
  // Returns 'solved' | 'stuck' | 'contradiction'.
  propagate(grid, dirtyRows, dirtyCols) {
    const { width: W, height: H, rows, cols } = this.p;
    const rowDirty = this.rowDirty;
    const colDirty = this.colDirty;
    if (dirtyRows) rowDirty.set(dirtyRows); else rowDirty.fill(1);
    if (dirtyCols) colDirty.set(dirtyCols); else colDirty.fill(1);
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.rowBuf[x] = grid[y * W + x];
          if (this.rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.pool) return 'stuck';
        if (!this.lines.solve(this.rowBuf, rows[y], this.rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.colBuf[y] = grid[y * W + x];
          if (this.colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.pool) return 'stuck';
        if (!this.lines.solve(this.colBuf, cols[x], this.colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid) {
    const { width: W, height: H, rows, cols } = this.p;
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    const clueOf = (cells) => {
      const out = [];
      let run = 0;
      for (const c of cells) {
        if (c === FILLED) run++;
        else if (run > 0) { out.push(run); run = 0; }
      }
      if (run > 0) out.push(run);
      return out;
    };
    for (let y = 0; y < H; y++) {
      if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      const col = [];
      for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
      if (!same(clueOf(col), cols[x])) return false;
    }
    return true;
  }

  // The most constrained line: fewest unknown cells. Returns
  // {isRow, index, n} or null when no unknown cell is left.
  mostConstrainedLine(grid) {
    const { width: W, height: H } = this.p;
    let best = null;
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && (!best || n < best.n)) best = { isRow: true, index: y, n };
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && (!best || n < best.n)) best = { isRow: false, index: x, n };
    }
    return best;
  }

  // Trial: set one cell, propagate a copy. Returns the copy's status
  // and the copy (the copy is only kept by the caller when useful).
  trial(grid, cell, value) {
    const g = grid.slice();
    g[cell] = value;
    const { width: W } = this.p;
    const dr = new Uint8Array(this.H);
    const dc = new Uint8Array(this.W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const status = this.propagate(g, dr, dc);
    return { grid: g, status };
  }

  // Probe the most constrained line: try each of its unknown cells
  // both ways. A contradicting value is ruled out; cells both trials
  // agree on are fixed. Returns 'solved' | 'stuck' | 'contradiction'.
  probe(grid) {
    this.probes++;
    const line = this.mostConstrainedLine(grid);
    if (!line) return 'stuck';
    const { width: W } = this.p;
    const cells = [];
    if (line.isRow) {
      for (let x = 0; x < W; x++) if (grid[line.index * W + x] === UNKNOWN) cells.push(line.index * W + x);
    } else {
      for (let y = 0; y < this.H; y++) if (grid[y * W + line.index] === UNKNOWN) cells.push(y * W + line.index);
    }
    let changed = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (this.work > this.pool) return 'stuck';
      const a = this.trial(grid, cell, FILLED);
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const b = this.trial(grid, cell, EMPTY);
      if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        // Cell must be EMPTY: adopt trial b's grid (it propagated further).
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        // Both stuck: fix every cell the two trials agree on.
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
      }
    }
    if (!changed) return 'stuck';
    return this.propagate(grid, null, null);
  }

  // Choose the branch: the line with the fewest consistent placements.
  // When that line has few enough placements to enumerate (<= 64), the
  // branch is over whole placements — each child fixes the entire line
  // at once, which prunes far harder than branching on one cell.
  // Otherwise fall back to branching on a single cell: within the
  // most constrained line, the unknown cell whose combined row x
  // column fill marginal is closest to 1/2 (maximum information gain;
  // the two marginals are combined as independent evidence).
  // Returns {placements, isRow, index} or {cell, tryFilledFirst}.
  branchChoice(grid) {
    const { width: W, height: H, rows, cols } = this.p;
    // Rank lines by placement count (cheap forward counting DP only).
    let best = null; // {total, isRow, index, n}
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n === 0) continue;
      for (let x = 0; x < W; x++) this.rowBuf[x] = grid[y * W + x];
      const total = this.lines.countPlacements(this.rowBuf, rows[y]);
      if (total <= 1) continue; // determined; propagation would have forced it
      if (!best || total < best.total || (total === best.total && n < best.n)) {
        best = { total, isRow: true, index: y, n };
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n === 0) continue;
      for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
      const total = this.lines.countPlacements(this.colBuf, cols[x]);
      if (total <= 1) continue; // determined; propagation would have forced it
      if (!best || total < best.total || (total === best.total && n < best.n)) {
        best = { total, isRow: false, index: x, n };
      }
    }
    if (!best) return null;
    if (best.total <= 64) {
      const L0 = best.isRow ? W : H;
      const line0 = best.isRow ? this.rowBuf : this.colBuf;
      if (best.isRow) for (let x = 0; x < W; x++) line0[x] = grid[best.index * W + x];
      else for (let y = 0; y < H; y++) line0[y] = grid[y * W + best.index];
      const clue0 = best.isRow ? rows[best.index] : cols[best.index];
      const placements = this.lines.enumeratePlacements(line0.subarray(0, L0), clue0, 64);
      if (placements && placements.length > 1) {
        return { placements, isRow: best.isRow, index: best.index };
      }
      // Enumeration disagreed with the count (should not happen);
      // fall through to cell branching.
    }
    // Cell branching: marginals of the chosen line (copied out before
    // reuse of the marginal scratch).
    const L = best.isRow ? W : H;
    const line = best.isRow ? this.rowBuf : this.colBuf;
    if (best.isRow) for (let x = 0; x < W; x++) line[x] = grid[best.index * W + x];
    else for (let y = 0; y < H; y++) line[y] = grid[y * W + best.index];
    const clue = best.isRow ? rows[best.index] : cols[best.index];
    const { marg } = this.lines.marginals(line.subarray(0, L), clue);
    const ownMarg = new Float64Array(L);
    ownMarg.set(marg.subarray(0, L));
    const clamp01 = (v) => (v < 0.001 ? 0.001 : v > 0.999 ? 0.999 : v);
    let cell = -1;
    let bestGap = Infinity;
    let bestBelief = 0.5;
    for (let c = 0; c < L; c++) {
      if (line[c] !== UNKNOWN) continue;
      const r = clamp01(ownMarg[c]);
      // Crossing line's marginal for this cell.
      let cm;
      if (best.isRow) {
        for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + c];
        const m2 = this.lines.marginals(this.colBuf, cols[c]).marg;
        cm = m2[best.index];
      } else {
        for (let x = 0; x < W; x++) this.rowBuf[x] = grid[c * W + x];
        const m2 = this.lines.marginals(this.rowBuf, rows[c]).marg;
        cm = m2[best.index];
      }
      const q = clamp01(cm);
      const belief = (r * q) / (r * q + (1 - r) * (1 - q));
      const gap = Math.abs(belief - 0.5);
      if (gap < bestGap) {
        bestGap = gap;
        bestBelief = belief;
        cell = best.isRow ? best.index * W + c : c * W + best.index;
      }
    }
    if (cell < 0) return null;
    return { cell, tryFilledFirst: bestBelief >= 0.5 };
  }

  // Depth-first search with propagation at every node and probing only
  // near the root (where it pays for itself). Returns a solved grid,
  // or null when the budget runs out / no solution.
  search(grid, depth) {
    this.nodes++;
    const status = this.propagate(grid, null, null);
    if (status === 'solved') return grid;
    if (status === 'contradiction' || this.work > this.pool) return null;
    if (depth <= 1) {
      const p = this.probe(grid);
      if (p === 'solved') return grid;
      if (p === 'contradiction' || this.work > this.pool) return null;
    }
    const choice = this.branchChoice(grid);
    if (!choice) return null;
    if (choice.placements) {
      // Placement branch: each child fixes the whole line at once.
      for (const pl of choice.placements) {
        const g = grid.slice();
        if (choice.isRow) {
          for (let x = 0; x < this.W; x++) g[choice.index * this.W + x] = pl[x];
        } else {
          for (let y = 0; y < this.H; y++) g[y * this.W + choice.index] = pl[y];
        }
        const r = this.search(g, depth + 1);
        if (r) return r;
        if (this.work > this.pool) return null;
      }
      return null;
    }
    const order = choice.tryFilledFirst ? [FILLED, EMPTY] : [EMPTY, FILLED];
    for (const v of order) {
      const g = grid.slice();
      g[choice.cell] = v;
      const r = this.search(g, depth + 1);
      if (r) return r;
      if (this.work > this.pool) return null;
    }
    return null;
  }

  solve() {
    const grid = new Int8Array(this.W * this.H);
    const solved = this.search(grid, 0);
    return solved ?? grid; // budget out: partial grid, unknowns stay 0
  }
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort().filter((id) => {
    try { return readFileSync(join(I, id, 'puzzle.txt'), 'utf8').length >= 0; } catch { return false; }
  });
  // Cell counts, for the proportional budget split.
  const puzzles = ids.map((id) => {
    const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    return { id, puzzle, cells: puzzle.width * puzzle.height };
  });
  let pool = TOTAL_WORK;
  let cellsLeft = puzzles.reduce((a, p) => a + p.cells, 0);
  for (const { id, puzzle, cells } of puzzles) {
    // This puzzle's share of the remaining pool, proportional to its
    // share of the remaining cells (leftover flows forward).
    const share = Math.max(1000, Math.floor((pool * cells) / cellsLeft));
    const solver = new Solver(puzzle);
    solver.pool = share;
    const grid = solver.solve();
    pool -= solver.work;
    cellsLeft -= cells;
    if (process.env.MAKEFUN_DEBUG) {
      console.error(`${id} ${puzzle.width}x${puzzle.height} share=${share} work=${solver.work} nodes=${solver.nodes} probes=${solver.probes} solved=${solver.verify(grid)} poolLeft=${pool}`);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();

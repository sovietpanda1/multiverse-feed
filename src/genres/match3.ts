// ============================================================================
// Match-3 board as plain data + pure rules (puzzle skill: "model the board as plain
// data; the view animates events"). No rendering, no DOM — fully unit-testable.
//
//   tile types 0..TYPES-1, BOMB = 5 (3×3 blast, never matches by colour)
//   special[i]: 0 none · 1 row-clear · 2 col-clear   (made from a run of 4)
//   a run of 5+ makes a BOMB in place (decided BEFORE clearing, at the swapped cell)
//   resolveStep() = one cascade step; callers loop until it returns cleared = 0
// ============================================================================

export const COLS = 7;
export const ROWS = 8;
export const N = COLS * ROWS;
export const TYPES = 5;
export const BOMB = 5;
export const EMPTY = -1;

export interface Board {
  grid: Int8Array;
  special: Int8Array;
  /** view-only: how many cells each tile still has to fall (animated to 0 by the view) */
  fall: Float32Array;
}

export interface StepResult {
  cleared: number;
  specialsMade: number;
  blasts: number;
  /** centre cells of cleared runs (for particles / number pops) */
  hits: number[];
}

export function createBoard(): Board {
  return { grid: new Int8Array(N).fill(EMPTY), special: new Int8Array(N), fall: new Float32Array(N) };
}

export const col = (i: number) => i % COLS;
export const row = (i: number) => Math.floor(i / COLS);

export function adjacent(a: number, b: number): boolean {
  if (a < 0 || b < 0 || a >= N || b >= N) return false;
  return (Math.abs(a - b) === 1 && row(a) === row(b)) || (Math.abs(a - b) === COLS && col(a) === col(b));
}

export function swap(b: Board, a: number, c: number): void {
  const g = b.grid[a];
  b.grid[a] = b.grid[c];
  b.grid[c] = g;
  const s = b.special[a];
  b.special[a] = b.special[c];
  b.special[c] = s;
}

interface Run {
  cells: number[];
  horizontal: boolean;
}

/** All maximal runs of ≥3 equal colours (bombs never match by colour). */
export function findRuns(b: Board): Run[] {
  const runs: Run[] = [];
  const g = b.grid;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; ) {
      const v = g[r * COLS + c];
      let k = 1;
      while (c + k < COLS && g[r * COLS + c + k] === v) k++;
      if (v >= 0 && v !== BOMB && k >= 3) runs.push({ cells: Array.from({ length: k }, (_, i) => r * COLS + c + i), horizontal: true });
      c += k;
    }
  for (let c = 0; c < COLS; c++)
    for (let r = 0; r < ROWS; ) {
      const v = g[r * COLS + c];
      let k = 1;
      while (r + k < ROWS && g[(r + k) * COLS + c] === v) k++;
      if (v >= 0 && v !== BOMB && k >= 3) runs.push({ cells: Array.from({ length: k }, (_, i) => (r + i) * COLS + c), horizontal: false });
      r += k;
    }
  return runs;
}

export function hasMatch(b: Board): boolean {
  return findRuns(b).length > 0;
}

/** First valid move (swap that creates a match or detonates a bomb), or null. */
export function findMove(b: Board): [number, number] | null {
  for (let i = 0; i < N; i++)
    for (const j of [i + 1, i + COLS]) {
      if (!adjacent(i, j)) continue;
      if (b.grid[i] === BOMB || b.grid[j] === BOMB) return [i, j];
      swap(b, i, j);
      const ok = hasMatch(b);
      swap(b, i, j);
      if (ok) return [i, j];
    }
  return null;
}

/** Fresh playable board: no ready-made match, at least one move. */
export function fillPlayable(b: Board, rand: () => number): void {
  b.special.fill(0);
  b.fall.fill(0);
  for (let attempt = 0; attempt < 200; attempt++) {
    for (let i = 0; i < N; i++) {
      let v: number;
      do v = Math.floor(rand() * TYPES);
      // avoid creating a run while filling (left-left / up-up)
      while (
        (col(i) >= 2 && b.grid[i - 1] === v && b.grid[i - 2] === v) ||
        (row(i) >= 2 && b.grid[i - COLS] === v && b.grid[i - 2 * COLS] === v)
      );
      b.grid[i] = v;
    }
    if (findMove(b)) return;
  }
}

function blastArea(mark: Uint8Array, center: number): void {
  for (let r = row(center) - 1; r <= row(center) + 1; r++)
    for (let c = col(center) - 1; c <= col(center) + 1; c++) if (r >= 0 && r < ROWS && c >= 0 && c < COLS) mark[r * COLS + c] = 1;
}

/**
 * One cascade step. `forceBlast` = a bomb the player swapped (detonates without a match).
 * `swapCells` = where a newly created special should appear (the moved tile), else run centre.
 */
export function resolveStep(
  b: Board,
  rand: () => number,
  opts: { specialChance: number; swapCells?: [number, number]; forceBlast?: number },
): StepResult {
  const mark = new Uint8Array(N);
  const res: StepResult = { cleared: 0, specialsMade: 0, blasts: 0, hits: [] };
  const runs = findRuns(b);
  for (const r of runs) for (const c of r.cells) mark[c] = 1;
  if (opts.forceBlast !== undefined) {
    blastArea(mark, opts.forceBlast);
    res.blasts++;
    res.hits.push(opts.forceBlast);
  }
  if (!runs.length && opts.forceBlast === undefined) return res;

  // decide specials BEFORE clearing (puzzle skill gotcha)
  const keep = new Map<number, { type: number; special: number }>();
  for (const r of runs) {
    res.hits.push(r.cells[r.cells.length >> 1]);
    if (r.cells.length < 4) continue;
    const at = r.cells.find((c) => opts.swapCells?.includes(c)) ?? r.cells[r.cells.length >> 1];
    if (r.cells.length >= 5) keep.set(at, { type: BOMB, special: 0 });
    else keep.set(at, { type: b.grid[at], special: r.horizontal ? 1 : 2 });
  }

  // chain: marked specials/bombs fire their own areas (iterate until no new cells)
  const fired = new Uint8Array(N);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < N; i++) {
      if (!mark[i] || fired[i] || keep.has(i)) continue;
      if (b.special[i] === 1) for (let c = 0; c < COLS; c++) mark[row(i) * COLS + c] = 1;
      else if (b.special[i] === 2) for (let r = 0; r < ROWS; r++) mark[r * COLS + col(i)] = 1;
      else if (b.grid[i] === BOMB) blastArea(mark, i);
      else continue;
      fired[i] = 1;
      res.blasts++;
      changed = true;
    }
  }

  // clear
  for (let i = 0; i < N; i++) {
    if (!mark[i]) continue;
    const k = keep.get(i);
    if (k) {
      b.grid[i] = k.type;
      b.special[i] = k.special;
      res.specialsMade++;
    } else {
      b.grid[i] = EMPTY;
      b.special[i] = 0;
      res.cleared++;
    }
  }

  // gravity + refill, recording fall distances for the view
  for (let c = 0; c < COLS; c++) {
    let write = ROWS - 1;
    for (let r = ROWS - 1; r >= 0; r--) {
      const i = r * COLS + c;
      if (b.grid[i] === EMPTY) continue;
      const w = write * COLS + c;
      if (w !== i) {
        b.grid[w] = b.grid[i];
        b.special[w] = b.special[i];
        b.fall[w] = write - r + b.fall[i];
        b.grid[i] = EMPTY;
        b.special[i] = 0;
        b.fall[i] = 0;
      }
      write--;
    }
    const spawned = write + 1;
    for (let r = write; r >= 0; r--) {
      const i = r * COLS + c;
      b.grid[i] = rand() < opts.specialChance ? BOMB : Math.floor(rand() * TYPES);
      b.special[i] = 0;
      b.fall[i] = spawned; // new tiles drop in from above the board
    }
  }
  return res;
}

/** Keep piece variety, remove ready matches, guarantee a move. */
export function reshuffle(b: Board, rand: () => number): void {
  fillPlayable(b, rand);
}

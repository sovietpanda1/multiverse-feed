// Checks required by the downloaded skills: game-feel, fps-shooter, input-systems, puzzle.
import { describe, expect, it } from 'vitest';
import { Fx } from '../src/fx/fx';
import { ActionBuffer, fireClock } from '../src/genres/runtime';
import { BOMB, COLS, EMPTY, N, ROWS, createBoard, fillPlayable, findMove, findRuns, hasMatch, resolveStep } from '../src/genres/match3';
import { rng } from '../src/z/rng';

describe('game-feel (juice never sticks)', () => {
  it('trauma decays to exactly 0 within 1/decay seconds of real time', () => {
    const fx = new Fx(null, () => 0);
    fx.addTrauma(1);
    for (let t = 0; t < 1 / fx.decay + 0.02; t += 1 / 60) fx.update(1 / 60, 1 / 60);
    expect(fx.trauma).toBe(0);
    expect([fx.offX, fx.offY, fx.roll]).toEqual([0, 0, 0]); // snapped to rest
  });

  it('overlapping hit-stops (30 ms apart) restore time scale to 1 after the stop, and never lock', () => {
    let now = 0;
    const fx = new Fx(null, () => now);
    fx.hitStop(0.12);
    now += 30;
    fx.hitStop(0.12); // ignored while a stop is active (no stacking lock-ups)
    expect(fx.timeScale).toBeLessThan(1);
    now += 200;
    fx.update(0.2, 0.2 * fx.timeScale);
    expect(fx.timeScale).toBe(1);
  });

  it('hit flash / squash returns to rest', () => {
    const fx = new Fx(null, () => 0);
    fx.flash(7);
    for (let i = 0; i < 20; i++) fx.update(1 / 60, 1 / 60);
    expect(fx.squash(7)).toBe(0);
  });

  it('flashes are capped at 3 per second (WCAG 2.3.1) and reduce-flash dims them', () => {
    let now = 0;
    const fx = new Fx(null, () => now);
    let shown = 0;
    for (let i = 0; i < 6; i++) {
      fx.flashA = 0;
      fx.screenFlash(0.4, '#fff');
      if (fx.flashA > 0) shown++;
      now += 100;
    }
    expect(shown).toBe(3);
    fx.settings.reduceFlash = true;
    now += 2000;
    fx.screenFlash(0.4, '#fff');
    expect(fx.flashA).toBeLessThanOrEqual(0.12);
  });
});

describe('fps-shooter: fire rate survives frame rate', () => {
  for (const fps of [30, 60, 144]) {
    it(`10 s of full-auto at ${fps} FPS fires rate × 10 (±1)`, () => {
      const rate = 9.75;
      const clock = { t: 0 };
      let shots = 0;
      for (let f = 0; f < fps * 10; f++) shots += fireClock(clock, 1 / fps, 1 / rate, true);
      expect(Math.abs(shots - rate * 10)).toBeLessThanOrEqual(1);
    });
  }
  it('an idle gap does not bank extra shots', () => {
    const clock = { t: 0 };
    for (let f = 0; f < 600; f++) fireClock(clock, 1 / 60, 0.1, false);
    expect(fireClock(clock, 1 / 60, 0.1, true)).toBe(1);
  });
});

describe('input-systems: action buffer', () => {
  it('a press fires once inside the window and expires after it', () => {
    const b = new ActionBuffer(0.15);
    b.press('dash', 1.0);
    expect(b.consume('dash', 1.1)).toBe(true);
    expect(b.consume('dash', 1.1)).toBe(false); // one press = one action
    b.press('dash', 2.0);
    expect(b.consume('dash', 2.2)).toBe(false); // expired
  });
});

describe('puzzle: match-3 board rules', () => {
  it('2,000 generated boards: no ready-made match and at least one valid move', () => {
    const r = rng(1);
    const b = createBoard();
    for (let i = 0; i < 2000; i++) {
      fillPlayable(b, r);
      expect(hasMatch(b)).toBe(false);
      expect(findMove(b)).not.toBeNull();
    }
  });

  it('cascades resolve to a stable board that is full again', () => {
    const r = rng(2);
    const b = createBoard();
    for (let trial = 0; trial < 300; trial++) {
      fillPlayable(b, r);
      const [a, c] = findMove(b)!;
      const t = b.grid[a];
      b.grid[a] = b.grid[c];
      b.grid[c] = t;
      let steps = 0;
      while (resolveStep(b, r, { specialChance: 0.1, swapCells: [a, c] }).cleared > 0) expect(++steps).toBeLessThan(60);
      expect(findRuns(b).length).toBe(0);
      for (let i = 0; i < N; i++) expect(b.grid[i]).not.toBe(EMPTY);
    }
  });

  it('a run of 4 creates a line-clear special at the swapped cell (decided before clearing)', () => {
    const b = createBoard();
    for (let i = 0; i < N; i++) b.grid[i] = 2 + ((i % COLS) + 2 * Math.floor(i / COLS)) % 3; // run-free filler (types 2..4)
    const r0 = (ROWS - 1) * COLS;
    for (let c = 0; c < 4; c++) b.grid[r0 + c] = 0; // ■■■■ on the bottom row
    for (let c = 4; c < COLS; c++) b.grid[r0 + c] = 1;
    const res = resolveStep(b, rng(3), { specialChance: 0, swapCells: [r0 + 2, r0 + 2 - COLS] });
    expect(res.specialsMade).toBe(1);
    expect(b.special[r0 + 2]).toBe(1); // horizontal run → row-clear
    expect(b.grid[r0 + 2]).toBe(0);
  });

  it('a bomb swap detonates a 3×3 area', () => {
    const b = createBoard();
    fillPlayable(b, rng(4));
    const centre = 3 * COLS + 3;
    b.grid[centre] = BOMB;
    const res = resolveStep(b, rng(5), { specialChance: 0, forceBlast: centre });
    expect(res.blasts).toBeGreaterThanOrEqual(1);
    expect(res.cleared).toBeGreaterThanOrEqual(8);
  });
});

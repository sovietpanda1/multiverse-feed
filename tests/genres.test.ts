// Headless smoke test of every Y-axis runtime: real spec (Z) → real projection (Rust kernel)
// → ECS over the bus memory → full-length session with random touch input, draw() included.
import { describe, expect, it } from 'vitest';
import { WasmBus } from '../src/bus/bus';
import { loadWasmKernel } from '../src/bus/kernel';
import { ADDR, SLOT_BLOCKS_OFFSET, slotBase } from '../src/bus/layout';
import { baseStats, statsToArray } from '../src/core/stats';
import { C, createWorld, each } from '../src/ecs/world';
import { GENRES, paramsFor } from '../src/genres/params';
import { createRuntimes } from '../src/genres/registry';
import { VIEW_H, VIEW_W, buildGlyphs, fillParams, type GameContext } from '../src/genres/runtime';
import { composeSlotImage } from '../src/z/compiler';
import { buildSpec } from '../src/z/generator';
import { rng } from '../src/z/rng';
import { Fx } from '../src/fx/fx';

/** Canvas 2D mock: accepts every call/assignment, returns sane values. */
function mockCanvas(): CanvasRenderingContext2D {
  const fn: unknown = new Proxy(() => undefined, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : fn),
    apply: () => undefined,
    set: () => true,
  });
  return fn as CanvasRenderingContext2D;
}

describe('every genre runtime runs a full session', () => {
  for (const genre of GENRES) {
    it(`${genre}: plays to the time limit without errors, params finite, result valid`, async () => {
      const bus = WasmBus.create();
      const kernel = await loadWasmKernel(bus.memory, bus.shared);
      bus.writeX(statsToArray({ ...baseStats(), damage: 60, agility: 35, luck: 25 }), kernel);
      const world = createWorld(bus.memory.buffer);
      const runtimes = createRuntimes();
      const results: string[] = [];

      for (const [ti, topics] of ([['dog', 'bank_heist'], ['wizard', 'medieval'], ['robots', 'space']] as [string, string][]).entries()) {
        const spec = buildSpec({ seq: ti, playerSeed: 3, timeMs: 0, player: { xHat: Array.from(bus.xHat.subarray(0, 9)), recent: [] }, force: { genre, topics } });
        const r = bus.commitImage(composeSlotImage(spec))!;
        expect(bus.swapToNext()).toBe(r.slot);
        const defs = paramsFor(genre);
        kernel.project(slotBase(r.slot) + SLOT_BLOCKS_OFFSET, defs.length, ADDR.X_HAT, ADDR.D, ADDR.Y_OUT);
        const p: Record<string, number> = {};
        fillParams(defs, bus.y, p);
        for (const d of defs) {
          expect(Number.isFinite(p[d.key])).toBe(true);
          expect(p[d.key]).toBeGreaterThanOrEqual(Math.min(d.lo, d.hi) - 0.5);
          expect(p[d.key]).toBeLessThanOrEqual(Math.max(d.lo, d.hi) + 0.5);
        }
        world.reset();
        const rand = rng(spec.seed);
        const ctx: GameContext = {
          world, spec, p, rand, glyphs: buildGlyphs(spec), elapsed: 0,
          input: { keys: new Set(), px: 0, py: 0, down: false, ox: 0, oy: 0, dx: 0, dy: 0, clicks: [], flicks: [], touches: [] },
          texts: Array.from({ length: 64 }, () => ({ text: '', color: '' })),
          floatText: () => undefined,
          fx: new Fx(null, () => 0),
        };
        const rt = runtimes[genre];
        rt.enter(ctx);
        const g = mockCanvas();
        const monkey = rng(99 + ti);
        let result = null;
        const dt = 1 / 30;
        for (let f = 0; f < 30 * (Math.max(spec.objective.timeLimitSec, 180) + 35) && !result; f++) {
          const inp = ctx.input;
          // random phone input: taps, holds/drags, flicks
          const x = monkey() * VIEW_W;
          const y = 100 + monkey() * (VIEW_H - 200);
          if (monkey() < 0.25) inp.clicks.push({ x, y });
          if (monkey() < 0.05) inp.flicks.push({ x0: x, y0: y, x1: x + (monkey() - 0.5) * 120, y1: y - monkey() * 200, dt: 200 });
          inp.down = monkey() < 0.4;
          if (inp.down) {
            inp.ox = VIEW_W / 2;
            inp.oy = 500;
            inp.px = x;
            inp.py = y;
            inp.dx = (monkey() - 0.5) * 20;
            inp.dy = (monkey() - 0.5) * 20;
          }
          // multi-touch: a joystick thumb + sometimes a second finger
          inp.touches = inp.down ? [{ id: 1, x, y, ox: VIEW_W / 2, oy: 500, t0: 0 }] : [];
          if (monkey() < 0.2) inp.touches.push({ id: 2, x: VIEW_W - 60, y: VIEW_H - 150, ox: VIEW_W - 60, oy: VIEW_H - 150, t0: 0 });
          result = rt.update(ctx, dt);
          ctx.elapsed += dt;
          rt.draw(ctx, g);
          rt.status(ctx);
          inp.clicks.length = 0;
          inp.flicks.length = 0;
          // entity sanity: no NaN positions
          each(world, C.POS, (e) => {
            if (!Number.isFinite(world.x[e]) || !Number.isFinite(world.y[e])) throw new Error(`NaN position on entity ${e}`);
          });
        }
        expect(result, `${genre} never ended`).not.toBeNull();
        expect(result!.perf).toBeGreaterThanOrEqual(0);
        expect(result!.perf).toBeLessThanOrEqual(1);
        expect(Number.isFinite(rt.progress(ctx))).toBe(true);
        results.push(`${topics.join('+')}:${result!.won ? 'W' : 'L'}(${result!.perf.toFixed(2)})`);
      }
      console.log(`[${genre}] ${results.join('  ')}`);
    });
  }
});

import { describe, expect, it } from 'vitest';
import { WasmBus } from '../src/bus/bus';
import { jsKernel, loadWasmKernel, type Kernel } from '../src/bus/kernel';
import { ADDR, K_MAX, PAGES } from '../src/bus/layout';
import { BASE_STAT, NP, N_STATS, STATS, STAT_REF, type StatVector, baseStats, statsToArray } from '../src/core/stats';
import { GENRES, ROGUELIKE_PARAMS, TYCOON_PARAMS, paramsFor, type GenreId } from '../src/genres/params';
import { compileBlocks } from '../src/z/compiler';
import { buildSpec } from '../src/z/generator';
import { rng } from '../src/z/rng';
import type { GameSpec } from '../src/z/schema';

const player = { xHat: new Array(9).fill(Math.log1p(1)), recent: [] };

function specFor(genre: GenreId): GameSpec {
  return buildSpec({
    seq: 0,
    playerSeed: 1,
    timeMs: 0,
    player,
    force: { genre, topics: genre === 'roguelike' ? ['dog', 'bank_heist'] : ['robots', 'farm'] },
  });
}

/** Run the full X → y pipeline on a given kernel over a given memory. */
function project(kernel: Kernel, mem: WebAssembly.Memory, raw: number[], spec: GameSpec): Float32Array {
  const f32 = new Float32Array(mem.buffer);
  f32.fill(0, ADDR.BASE / 4, (ADDR.BASE + 0x2000) / 4);
  for (let i = 0; i < raw.length; i++) f32[(ADDR.X_RAW >> 2) + i] = raw[i];
  kernel.prepareX(ADDR.X_RAW, ADDR.X_HAT, 1 / STAT_REF);
  kernel.computeD(ADDR.X_HAT, ADDR.D);
  const blocks = compileBlocks(spec);
  const B = ADDR.ECS; // scratch region for the test (ECS area unused here)
  f32.set(blocks, B >> 2);
  kernel.project(B, blocks.length / 160, ADDR.X_HAT, ADDR.D, ADDR.Y_OUT);
  return f32.slice(ADDR.Y_OUT >> 2, (ADDR.Y_OUT >> 2) + K_MAX);
}

describe('WASM SIMD kernel', () => {
  for (const shared of [true, false]) {
    it(`matches the JS reference (${shared ? 'shared' : 'local'} memory)`, async () => {
      const memW = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES, shared });
      const memJ = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
      const wasm = await loadWasmKernel(memW, shared);
      const js = jsKernel(memJ);
      const r = rng(42);
      for (const genre of GENRES) {
        const spec = specFor(genre);
        for (let trial = 0; trial < 40; trial++) {
          const raw = STATS.map(() => Math.pow(10, r() * 4.5)); // 1 … 30 000
          const a = project(wasm, memW, raw, spec);
          const b = project(js, memJ, raw, spec);
          const defs = paramsFor(genre);
          defs.forEach((d, k) => {
            const span = Math.abs(d.hi - d.lo);
            expect(Math.abs(a[k] - b[k]) / span).toBeLessThan(2e-4);
          });
          // D(x) itself
          const dW = new Float32Array(memW.buffer, ADDR.D, NP * NP);
          const dJ = new Float32Array(memJ.buffer, ADDR.D, NP * NP);
          for (let q = 0; q < NP * NP; q++) expect(Math.abs(dW[q] - dJ[q])).toBeLessThan(2e-5);
        }
      }
    });
  }

  it('D(x) is antisymmetric with a zero diagonal', async () => {
    const mem = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
    const k = await loadWasmKernel(mem, false);
    const f = new Float32Array(mem.buffer);
    [3, 900, 10, 45, 1, 2000, 77, 10, 5].forEach((v, i) => (f[(ADDR.X_RAW >> 2) + i] = v));
    k.prepareX(ADDR.X_RAW, ADDR.X_HAT, 1 / STAT_REF);
    k.computeD(ADDR.X_HAT, ADDR.D);
    const d = new Float32Array(mem.buffer, ADDR.D, NP * NP);
    for (let i = 0; i < NP; i++) {
      expect(Math.abs(d[i * NP + i])).toBe(0);
      for (let j = 0; j < NP; j++) expect(d[i * NP + j]).toBeCloseTo(-d[j * NP + i], 6);
    }
  });
});

describe('X → Y balance properties', () => {
  const run = async (raw: number[], spec: GameSpec) => {
    const mem = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
    return project(await loadWasmKernel(mem, false), mem, raw, spec);
  };

  it('a fresh player lands exactly on each param\'s calibrated start point, for any topic mix', async () => {
    for (const genre of GENRES) {
      const spec = specFor(genre);
      const y = await run(statsToArray(baseStats()), spec);
      paramsFor(genre).forEach((d, k) => {
        const expected = d.lo + (d.hi - d.lo) * d.start;
        expect(Math.abs(y[k] - expected) / Math.abs(d.hi - d.lo)).toBeLessThan(1e-3);
      });
    }
  });

  it('outputs stay inside [lo, hi] for absurd stat vectors (no balance break)', async () => {
    const r = rng(7);
    for (const genre of GENRES) {
      const spec = specFor(genre);
      for (let t = 0; t < 40; t++) {
        const raw = STATS.map(() => (r() < 0.2 ? 0 : Math.pow(10, r() * 7))); // up to 10 million
        const y = await run(raw, spec);
        paramsFor(genre).forEach((d, k) => {
          expect(y[k]).toBeGreaterThanOrEqual(Math.min(d.lo, d.hi) - 1e-4);
          expect(y[k]).toBeLessThanOrEqual(Math.max(d.lo, d.hi) + 1e-4);
        });
      }
    }
  });

  it('soft cap: 10× more stat buys far less than 10× more power', async () => {
    const spec = specFor('roguelike');
    const k = ROGUELIKE_PARAMS.findIndex((p) => p.key === 'attackDamage');
    const at = async (dmg: number) => (await run(statsToArray({ ...baseStats(), damage: dmg }), spec))[k];
    const g1 = (await at(100)) - (await at(BASE_STAT));
    const g2 = (await at(1000)) - (await at(100));
    expect(g1).toBeGreaterThan(0);
    expect(g2).toBeLessThan(g1); // diminishing returns
  });

  it('the differential matrix separates builds with the same total: glass cannon vs tank', async () => {
    const spec = specFor('roguelike');
    const crit = ROGUELIKE_PARAMS.findIndex((p) => p.key === 'critChance');
    const dr = ROGUELIKE_PARAMS.findIndex((p) => p.key === 'damageReduction');
    const glass: StatVector = { ...baseStats(), damage: 200, armor: 10 };
    const tank: StatVector = { ...baseStats(), damage: 10, armor: 200 };
    const yg = await run(statsToArray(glass), spec);
    const yt = await run(statsToArray(tank), spec);
    expect(yg[crit]).toBeGreaterThan(yt[crit]);
    expect(yt[dr]).toBeGreaterThan(yg[dr]);
  });

  it('cross-genre mapping: armor/hp (combat stats) raise tycoon storage', async () => {
    const spec = specFor('tycoon');
    const k = TYCOON_PARAMS.findIndex((p) => p.key === 'storageCap');
    const y0 = await run(statsToArray(baseStats()), spec);
    const y1 = await run(statsToArray({ ...baseStats(), armor: 300, hp: 300 }), spec);
    expect(y1[k]).toBeGreaterThan(y0[k]);
  });
});

describe('bus', () => {
  it('writeX keeps padding lanes of x_hat at zero', async () => {
    const bus = WasmBus.create();
    const k = await loadWasmKernel(bus.memory, bus.shared);
    bus.writeX(statsToArray(baseStats()), k);
    for (let i = N_STATS; i < NP; i++) expect(bus.xHat[i]).toBe(0);
  });
});

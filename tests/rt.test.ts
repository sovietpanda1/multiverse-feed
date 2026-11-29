// Every live genre sim: bot-only rooms end, are deterministic, stay numerically sane; humans replace bots.
import { describe, expect, it } from 'vitest';
import { RT_SIMS } from '../src/rt/registry';
import { applyInput, snapshotRt, type RtState } from '../src/rt/core';
import { buildSpec } from '../src/z/generator';
import type { GenreId } from '../src/genres/params';

function run(genre: GenreId, seed: number, humans = 0): RtState {
  const sim = RT_SIMS[genre]!;
  const spec = buildSpec({ seq: seed, playerSeed: 3, timeMs: 0, player: { xHat: new Array(9).fill(0.7), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
  const st = sim.create(spec, seed, Array.from({ length: humans }, (_, i) => ({ id: `human-${i}-aaaa`, name: `H${i}`, bot: false, p: {} })));
  const dt = 0.05;
  for (let t = 0; t < st.timeLimit + 90 && !st.result; t += dt) {
    // humans idle (exercise the code paths), bots play
    sim.tick(st, dt);
    st.events.length = 0;
    for (const e of st.ents) if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) throw new Error(`${genre}: NaN position on ${e.kind}`);
    if (st.ents.length > 600) throw new Error(`${genre}: entity explosion (${st.ents.length})`);
  }
  return st;
}

describe('live genre sims (shared real-time core)', () => {
  for (const genre of Object.keys(RT_SIMS) as GenreId[]) {
    it(`${genre}: a bot room reaches an ending and is deterministic`, () => {
      const a = run(genre, 5);
      expect(a.result, `${genre} never ended`).not.toBeNull();
      const b = run(genre, 5);
      expect(JSON.stringify(snapshotRt(b))).toBe(JSON.stringify(snapshotRt(a)));
      console.log(`[rt] ${genre.padEnd(14)} t=${a.t.toFixed(0)}s · ${a.result!.text}`);
    });
    it(`${genre}: a joining human takes a seat`, () => {
      const sim = RT_SIMS[genre]!;
      const spec = buildSpec({ seq: 1, playerSeed: 3, timeMs: 0, player: { xHat: new Array(9).fill(0.7), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
      const st = sim.create(spec, 9, []);
      const seats = st.players.length;
      sim.join(st, { id: 'late-joiner-1', name: 'Late', bot: false, p: {} });
      expect(st.players.some((p) => p.id === 'late-joiner-1' && !p.bot)).toBe(true);
      expect(st.players.length).toBeLessThanOrEqual(Math.max(seats, sim.seats));
    });
  }
});

describe('network input is untrusted', () => {
  const spec = (genre: GenreId) => buildSpec({ seq: 1, playerSeed: 3, timeMs: 0, player: { xHat: new Array(9).fill(0.7), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
  it('applyInput clamps, normalizes and drops garbage', () => {
    const st = RT_SIMS.roguelike!.create(spec('roguelike'), 3, [{ id: 'human-x-aaaa', name: 'H', bot: false, p: {} }]);
    applyInput(st, 'human-x-aaaa', { mx: 1e9, my: NaN, a1: 'yes', a2: true, aim: Infinity });
    const inp = st.players.find((p) => p.id === 'human-x-aaaa')!.input;
    expect(inp).toEqual({ mx: 1, my: 0, a1: false, a2: true });
    applyInput(st, 'bot-1', { mx: 1, my: 1 }); // can't drive a bot
    expect(st.players.find((p) => p.id === 'bot-1')!.input.mx).not.toBe(1);
    applyInput(st, 'human-x-aaaa', { mx: 3, my: 4, aim: -1 });
    const i2 = st.players.find((p) => p.id === 'human-x-aaaa')!.input;
    expect(Math.hypot(i2.mx, i2.my)).toBeCloseTo(1);
    expect(i2.aim!).toBeGreaterThanOrEqual(0);
  });
  it('commands with bad arguments are ignored', () => {
    const sim = RT_SIMS.simulation!;
    const st = sim.create(spec('simulation'), 3, [{ id: 'human-x-aaaa', name: 'H', bot: false, p: {} }]);
    const jobs = JSON.stringify(st.arr.jobs);
    for (const arg of [1.5, -1, 99, NaN, 1e12]) sim.command!(st, 'human-x-aaaa', 'plus', arg);
    expect(JSON.stringify(st.arr.jobs)).toBe(jobs);
    const pz = RT_SIMS.puzzle!;
    const ps = pz.create(spec('puzzle'), 3, [{ id: 'human-x-aaaa', name: 'H', bot: false, p: {} }]);
    for (const arg of [1e9, -5, 0.5, 64 * 70 + 1]) pz.command!(ps, 'human-x-aaaa', 'swap', arg);
    expect(ps.arr.g0.length).toBe(56);
  });
});

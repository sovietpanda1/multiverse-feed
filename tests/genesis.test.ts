// Genesis (Rust/WASM): generation, determinism, the VM through the RtSim adapter, X channels.
import { beforeAll, describe, expect, it } from 'vitest';
import { GENRES, paramsFor } from '../src/genres/params';
import { attachGenesis } from '../src/genesis/attach';
import { NEUTRAL, seatMul } from '../src/genesis/channels';
import { decodeGenome, describeGenome, loadGenesis, type Genesis } from '../src/genesis/engine';
import { archNames, genesisSimFor } from '../src/genesis/sim';
import { buildSpec } from '../src/z/generator';
import { validateSpec } from '../src/z/schema';

let G: Genesis;
beforeAll(async () => {
  G = await loadGenesis();
});

const specOf = (genre: (typeof GENRES)[number], seq = 3) =>
  buildSpec({ seq, playerSeed: 0xc0ffee, timeMs: Date.UTC(2026, 10, 25), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });

describe('genesis engine', () => {
  it('loads with the expected ABI', () => {
    expect(G.version).toBe(1);
  });

  it.each([...GENRES])('%s: evolves a valid game and the VM plays it to the end', (genre) => {
    const spec = specOf(genre);
    const report = attachGenesis(G, spec);
    expect(validateSpec(spec)).toEqual([]);
    expect(spec.genome).toHaveLength(200);
    expect(report.candidates.length).toBe(8 + 2 * 6);
    const best = report.candidates[report.best];
    expect(best.valid).toBe(true);
    expect(best.winIdle).toBe(0);
    const g = decodeGenome(spec.genome!);
    expect(g.genre).toBe(GENRES.indexOf(genre));
    expect(describeGenome(g, archNames(spec, g)).length).toBeGreaterThan(2);

    // the adapter: one human (driven like an idle phone) + bots, to the end
    const sim = genesisSimFor(spec, G);
    const st = sim.create(spec, spec.seed, [{ id: 'me', name: 'Me', bot: false, p: {} }]);
    expect(st.players.length).toBe(g.seats);
    expect(st.ents.some((e) => e.kind === 'avatar')).toBe(true);
    let events = 0;
    for (let i = 0; i < 30 * (g.time + 2) && !st.result; i++) {
      sim.tick(st, 1 / 30);
      events += st.events.splice(0).length;
    }
    expect(st.result).not.toBeNull();
    expect(st.t).toBeGreaterThan(5); // an idle human: time ran (events can legitimately be 0 in a solo non-combat game)
    void events;
    expect(sim.hud(st, 'me')[0]).toMatch(/%/);
  }, 30000);

  it('is deterministic: same spec → byte-identical genome', () => {
    const a = specOf('rts', 9);
    const b = specOf('rts', 9);
    attachGenesis(G, a);
    attachGenesis(G, b);
    expect(a.genome).toEqual(b.genome);
  });

  it('different feed slots generate different games', () => {
    const ids = new Set([1, 2, 3, 4, 5].map((s) => {
      const sp = specOf('roguelike', s);
      attachGenesis(G, sp);
      return JSON.stringify(sp.genome);
    }));
    expect(ids.size).toBe(5);
  });

  it('mutate + playtest from JS', () => {
    const sp = specOf('fps');
    attachGenesis(G, sp);
    const m = G.mutate(sp.genome!, 42);
    expect(m).not.toEqual(sp.genome);
    const r = G.playtest(m, 1, 1);
    expect(r.ticks).toBeGreaterThan(10);
  });
});

describe('X channels', () => {
  it('a fresh player (σ = start) maps to neutral multipliers', () => {
    for (const genre of GENRES) {
      const defs = paramsFor(genre);
      const p = Object.fromEntries(defs.map((d) => [d.key, d.lo + (d.hi - d.lo) * d.start]));
      const m = seatMul(defs, p);
      for (const k of ['hp', 'dmg', 'speed', 'rate', 'res', 'reach'] as const) expect(m[k]).toBeCloseTo(NEUTRAL[k], 5);
    }
  });
  it('a stronger build hits harder and cools down faster', () => {
    const defs = paramsFor('fps');
    const at = (s: number) => Object.fromEntries(defs.map((d) => [d.key, d.lo + (d.hi - d.lo) * s]));
    const m = seatMul(defs, at(0.8));
    expect(m.dmg).toBeGreaterThan(1);
    expect(m.rate).toBeGreaterThan(1);
  });
});

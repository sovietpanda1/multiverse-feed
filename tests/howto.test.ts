// Generated onboarding: every generated game gets a sensible how-to card, and the guide arrow
// points at what the game is about.
import { beforeAll, describe, expect, it } from 'vitest';
import { attachGenesis } from '../src/genesis/attach';
import { decodeGenome, loadGenesis, type Genesis } from '../src/genesis/engine';
import { guideTarget, howToPlay } from '../src/genesis/howto';
import { archNames, genesisSimFor } from '../src/genesis/sim';
import { GENRES } from '../src/genres/params';
import { buildSpec } from '../src/z/generator';

let G: Genesis;
beforeAll(async () => {
  G = await loadGenesis();
});
const spec = (genre: (typeof GENRES)[number], seq: number) => {
  const s = buildSpec({ seq, playerSeed: 314, timeMs: Date.UTC(2026, 11, 1), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
  attachGenesis(G, s);
  return s;
};

describe('how-to card', () => {
  it.each([...GENRES])('%s: goal, ≤ 3 rules, controls for the abilities it has', (genre) => {
    for (const seq of [1, 2, 3]) {
      const s = spec(genre, seq);
      const g = decodeGenome(s.genome!);
      const h = howToPlay(g, archNames(s, g));
      expect(h.goal.length).toBeGreaterThan(5);
      expect(h.rules.length).toBeLessThanOrEqual(3);
      expect(h.controls[0]).toMatch(/Drag/);
      expect(h.controls.length).toBe(Math.min(4, 1 + g.abilities.length));
      if (g.grid) expect(h.rules.join(' ')).toMatch(/Crates/);
      if (g.rules.some((r) => r.when === 'deliver')) expect(h.rules.join(' ')).toMatch(/Carry/);
    }
  });
});

describe('guide arrow', () => {
  it('points at the boss / lair to destroy, the thing to carry, or the point to claim', () => {
    let checked = 0;
    for (const genre of GENRES)
      for (let seq = 1; seq <= 4; seq++) {
        const s = spec(genre, seq);
        const g = decodeGenome(s.genome!);
        const sim = genesisSimFor(s, G);
        const st = sim.create(s, s.seed, [{ id: 'me', name: 'me', bot: false, p: {} }]);
        const t = guideTarget(g, st, 'me');
        const carry = g.rules.some((r) => r.then === 'carry');
        const claim = g.rules.some((r) => r.then === 'claim' || r.when === 'hold');
        if (g.grid) expect(t).toBeNull();
        else if (carry) (expect(t, `${genre}: carry`).not.toBeNull(), checked++);
        else if (g.win === 'destroy' && st.ents.some((e) => e.arch === g.winA && !e.dead)) (expect(t?.arch, `${genre}: destroy`).toBe(g.winA), checked++);
        else if (claim) (expect(t, `${genre}: claim`).not.toBeNull(), checked++);
        sim.dispose?.(st);
      }
    expect(checked).toBeGreaterThan(6);
  }, 60000);

  it('while carrying, it points at where the delivery pays', () => {
    for (let seq = 1; seq < 60; seq++) {
      const s = spec('roguelike', seq);
      const g = decodeGenome(s.genome!);
      const del = g.rules.find((r) => r.when === 'deliver');
      if (!del) continue;
      const sim = genesisSimFor(s, G);
      const st = sim.create(s, s.seed, [{ id: 'me', name: 'me', bot: false, p: {} }]);
      st.players[0].data.carry = del.t; // pretend we picked the item up
      const t = guideTarget(g, st, 'me');
      expect(t?.arch).toBe(del.a);
      sim.dispose?.(st);
      return;
    }
    throw new Error('no delivery game found');
  }, 60000);
});

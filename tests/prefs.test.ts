// The feedback loop: reward signal, personal ⊕ global blend, and that learning steers generation.
import { beforeAll, describe, expect, it } from 'vitest';
import { attachGenesis } from '../src/genesis/attach';
import { FEATURES, NF, PREF_FLOATS, PREF_SESSIONS, decodeGenome, loadGenesis, type Genesis } from '../src/genesis/engine';
import { blend, sessionReward, topFeatures } from '../src/genesis/prefs';
import { buildSpec } from '../src/z/generator';

let G: Genesis;
beforeAll(async () => {
  G = await loadGenesis();
});
const spec = (seq: number) =>
  buildSpec({ seq, playerSeed: 77, timeMs: Date.UTC(2026, 10, 29), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre: 'puzzle', topics: ['dog', 'bank_heist'] } });

describe('session reward', () => {
  it('orders: instant skip < late skip < loss at the end < win', () => {
    const r = (o: Partial<Parameters<typeof sessionReward>[0]>) => sessionReward({ elapsed: 0, timeLimit: 60, finished: false, won: false, perf: 0, ...o });
    const skip = r({ elapsed: 2 });
    const late = r({ elapsed: 45 });
    const lost = r({ elapsed: 60, finished: true, perf: 0.3 });
    const won = r({ elapsed: 50, finished: true, won: true, perf: 0.9 });
    expect(skip).toBeLessThan(-0.8);
    expect(skip).toBeLessThan(late);
    expect(late).toBeLessThan(lost);
    expect(lost).toBeLessThan(won);
    for (const v of [skip, late, lost, won]) expect(Math.abs(v)).toBeLessThanOrEqual(1);
  });
});

describe('preference model', () => {
  it('feature names match the Rust layout', () => {
    expect(FEATURES.length).toBe(NF);
    expect(G.features(attachGenesis(G, spec(1)).candidates[0].genome)).toHaveLength(NF);
  });

  it('blend: personal evidence dominates once it exceeds the capped global prior', () => {
    const P = new Array(PREF_FLOATS).fill(0);
    const Gl = new Array(PREF_FLOATS).fill(0);
    P[0] = 1; P[NF] = 40; P[PREF_SESSIONS] = 40;
    Gl[0] = -1; Gl[NF] = 1000; Gl[PREF_SESSIONS] = 1000;
    const b = blend(P, Gl)!;
    expect(b[0]).toBeCloseTo((40 - 20) / 60, 5); // global counts are capped at 20
    expect(blend(null, null)).toBeNull();
  });

  it('a player who keeps skipping combo games stops getting them', () => {
    // learn from simulated sessions: combo games swiped in 3 s, everything else played through
    let p: number[] = new Array(PREF_FLOATS).fill(0);
    const combo = (g: number[]) => decodeGenome(g).rules.some((r) => r.when === 'chain');
    let seenCombo = 0;
    for (let s = 1; s <= 40; s++) {
      const sp = spec(s);
      attachGenesis(G, sp, undefined, p);
      const c = combo(sp.genome!);
      seenCombo += c && s > 20 ? 1 : 0;
      const reward = c ? sessionReward({ elapsed: 3, timeLimit: 60, finished: false, won: false, perf: 0 }) : sessionReward({ elapsed: 55, timeLimit: 60, finished: true, won: true, perf: 0.8 });
      p = G.learn(sp.genome!, reward, p).prefs;
    }
    const chainW = p[FEATURES.indexOf('when:chain')];
    expect(chainW).toBeLessThan(0);
    expect(topFeatures(p, FEATURES).length).toBeGreaterThan(0);
    // late in the stream the generator has learned to avoid what this player skips
    expect(seenCombo).toBeLessThanOrEqual(3);
  }, 60000);
});

// AFK protection: in a co-op game the bots must not win (and farm XP) for a player who never played.
import { beforeAll, describe, expect, it } from 'vitest';
import { STATS } from '../src/core/stats';
import { attachGenesis } from '../src/genesis/attach';
import { decodeGenome, loadGenesis, type Genesis } from '../src/genesis/engine';
import { liveOutcome, verifySession } from '../src/genesis/replay';
import { genesisSimFor } from '../src/genesis/sim';
import { openLiveSession } from '../src/net/liveSession';
import { makeProjector, type Projector } from '../src/sim/project';
import { buildSpec } from '../src/z/generator';
import type { GameSpec } from '../src/z/schema';

let G: Genesis;
let P: Projector;
beforeAll(async () => {
  G = await loadGenesis();
  P = await makeProjector();
});
const stats = STATS.map(() => 10);

/** a co-op game with bot teammates that the team can win */
function coopSpec(): GameSpec {
  for (let seq = 1; seq < 80; seq++) {
    const s = buildSpec({ seq, playerSeed: 2024, timeMs: Date.UTC(2026, 10, 30), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre: 'roguelike', topics: ['dog', 'bank_heist'] } });
    attachGenesis(G, s);
    const g = decodeGenome(s.genome!);
    if (g.mode === 'coop' && g.seats >= 3 && g.win === 'survive') return s;
  }
  throw new Error('no co-op survival game found');
}

function run(spec: GameSpec, active: boolean) {
  const sess = openLiveSession(genesisSimFor(spec, G), spec, { id: 'afk-1', name: 'me', bot: false, p: P.project(spec, stats) }, 0);
  let k = 0;
  while (!sess.state!.result && k < 30 * 200) {
    k++;
    sess.input(active ? { mx: Math.sin(k / 40), my: Math.cos(k / 55), a1: true, a2: false } : { mx: 0, my: 0, a1: false, a2: false });
    sess.update(1 / 30);
  }
  return { st: sess.state!, log: sess.inputLog!()! };
}

describe('AFK protection', () => {
  it('a player who never touched the controls gets neither the team win nor XP — and the server agrees', () => {
    const spec = coopSpec();
    const { st, log } = run(spec, false);
    expect(st.result, 'the game ends').not.toBeNull();
    const o = liveOutcome(st, 'afk-1');
    expect(o.afk).toBe(true);
    expect(o.won).toBe(false);
    expect(o.perf).toBe(0);
    // the server's replay reaches the same verdict (a client claiming the team win is rejected)
    const claim = { specId: spec.id, genre: spec.genre, specXp: spec.rewards.xp };
    const proof = { v: 1 as const, spec, xSeq: 0, log, ended: 'finished' as const };
    expect(verifySession(G, proof, { ...claim, won: false, perf: 0 }, stats, (s, r) => P.project(s, r), 'afk-1')).toMatchObject({ ok: true });
    const teamWon = st.result!.won.length > 0;
    if (teamWon) expect(verifySession(G, proof, { ...claim, won: true, perf: 0.8 }, stats, (s, r) => P.project(s, r), 'afk-1')).toMatchObject({ ok: false });
  }, 60000);

  it('a player who plays is not flagged', () => {
    const spec = coopSpec();
    const { st } = run(spec, true);
    expect(liveOutcome(st, 'afk-1').afk).toBe(false);
  }, 60000);
});

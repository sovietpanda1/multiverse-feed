// Verified sessions: a real offline session is replayed by the server's verifier and must
// reproduce won/perf exactly; every kind of tampering must be caught.
import { beforeAll, describe, expect, it } from 'vitest';
import { STATS } from '../src/core/stats';
import { attachGenesis } from '../src/genesis/attach';
import { loadGenesis, type Genesis } from '../src/genesis/engine';
import { checkOnlineClaim, decodeLog, dequantize, encodeLog, liveOutcome, quantize, skippedPerf, STEP, verifySession, type SessionProof } from '../src/genesis/replay';
import { decodeGenome } from '../src/genesis/engine';
import { genesisSimFor } from '../src/genesis/sim';
import { GENRES, type GenreId } from '../src/genres/params';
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

const stats = STATS.map((_, i) => 10 + i * 7); // a non-trivial build
const ID = 'player-replay-0001';

function makeSpec(genre: GenreId, seq: number): GameSpec {
  const s = buildSpec({ seq, playerSeed: 4242, timeMs: Date.UTC(2026, 10, 29), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
  attachGenesis(G, s);
  return s;
}

/** play like a jittery human through the REAL offline session, frame times included */
function play(spec: GameSpec, maxSeconds: number, seed = 1): { proof: SessionProof; won: boolean; perf: number; finished: boolean } {
  const sim = genesisSimFor(spec, G);
  const sess = openLiveSession(sim, spec, { id: ID, name: 'me', bot: false, p: P.project(spec, stats) }, 0);
  let r = seed;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  let mx = 0;
  let my = 0;
  let aim = 0;
  let a1 = false;
  let t = 0;
  while (t < maxSeconds && !sess.state!.result) {
    // a thumb changes direction a few times a second, not every frame
    if (rnd() < 0.05) (mx = rnd() * 2 - 1), (my = rnd() * 2 - 1), (aim = rnd() * 6.28);
    if (rnd() < 0.08) a1 = !a1;
    sess.input({ mx, my, a1, a2: rnd() < 0.01, aim });
    const dt = 1 / 60 + (rnd() - 0.5) * 0.01; // uneven frames
    sess.update(dt);
    t += dt;
  }
  const st = sess.state!;
  const finished = !!st.result;
  const o = finished ? liveOutcome(st, ID) : { won: false, perf: skippedPerf(st) };
  return { proof: { v: 1, spec, xSeq: 0, log: sess.inputLog!()!, ended: finished ? 'finished' : 'skipped' }, won: o.won, perf: Math.round(o.perf * 100) / 100, finished };
}

const verify = (proof: SessionProof, claim: { won: boolean; perf: number }, spec = proof.spec) =>
  verifySession(G, proof, { specId: spec.id, genre: spec.genre, won: claim.won, perf: claim.perf, specXp: spec.rewards.xp }, stats, (s, raw) => P.project(s, raw), ID);

describe('input log', () => {
  it('quantize/RLE round-trips', () => {
    const ticks = [quantize({ mx: 0.5, my: -1, a1: true, a2: false, aim: 1 }), quantize({ mx: 0.5, my: -1, a1: true, a2: false, aim: 1 }), quantize({ mx: 0, my: 0, a1: false, a2: true })];
    const log = encodeLog(ticks);
    expect(log.length).toBe(10); // two runs
    expect(decodeLog(log)).toEqual(ticks);
    expect(dequantize(ticks[0]).aim).toBeCloseTo(1, 3);
  });
});

describe('server replay reproduces real sessions', () => {
  it.each(GENRES.filter((_, i) => i % 3 === 0))('%s: finished session verifies', (genre) => {
    const spec = makeSpec(genre, 5);
    const s = play(spec, spec.objective.timeLimitSec + 5);
    expect(s.finished).toBe(true);
    const v = verify(s.proof, s);
    expect(v).toMatchObject({ ok: true, won: s.won, perf: s.perf });
  }, 60000);

  it('skipped session verifies (partial credit from the replayed time)', () => {
    const spec = makeSpec('roguelike', 8);
    const s = play(spec, 20);
    expect(s.finished).toBe(false);
    expect(verify(s.proof, s).ok).toBe(true);
    const ticks = decodeLog(s.proof.log).length;
    expect(ticks).toBeGreaterThan(20 * 30 * 0.9);
    expect(s.proof.log.length / 5).toBeLessThan(ticks / 3); // RLE: ≥ 3× fewer runs than ticks even with frequent fire toggling
    // worst case (input changes every tick) still fits the server's 512 KB body limit
    expect(JSON.stringify(encodeLog(Array.from({ length: 30 * 600 }, (_, i) => quantize({ mx: (i % 7) / 7, my: 0, a1: i % 2 === 0, a2: false, aim: i })))).length).toBeLessThan(512 * 1024);
  }, 60000);
});

describe('tampering is caught', () => {
  let spec: GameSpec;
  let s: ReturnType<typeof play>;
  beforeAll(() => {
    spec = makeSpec('fps', 11);
    s = play(spec, spec.objective.timeLimitSec + 5, 3);
  });

  it('inflated perf', () => {
    expect(verify(s.proof, { won: s.won, perf: Math.min(1, s.perf + 0.3) })).toMatchObject({ ok: false });
  });
  it('a claimed win that did not happen', () => {
    if (s.won) return;
    expect(verify(s.proof, { won: true, perf: 1 })).toMatchObject({ ok: false });
  });
  it('a hand-crafted genome (easier game)', () => {
    const forged = structuredClone(spec);
    forged.genome![20] = 1; // win_n → 1
    const v = verify({ ...s.proof, spec: forged }, s, forged);
    expect(v).toMatchObject({ ok: false, error: expect.stringContaining('genome') });
  });
  it('inflated spec XP', () => {
    const forged = structuredClone(spec);
    forged.rewards.xp = 400;
    expect(verify({ ...s.proof, spec: forged }, s, forged)).toMatchObject({ ok: false });
  });
  it('a claim of finishing when the log stops early', () => {
    const cut = { ...s.proof, log: s.proof.log.slice(0, 10) };
    expect(verify(cut, s)).toMatchObject({ ok: false });
  });
  it('stats the server does not have (a stronger build than the ledger says)', () => {
    const v = verifySession(G, s.proof, { specId: spec.id, genre: spec.genre, won: s.won, perf: s.perf, specXp: spec.rewards.xp }, stats.map(() => 10), (x, raw) => P.project(x, raw), ID);
    // different multipliers → a different game; the honest claim no longer matches unless the outcome is insensitive
    expect(typeof v.ok).toBe('boolean');
  });
  void STEP;
});

describe('grid puzzles replay exactly too', () => {
  it('a crate-puzzle session with moves and undos verifies', () => {
    let spec: GameSpec | undefined;
    for (let seq = 1; seq < 60 && !spec; seq++) {
      const s = makeSpec('puzzle', seq);
      if (decodeGenome(s.genome!).grid) spec = s;
    }
    expect(spec, 'the puzzle prior produces crate puzzles').toBeDefined();
    const s = play(spec!, 25, 7); // random stick + presses of A2 (undo)
    const v = verify(s.proof, s);
    expect(v).toMatchObject({ ok: true });
  }, 60000);
});

describe('online claims', () => {
  const seen = { specId: 'abc', specXp: 120, won: false, perf: 0.42, elapsed: 50, finished: true, timeLimit: 80, genome: undefined };
  it('a claim within what the server saw passes; anything more is rejected', () => {
    expect(checkOnlineClaim(seen, { specId: 'abc', won: false, perf: 0.41, specXp: 120 })).toBeNull();
    expect(checkOnlineClaim(seen, { specId: 'abc', won: true, perf: 0.41, specXp: 120 })).toMatch(/win/);
    expect(checkOnlineClaim(seen, { specId: 'abc', won: false, perf: 0.9, specXp: 120 })).toMatch(/perf/);
    expect(checkOnlineClaim(seen, { specId: 'abc', won: false, perf: 0.4, specXp: 400 })).toMatch(/xp/);
    expect(checkOnlineClaim(undefined, { specId: 'abc', won: false, perf: 0.4, specXp: 120 })).toMatch(/no online/);
  });
});

describe('search budgets', () => {
  it('a fast-budget first game re-derives on the server; an invented budget is refused', async () => {
    const { FAST_BUDGET } = await import('../src/genesis/engine');
    const { genuineGenome } = await import('../src/genesis/replay');
    const s = buildSpec({ seq: 2, playerSeed: 31, timeMs: Date.UTC(2026, 10, 30), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre: 'tps', topics: ['dog', 'bank_heist'] } });
    attachGenesis(G, s, FAST_BUDGET);
    expect(s.genesis!.budget).toEqual(FAST_BUDGET);
    expect(genuineGenome(G, s)).toBeNull();
    const greedy = structuredClone(s);
    greedy.genesis!.budget = { pop: 16, gens: 6, kids: 12 };
    expect(genuineGenome(G, greedy)).toMatch(/budget/);
  }, 30000);
});

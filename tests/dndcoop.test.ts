// Co-op D&D simulation: determinism, full-dungeon completion, party balance, turn ownership.
import { describe, expect, it } from 'vitest';
import { applyIntent, botInit, createCoop, current, tick, type CoopState, type HeroInit } from '../src/sim/dndcoop';
import { buildSpec } from '../src/z/generator';

function room(seed: number, level: number, humans: HeroInit[] = []): CoopState {
  const spec = buildSpec({ seq: seed, playerSeed: 11, timeMs: 0, player: { xHat: new Array(9).fill(0.7), recent: [] }, force: { genre: 'dnd', topics: ['wizard', 'medieval'] } });
  const st = createCoop({
    seed, dungeonSeed: spec.tuning.dungeonSeed + seed, rooms: spec.cast.rooms!, bossName: spec.cast.boss!.name,
    foeNames: [spec.cast.enemies![0].name, spec.cast.enemies![1].name, spec.cast.enemies![2].name], tuning: spec.tuning, timeLimit: 600,
    heroes: humans,
  });
  // all-bot parties at the requested level
  for (const h of st.heroes) if (h.bot) Object.assign(h, { level });
  st.partyLevel = level;
  return st;
}

function run(st: CoopState, maxSeconds = 600): CoopState {
  for (let t = 0; t < maxSeconds && !st.result; t += 0.1) {
    tick(st, 0.1);
    st.events.length = 0;
  }
  return st;
}

describe('D&D co-op simulation', () => {
  it('is deterministic: same seed → same outcome and state', () => {
    const a = run(room(7, 1));
    const b = run(room(7, 1));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('a bot party always reaches an ending (no soft-locks) and usually wins at level 1', () => {
    let won = 0;
    const N = 40;
    for (let s = 1; s <= N; s++) {
      const st = run(room(s, 1));
      expect(st.result).not.toBeNull();
      if (st.result === 'won') won++;
    }
    console.log(`[coop] bot party L1 win rate ${((won / N) * 100).toFixed(0)}%`);
    expect(won / N).toBeGreaterThan(0.45);
    expect(won / N).toBeLessThan(1);
  });

  it('only the hero whose turn it is can act', () => {
    const human: HeroInit = { id: 'p1', name: 'Ana', bot: false, sc: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 }, level: 1, potions: 1, insp: 0 };
    const st = room(3, 1, [human]);
    // force a fight with the first monster group
    const m = st.monsters[0];
    const h = st.heroes.find((x) => x.id === 'p1')!;
    h.x = m.x - 1;
    h.y = m.y;
    h.dir = 1;
    applyIntent(st, 'p1', { t: 'interact' });
    expect(st.mode).toBe('combat');
    for (let i = 0; i < 300 && !(current(st)?.k === 'h' && (current(st) as { id: string }).id === 'p1' && st.wait <= 0); i++) tick(st, 0.1);
    const other = st.heroes.find((x) => x.id !== 'p1')!;
    const before = JSON.stringify(st.monsters.map((x) => x.hp));
    applyIntent(st, other.id, { t: 'act', id: 'attack' }); // not their turn → ignored
    expect(JSON.stringify(st.monsters.map((x) => x.hp))).toBe(before);
  });

  it('bots are generated for empty seats with distinct classes', () => {
    const st = room(5, 2);
    expect(st.heroes.length).toBe(4);
    expect(new Set(st.heroes.map((h) => h.cls)).size).toBe(4);
    expect(botInit(0, 'wizard', 2).sc.int).toBe(16);
  });
});

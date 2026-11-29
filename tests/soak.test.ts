// Regressions found by the browser soak test: WASM memory must not grow with swipes, and the
// feed must spread across all 13 genres instead of letting a few dominate.
import { beforeAll, describe, expect, it } from 'vitest';
import { attachGenesis } from '../src/genesis/attach';
import { loadGenesis, type Genesis } from '../src/genesis/engine';
import { genesisSimFor } from '../src/genesis/sim';
import { GENRES, type GenreId } from '../src/genres/params';
import { openLiveSession } from '../src/net/liveSession';
import { buildSpec } from '../src/z/generator';
import type { PlayerContext } from '../src/z/synergy';

let G: Genesis;
beforeAll(async () => {
  G = await loadGenesis();
});

describe('no WASM leak when games are swiped away mid-play', () => {
  it('memory stays flat over many abandoned sessions', () => {
    const spec = buildSpec({ seq: 1, playerSeed: 5, timeMs: Date.UTC(2026, 10, 30), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre: 'battlegrounds', topics: ['dog', 'bank_heist'] } });
    attachGenesis(G, spec);
    const swipe = () => {
      const s = openLiveSession(genesisSimFor(spec, G), spec, { id: 'p', name: 'p', bot: false, p: {} }, 0);
      for (let i = 0; i < 20; i++) s.update(1 / 30); // a few ticks, then swiped away
      s.close();
    };
    for (let i = 0; i < 20; i++) swipe();
    const warm = G.bytes;
    for (let i = 0; i < 200; i++) swipe();
    expect(G.bytes).toBe(warm);
  }, 60000);
});

describe('feed diversity', () => {
  it('130 consecutive games cover every genre and none dominates', () => {
    const recent: PlayerContext['recent'] = [];
    const count: Partial<Record<GenreId, number>> = {};
    let repeats = 0;
    let prev = '';
    for (let seq = 0; seq < 130; seq++) {
      const s = buildSpec({ seq, playerSeed: 777, timeMs: Date.UTC(2026, 10, 30) + seq * 60_000, player: { xHat: new Array(9).fill(2.3), recent: [...recent] } });
      count[s.genre] = (count[s.genre] ?? 0) + 1;
      if (s.genre === prev) repeats++;
      prev = s.genre;
      recent.unshift({ genre: s.genre, topics: s.topics });
      recent.length = Math.min(recent.length, 8);
    }
    const shares = GENRES.map((g) => count[g] ?? 0);
    console.log('genre counts over 130 games:', JSON.stringify(count), '· back-to-back repeats', repeats);
    expect(Math.min(...shares)).toBeGreaterThanOrEqual(4); // every genre shows up regularly
    expect(Math.max(...shares)).toBeLessThanOrEqual(20); // ≤ ~15% each (uniform = 10)
    expect(repeats).toBeLessThanOrEqual(3);
  });
});

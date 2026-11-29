// World themes: every theme's pieces exist on disk (built from the CC0 packs), topics pick
// fitting worlds, and the choice is deterministic per game.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEME_IDS, THEMES, themeFor, type ThemeId } from '../src/three/themes';
import { GENRES } from '../src/genres/params';
import { TOPICS } from '../src/z/topics';

describe('world themes', () => {
  it('every piece a theme uses was built (public/assets/themes) and baked into a sprite', () => {
    for (const id of THEME_IDS) {
      if (id === 'dungeon') continue;
      const d = THEMES[id];
      const names = new Set([...(d.floor ? [d.floor] : []), ...d.walls, ...d.decor, ...Object.values(d.looks).flat()]);
      const frames = JSON.parse(readFileSync(`public/assets/sprites/${id}.json`, 'utf8')).frames;
      for (const n of names) {
        expect(existsSync(`public/assets/themes/${id}/${n}.glb`), `${id}/${n}.glb`).toBe(true);
        expect(frames[n], `sprite ${id}/${n}`).toBeDefined();
      }
    }
  });

  it('topics pick fitting worlds most of the time', () => {
    const hits = (topics: [string, string], want: ThemeId, genre: (typeof GENRES)[number] = 'roguelike') => {
      let n = 0;
      for (let seed = 0; seed < 400; seed++) n += themeFor({ topics, genre, era: 'present', seed: seed * 7919 }) === want ? 1 : 0;
      return n / 400;
    };
    expect(hits(['cooking', 'farm'], 'kitchen')).toBeGreaterThan(0.5);
    expect(hits(['space', 'robots'], 'space')).toBeGreaterThan(0.75);
    expect(hits(['zombies', 'dog'], 'graveyard')).toBeGreaterThan(0.6);
    expect(hits(['car', 'bank_heist'], 'city')).toBeGreaterThan(0.75);
    expect(hits(['wizard', 'medieval'], 'dungeon', 'dnd')).toBeGreaterThan(0.6);
  });

  it('is deterministic per game, and the feed spans many worlds', () => {
    const spec = { topics: ['dog', 'farm'] as [string, string], genre: 'tycoon' as const, era: 'present' as const, seed: 12345 };
    expect(themeFor(spec)).toBe(themeFor(spec));
    const seen = new Set<ThemeId>();
    TOPICS.forEach((a, i) => TOPICS.forEach((b, j) => i < j && GENRES.forEach((g, k) => seen.add(themeFor({ topics: [a.id, b.id], genre: g, era: 'present', seed: i * 1000 + j * 37 + k })))));
    expect(seen.size).toBe(THEME_IDS.length);
  });
});

import { describe, expect, it } from 'vitest';
import { STATS } from '../src/core/stats';
import { GENRES, GENRE_CAST, paramsFor } from '../src/genres/params';
import { compileParam } from '../src/z/compiler';
import { buildSpec } from '../src/z/generator';
import { buildPrompt } from '../src/z/llm';
import { MOD_LIMIT, applyEnrichment, enrichmentSchema, validateSpec } from '../src/z/schema';
import { synergy } from '../src/z/synergy';
import { TOPICS, TOPIC_BY_ID, topicCompat } from '../src/z/topics';

const player = { xHat: new Array(9).fill(Math.log1p(1)), recent: [] };

describe('Z axis — deterministic compiler', () => {
  it('same inputs → byte-identical spec', () => {
    const a = buildSpec({ seq: 3, playerSeed: 123, timeMs: 1.75e12, player });
    const b = buildSpec({ seq: 3, playerSeed: 123, timeMs: 1.75e12, player });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('produces valid specs across many seeds, and the feed reaches all 13 genres', () => {
    const genres = new Set<string>();
    const topics = new Set<string>();
    for (let seq = 0; seq < 800; seq++) {
      const s = buildSpec({ seq, playerSeed: 77, timeMs: 1.75e12 + seq * 3.6e6, player });
      expect(validateSpec(s)).toEqual([]);
      expect(s.synergy.score).toBeGreaterThanOrEqual(0);
      expect(s.synergy.score).toBeLessThanOrEqual(100);
      genres.add(s.genre);
      s.topics.forEach((t) => topics.add(t));
    }
    expect([...genres].sort()).toEqual([...GENRES].sort());
    expect(topics.size).toBeGreaterThan(10);
  });

  it('dog + bank heist → a roguelike where the dog grabs money bags', () => {
    const s = buildSpec({ seq: 0, playerSeed: 1, timeMs: 0, player, force: { genre: 'roguelike', topics: ['bank_heist', 'dog'] } });
    expect(s.topics).toEqual(['dog', 'bank_heist']); // subject first
    expect(s.hero.glyph).toBe('🐕');
    expect(s.objective.type).toBe('collect');
    expect(s.cast.loot![0].name).toBe('Money Bag');
    expect(s.cast.enemies!.map((e) => e.name)).toContain('Security Guard');
  });

  it('MGT-style penalty: terrible genre/topic pairs score lower', () => {
    const good = synergy('roguelike', TOPIC_BY_ID.ninja, TOPIC_BY_ID.medieval, 'past', 0, player);
    const bad = synergy('roguelike', TOPIC_BY_ID.soccer, TOPIC_BY_ID.cooking, 'future', 0, player);
    expect(good.score).toBeGreaterThan(bad.score + 15);
  });

  it('topic compatibility is symmetric and bounded', () => {
    for (const a of TOPICS)
      for (const b of TOPICS) {
        const c = topicCompat(a, b);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
        expect(c).toBeCloseTo(topicCompat(b, a), 9);
      }
  });

  it('player fit steers the feed toward the player\'s build', () => {
    const fighter = { xHat: [2, 4, 1, 1.5, 1, 3, 2, 0.7, 0.7], recent: [] };
    const builder = { xHat: [0.7, 0.7, 1, 1, 1.5, 0.7, 2, 4, 4], recent: [] };
    const fr = synergy('roguelike', TOPIC_BY_ID.dog, TOPIC_BY_ID.space, 'present', 0, fighter).playerFit;
    const ft = synergy('tycoon', TOPIC_BY_ID.dog, TOPIC_BY_ID.space, 'present', 0, fighter).playerFit;
    const br = synergy('roguelike', TOPIC_BY_ID.dog, TOPIC_BY_ID.space, 'present', 0, builder).playerFit;
    const bt = synergy('tycoon', TOPIC_BY_ID.dog, TOPIC_BY_ID.space, 'present', 0, builder).playerFit;
    expect(fr).toBeGreaterThan(ft);
    expect(bt).toBeGreaterThan(br);
  });

  it('topic mods reshape weights but total sensitivity (gain) and baseline are preserved', () => {
    const s = buildSpec({ seq: 0, playerSeed: 1, timeMs: 0, player, force: { genre: 'roguelike', topics: ['dog', 'bank_heist'] } });
    expect(s.mods.base.length).toBeGreaterThan(0);
    for (const def of paramsFor('roguelike')) {
      const c = compileParam(def, s);
      const sum = c.base.reduce((a, b) => a + Math.abs(b), 0);
      expect(sum).toBeCloseTo(def.gain, 5);
      expect(c.diff.reduce((a, d) => a + Math.abs(d[2]), 0)).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
});

describe('Z axis — LLM contract', () => {
  const base = buildSpec({ seq: 0, playerSeed: 1, timeMs: 0, player, force: { genre: 'tycoon', topics: ['dog', 'bank_heist'] } });

  it('schema constrains param keys and stats to enums', () => {
    const sch = enrichmentSchema('tycoon') as { properties: Record<string, { items: { properties: Record<string, { enum?: string[] }> } }> };
    expect(sch.properties.baseMods.items.properties.param.enum).toEqual(paramsFor('tycoon').map((p) => p.key));
    expect(sch.properties.baseMods.items.properties.stat.enum).toEqual([...STATS]);
  });

  it('applyEnrichment accepts good output and rejects/clamps everything else', () => {
    const out = applyEnrichment(
      base,
      {
        title: 'Paws & Vaults Inc.',
        pitch: 'Run a criminal empire of very good boys.',
        intro: 'The vault never saw it coming.',
        win: 'Who is a rich boy?',
        lose: 'Busted by the dog catcher.',
        hero: { name: 'Don Barkleone', glyph: '🐶' },
        stations: [{ name: 'Sniff Lab', glyph: '👃' }, { name: 'x', glyph: 'NOT_EMOJI' }],
        resource: { name: 'Kibble Cash', glyph: '💵' },
        events: [{ text: 'A cat leaves loot behind!', kind: 'penalty' }],
        baseMods: [
          { param: 'salePrice', stat: 'luck', delta: 0.3 },
          { param: 'nonexistent', stat: 'luck', delta: 0.3 },
          { param: 'eventLuck', stat: 'charisma', delta: 0.3 },
          { param: 'workerSpeed', stat: 'speed', delta: 99 },
        ],
        diffMods: [{ param: 'salePrice', a: 'luck', b: 'luck', delta: 0.2 }],
        evil: '<script>',
      },
      'gemma4:e4b',
    );
    expect(out.source).toBe('llm');
    expect(out.title).toBe('Paws & Vaults Inc.');
    expect(out.hero.glyph).toBe('🐶');
    expect(out.cast.stations![0].name).toBe('Sniff Lab');
    expect(out.cast.stations![1].glyph).toBe(base.cast.stations![1].glyph); // non-emoji rejected
    expect(out.cast.stations![2]).toEqual(base.cast.stations![2]); // missing → kept
    expect(out.cast.events![0].kind).toBe('bonus'); // the model cannot flip balance semantics
    // balance numbers untouched
    expect(out.cast.stations!.map((s) => s.rate)).toEqual(base.cast.stations!.map((s) => s.rate));
    expect(out.tuning).toEqual(base.tuning);
    expect(out.objective).toEqual(base.objective);
    const added = out.mods.base.slice(base.mods.base.length);
    expect(added).toEqual([
      { param: 'salePrice', stat: 'luck', delta: 0.3 },
      { param: 'workerSpeed', stat: 'speed', delta: MOD_LIMIT },
    ]);
    expect(out.mods.diff.length).toBe(base.mods.diff.length); // a == b rejected
    expect(validateSpec(out)).toEqual([]);
  });

  it('every genre: schema demands exactly the cast the genre needs, and forced specs validate', () => {
    for (const g of GENRES) {
      const sch = enrichmentSchema(g) as { properties: Record<string, { minItems?: number }>; required: string[] };
      for (const [k, n] of Object.entries(GENRE_CAST[g])) {
        expect(sch.required).toContain(k);
        if (n > 1 || ['enemies', 'loot', 'stations', 'allies', 'events', 'rooms'].includes(k)) expect(sch.properties[k].minItems).toBe(n);
      }
      const s = buildSpec({ seq: 1, playerSeed: 5, timeMs: 0, player, force: { genre: g, topics: ['dog', 'bank_heist'] } });
      expect(validateSpec(s)).toEqual([]);
    }
  });

  it('throws on non-object output (worker keeps the deterministic slot)', () => {
    expect(() => applyEnrichment(base, 'oops', 'm')).toThrow();
  });

  it('prompt mentions both topics and the genre params', () => {
    const { user } = buildPrompt(base);
    expect(user).toContain('Dogs');
    expect(user).toContain('Bank Heist');
    expect(user).toContain('productionRate');
  });
});

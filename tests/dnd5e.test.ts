// D&D 5e rules (SRD 5.1) + dungeon generator checks.
import { describe, expect, it } from 'vitest';
import {
  CLASSES, MONSTERS, attackRoll, avg, cantripDice, classFor, d20, deathSave, maxHp, mod, parseDice, profBonus,
  roll, sneakDice, spellSlots, type Scores,
} from '../src/genres/dnd5e';
import { distances, generateDungeon, isWall } from '../src/genres/dungeon';
import { DND_PARAMS } from '../src/genres/params';
import { rng } from '../src/z/rng';

const S = (o: Partial<Scores> = {}): Scores => ({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...o });

describe('SRD 5.1 core rules', () => {
  it('ability modifiers and proficiency bonus', () => {
    expect([1, 8, 9, 10, 11, 12, 15, 18, 20].map(mod)).toEqual([-5, -1, -1, 0, 0, 1, 2, 4, 5]);
    expect([1, 2, 3, 4, 5].map(profBonus)).toEqual([2, 2, 2, 2, 3]);
  });

  it('dice parse, range and average', () => {
    expect(parseDice('2d8+4')).toEqual({ n: 2, d: 8, plus: 4 });
    expect(avg('7d10+21')).toBe(59.5);
    const r = rng(1);
    for (let i = 0; i < 2000; i++) {
      const v = roll('2d6+3', r);
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThanOrEqual(15);
    }
  });

  it('a critical hit doubles the dice, not the modifier', () => {
    const r = rng(2);
    let max = 0;
    for (let i = 0; i < 5000; i++) max = Math.max(max, roll('1d6+2', r, true));
    expect(max).toBe(14); // 2d6 + 2
  });

  it('nat 20 always hits, nat 1 always misses', () => {
    const r = rng(3);
    for (let i = 0; i < 5000; i++) {
      const a = attackRoll(0, 99, r);
      if (a.nat === 20) expect(a.hit && a.crit).toBe(true);
      else expect(a.hit).toBe(false);
      const b = attackRoll(99, 1, r);
      if (b.nat === 1) expect(b.hit).toBe(false);
    }
  });

  it('advantage ≈ 75 % and disadvantage ≈ 25 % to roll 11+', () => {
    const r = rng(4);
    let adv = 0;
    let dis = 0;
    const n = 40000;
    for (let i = 0; i < n; i++) {
      if (d20(r, 'adv').nat >= 11) adv++;
      if (d20(r, 'dis').nat >= 11) dis++;
    }
    expect(adv / n).toBeCloseTo(0.75, 1);
    expect(dis / n).toBeCloseTo(0.25, 1);
  });

  it('death saves: 3 successes stabilise, 3 failures kill, nat 1 counts double, nat 20 revives', () => {
    const fixed = (v: number) => () => (v - 1) / 20 + 0.001;
    let st = { successes: 0, failures: 0 };
    for (let i = 0; i < 2; i++) expect(deathSave(st, fixed(12)).outcome).toBe('none'), (st = deathSave(st, fixed(12)).s);
    expect(deathSave(st, fixed(12)).outcome).toBe('stable');
    const nat1 = deathSave({ successes: 0, failures: 1 }, fixed(1));
    expect(nat1.s.failures).toBe(3);
    expect(nat1.outcome).toBe('dead');
    expect(deathSave({ successes: 0, failures: 2 }, fixed(20)).outcome).toBe('revive');
  });

  it('full-caster spell slots by level, cantrip and sneak attack scaling', () => {
    expect([1, 2, 3, 4, 5].map(spellSlots)).toEqual([[2], [3], [4, 2], [4, 3], [4, 3, 2]]);
    expect(cantripDice('1d10', 4)).toBe('1d10');
    expect(cantripDice('1d10', 5)).toBe('2d10');
    expect([1, 2, 3, 4, 5].map(sneakDice)).toEqual(['1d6', '1d6', '2d6', '2d6', '3d6']);
  });

  it('class HP, AC and class choice follow the scores', () => {
    expect(maxHp(CLASSES.fighter, 1, S({ con: 14 }))).toBe(12); // 10 + 2
    expect(maxHp(CLASSES.fighter, 3, S({ con: 14 }))).toBe(12 + 2 * (6 + 2));
    expect(maxHp(CLASSES.wizard, 1, S({ con: 8 }))).toBe(5);
    expect(CLASSES.rogue.ac(S({ dex: 16 }))).toBe(14); // leather 11 + 3
    expect(CLASSES.cleric.ac(S({ dex: 18 }))).toBe(18); // scale 14 + max 2 + shield 2
    expect(classFor(S({ dex: 15 }))).toBe('rogue');
    expect(classFor(S({ int: 16, wis: 14 }))).toBe('wizard');
    expect(classFor(S())).toBe('fighter');
  });
});

describe('SRD monster templates (values as published)', () => {
  it.each([
    ['goblin', 15, '2d6', 4, '1d6+2'],
    ['orc', 13, '2d8+6', 5, '1d12+3'],
    ['bugbear', 16, '5d8+5', 4, '2d8+2'],
    ['ogre', 11, '7d10+21', 6, '2d8+4'],
    ['minotaur', 14, '9d10+27', 6, '2d12+4'],
  ])('%s: AC %i, HP %s, +%i %s', (key, ac, hp, bonus, dmg) => {
    const m = MONSTERS[key];
    expect(m.ac).toBe(ac);
    expect(m.hp).toBe(hp);
    expect(m.attack.bonus).toBe(bonus);
    expect(m.attack.dice).toBe(dmg);
  });
});

describe('D&D matrix (X → ability scores)', () => {
  it('projects the six ability scores into the legal 8..20 range plus level 1..5', () => {
    const keys = DND_PARAMS.map((p) => p.key);
    expect(keys.slice(0, 6)).toEqual(['str', 'dex', 'con', 'int', 'wis', 'cha']);
    for (const p of DND_PARAMS.slice(0, 6)) expect([p.lo, p.hi]).toEqual([8, 20]);
    const lvl = DND_PARAMS.find((p) => p.key === 'level')!;
    expect([lvl.lo, lvl.hi]).toEqual([1, 5]);
  });
});

describe('dungeon generator (procedural-gen acceptance checks)', () => {
  it('300 seeds: every room reachable from the start, 5 rooms, start is floor', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const d = generateDungeon(seed * 7919);
      expect(d.rooms.length).toBe(5);
      expect(isWall(d, d.start.x, d.start.y)).toBe(false);
      const dist = distances(d, d.start.x, d.start.y);
      for (const r of d.rooms) expect(dist[r.cy * d.w + r.cx]).toBeGreaterThanOrEqual(0);
    }
  });

  it('same seed → identical layout', () => {
    expect(Array.from(generateDungeon(42).cells)).toEqual(Array.from(generateDungeon(42).cells));
  });
});

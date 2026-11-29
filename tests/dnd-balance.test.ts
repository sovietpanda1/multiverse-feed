// Monte-Carlo balance gate for the D&D micro-game (rpg skill: "write a balance script that
// fails when a row leaves the targets"). A plain-attacking Fighter (no Dodge / stealth /
// surprise — real players do better) plays the actual ENCOUNTER_PLANS with the solo adaptation.
import { describe, expect, it } from 'vitest';
import {
  CLASSES, ENCOUNTER_PLANS, MONSTERS, SOLO_HP_MULT, attackRoll, attacksPerAction, maxHp, roll, shortRestHeal, weaponMod,
  type Scores,
} from '../src/genres/dnd5e';
import { rng } from '../src/z/rng';

const RESOLVE: Record<string, string> = { minion: 'goblin', soldier: 'orc', $boss: 'minotaur' };

function winRate(level: number, sc: Scores, runs = 3000): number {
  const r = rng(level * 7919);
  const c = CLASSES.fighter;
  const plan = ENCOUNTER_PLANS[level].map((g) => g.map((k) => RESOLVE[k] ?? k));
  let wins = 0;
  for (let k = 0; k < runs; k++) {
    const max = maxHp(c, level, sc) * SOLO_HP_MULT;
    let hp = max;
    let potions = 1;
    let secondWind = 1;
    let alive = true;
    for (const room of plan) {
      const foes = room.map((key) => ({ t: MONSTERS[key], hp: roll(MONSTERS[key].hp, r) }));
      while (alive && foes.some((f) => f.hp > 0)) {
        if (hp < max * 0.4 && potions) {
          potions--;
          hp += roll('2d4+2', r);
        } else {
          if (hp < max * 0.5 && secondWind) {
            secondWind--;
            hp += roll('1d10', r) + level; // bonus action
          }
          for (let n = 0; n < attacksPerAction(c, level); n++) {
            const t = foes.find((x) => x.hp > 0);
            if (!t) break;
            const a = attackRoll(weaponMod(c, sc) + 2 + (level >= 5 ? 1 : 0), t.t.ac, r);
            if (a.hit) t.hp -= roll('1d8', r, a.crit) + weaponMod(c, sc) + 2;
          }
        }
        for (const m of foes)
          if (m.hp > 0)
            for (const atk of [m.t.attack, ...(m.t.multi ? [m.t.multi] : [])]) {
              const b = attackRoll(atk.bonus, c.ac(sc), r);
              if (b.hit) hp -= roll(atk.dice, r, b.crit);
            }
        if (hp <= 0) alive = false;
      }
      if (!alive) break;
      hp = Math.min(max, hp + shortRestHeal(c, level, sc));
      secondWind = 1;
    }
    if (alive) wins++;
  }
  return wins / runs;
}

const baseline: Scores = { str: 12, dex: 12, con: 12, int: 12, wis: 12, cha: 12 };
const developed: Scores = { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 };

describe('D&D encounter balance (solo micro-game)', () => {
  it('a fresh level-1 hero wins most runs, but not all', () => {
    const w = winRate(1, baseline);
    expect(w).toBeGreaterThan(0.55);
    expect(w).toBeLessThan(0.95);
  });
  for (const level of [2, 3, 4, 5])
    it(`level ${level}: a developed build wins 65–98 % (the dungeon stays a threat)`, () => {
      const w = winRate(level, developed);
      expect(w).toBeGreaterThan(0.65);
      expect(w).toBeLessThan(0.98);
    });
});

// ============================================================================
// D&D 5e rules engine — pure functions over plain data (tested in tests/dnd5e.test.ts).
//
// This work includes material taken from the System Reference Document 5.1 ("SRD 5.1")
// by Wizards of the Coast LLC, available at https://dnd.wizards.com/resources/systems-reference-document.
// The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License
// (https://creativecommons.org/licenses/by/4.0/legalcode).
//
// Game adaptations (micro-game pacing) are marked "ADAPTATION".
// ============================================================================

export type Ability = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export const ABILITIES: Ability[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
export type Scores = Record<Ability, number>;

export const mod = (score: number) => Math.floor((score - 10) / 2);
export const profBonus = (level: number) => 2 + Math.floor((Math.max(1, level) - 1) / 4);

// ------------------------------------------------------------------ dice
export interface Dice {
  n: number;
  d: number;
  plus: number;
}

/** "2d8+4" | "1d6" | "3d4+3" | "5" */
export function parseDice(expr: string): Dice {
  const m = /^\s*(\d+)d(\d+)\s*([+-]\s*\d+)?\s*$/.exec(expr);
  if (m) return { n: +m[1], d: +m[2], plus: m[3] ? +m[3].replace(/\s/g, '') : 0 };
  const c = /^\s*(-?\d+)\s*$/.exec(expr);
  if (c) return { n: 0, d: 0, plus: +c[1] };
  throw new Error(`bad dice expression: ${expr}`);
}

export const d = (sides: number, rand: () => number) => 1 + Math.floor(rand() * sides);

/** Roll dice; a critical hit doubles the NUMBER of dice, not the modifier (SRD). */
export function roll(dice: Dice | string, rand: () => number, crit = false): number {
  const x = typeof dice === 'string' ? parseDice(dice) : dice;
  let t = x.plus;
  for (let i = 0; i < x.n * (crit ? 2 : 1); i++) t += d(x.d, rand);
  return Math.max(0, t);
}

export const avg = (dice: Dice | string) => {
  const x = typeof dice === 'string' ? parseDice(dice) : dice;
  return x.n * (x.d + 1) / 2 + x.plus;
};

export type Adv = 'adv' | 'dis' | 'none';

/** d20 with advantage/disadvantage (2d20 keep high/low). */
export function d20(rand: () => number, adv: Adv = 'none'): { nat: number; other?: number } {
  const a = d(20, rand);
  if (adv === 'none') return { nat: a };
  const b = d(20, rand);
  return { nat: adv === 'adv' ? Math.max(a, b) : Math.min(a, b), other: adv === 'adv' ? Math.min(a, b) : Math.max(a, b) };
}

export interface AttackResult {
  nat: number;
  total: number;
  hit: boolean;
  crit: boolean;
}

/** Attack roll: nat 20 always hits (crit), nat 1 always misses. `critOn` = 20 normally. */
export function attackRoll(bonus: number, ac: number, rand: () => number, adv: Adv = 'none', critOn = 20): AttackResult {
  const { nat } = d20(rand, adv);
  const total = nat + bonus;
  const crit = nat >= critOn;
  return { nat, total, crit, hit: crit || (nat !== 1 && total >= ac) };
}

export function check(modifier: number, dc: number, rand: () => number, adv: Adv = 'none'): { nat: number; total: number; ok: boolean } {
  const { nat } = d20(rand, adv);
  return { nat, total: nat + modifier, ok: nat + modifier >= dc };
}

// ------------------------------------------------------------------ death saves
export interface DeathState {
  successes: number;
  failures: number;
}

/** One death saving throw. Returns the new state and an outcome. */
export function deathSave(s: DeathState, rand: () => number): { s: DeathState; nat: number; outcome: 'none' | 'stable' | 'dead' | 'revive' } {
  const nat = d(20, rand);
  if (nat === 20) return { s: { successes: 0, failures: 0 }, nat, outcome: 'revive' }; // regain 1 HP
  const n = { ...s };
  if (nat === 1) n.failures += 2;
  else if (nat >= 10) n.successes++;
  else n.failures++;
  if (n.failures >= 3) return { s: n, nat, outcome: 'dead' };
  if (n.successes >= 3) return { s: n, nat, outcome: 'stable' };
  return { s: n, nat, outcome: 'none' };
}

// ------------------------------------------------------------------ spell slots (full caster)
const SLOTS: number[][] = [[2], [3], [4, 2], [4, 3], [4, 3, 2]];
export const spellSlots = (level: number): number[] => [...SLOTS[Math.min(5, Math.max(1, level)) - 1]];

// ------------------------------------------------------------------ classes
export type ClassId = 'fighter' | 'rogue' | 'wizard' | 'cleric';

export interface ActionDef {
  id: string;
  label: string;
  /** what kind of resolution */
  kind: 'weapon' | 'spell-attack' | 'save-spell' | 'auto' | 'heal' | 'buff';
  /** damage / heal dice; "$mod" placeholder handled by the runtime */
  dice?: string;
  /** spell slot level consumed (0 = cantrip / free) */
  slot?: number;
  /** uses per encounter (ADAPTATION: "per rest" → per micro-game) */
  uses?: number;
  /** minimum character level */
  minLevel?: number;
  /** targets every monster in the encounter */
  area?: boolean;
  save?: Ability;
}

export interface ClassDef {
  id: ClassId;
  name: string;
  glyph: string;
  primary: Ability;
  hitDie: number;
  saves: Ability[];
  /** armour class from scores (SRD armour: chain mail 16, leather 11+DEX, scale 14+DEX≤2, shield +2) */
  ac: (s: Scores) => number;
  weapon: { name: string; dice: string; ability: Ability | 'finesse' };
  /** proficiency in Stealth (for surprise) and thieves' tools / skills */
  stealthProf: boolean;
  actions: ActionDef[];
}

export const CLASSES: Record<ClassId, ClassDef> = {
  fighter: {
    id: 'fighter', name: 'Fighter', glyph: '🛡️', primary: 'str', hitDie: 10, saves: ['str', 'con'],
    ac: () => 16 + 2, // chain mail + shield
    weapon: { name: 'Longsword', dice: '1d8', ability: 'str' },
    stealthProf: false,
    actions: [
      { id: 'attack', label: '⚔ Longsword', kind: 'weapon' },
      { id: 'surge', label: '⚡ Action Surge', kind: 'weapon', uses: 1, minLevel: 2 },
      { id: 'second-wind', label: '💨 Second Wind', kind: 'heal', dice: '1d10', uses: 1 },
      { id: 'dodge', label: '🛡 Dodge', kind: 'buff' },
    ],
  },
  rogue: {
    id: 'rogue', name: 'Rogue', glyph: '🗡️', primary: 'dex', hitDie: 8, saves: ['dex', 'int'],
    ac: (s) => 11 + mod(s.dex), // leather
    weapon: { name: 'Rapier', dice: '1d8', ability: 'finesse' },
    stealthProf: true,
    actions: [
      { id: 'attack', label: '🗡 Rapier', kind: 'weapon' },
      { id: 'hide', label: '🌑 Hide', kind: 'buff' },
      { id: 'dagger', label: '🔪 Throw Dagger', kind: 'weapon', dice: '1d4' },
      { id: 'dodge', label: '🛡 Dodge', kind: 'buff' },
    ],
  },
  wizard: {
    id: 'wizard', name: 'Wizard', glyph: '🧙', primary: 'int', hitDie: 6, saves: ['int', 'wis'],
    ac: (s) => 13 + mod(s.dex), // Mage Armor cast before the delve
    weapon: { name: 'Quarterstaff', dice: '1d6', ability: 'str' },
    stealthProf: false,
    actions: [
      { id: 'fire-bolt', label: '🔥 Fire Bolt', kind: 'spell-attack', dice: '1d10' },
      { id: 'magic-missile', label: '✨ Magic Missile', kind: 'auto', dice: '3d4+3', slot: 1 },
      { id: 'burning-hands', label: '🌋 Burning Hands', kind: 'save-spell', dice: '3d6', slot: 1, area: true, save: 'dex' },
      { id: 'fireball', label: '☄️ Fireball', kind: 'save-spell', dice: '8d6', slot: 3, area: true, save: 'dex', minLevel: 5 },
    ],
  },
  cleric: {
    id: 'cleric', name: 'Cleric', glyph: '⛪', primary: 'wis', hitDie: 8, saves: ['wis', 'cha'],
    ac: (s) => 14 + Math.min(2, mod(s.dex)) + 2, // scale mail + shield
    weapon: { name: 'Mace', dice: '1d6', ability: 'str' },
    stealthProf: false,
    actions: [
      { id: 'sacred-flame', label: '☀ Sacred Flame', kind: 'save-spell', dice: '1d8', save: 'dex' },
      { id: 'guiding-bolt', label: '💫 Guiding Bolt', kind: 'spell-attack', dice: '4d6', slot: 1 },
      { id: 'cure', label: '💚 Cure Wounds', kind: 'heal', dice: '1d8', slot: 1 },
      { id: 'turn-undead', label: '✝ Turn Undead', kind: 'save-spell', save: 'wis', uses: 1, minLevel: 2, area: true },
    ],
  },
};

/** The hero's class follows their strongest stat (the player's build, through the X→Y projection). */
export function classFor(s: Scores): ClassId {
  const best: [ClassId, number][] = [
    ['fighter', s.str],
    ['rogue', s.dex],
    ['wizard', s.int],
    ['cleric', s.wis],
  ];
  return best.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** HP: max hit die at level 1, then the fixed average per level (SRD), + CON mod per level. */
export function maxHp(c: ClassDef, level: number, s: Scores): number {
  const per = c.hitDie / 2 + 1;
  return Math.max(1, c.hitDie + mod(s.con) + (level - 1) * (per + mod(s.con)));
}

export function weaponMod(c: ClassDef, s: Scores): number {
  return c.weapon.ability === 'finesse' ? Math.max(mod(s.str), mod(s.dex)) : mod(s[c.weapon.ability]);
}

export const sneakDice = (level: number) => `${Math.ceil(level / 2)}d6`;
export const cantripDice = (base: string, level: number) => {
  const x = parseDice(base);
  return `${x.n * (level >= 5 ? 2 : 1)}d${x.d}`;
};

// ------------------------------------------------------------------ SRD monster templates
export interface MonsterTemplate {
  srd: string;
  cr: number;
  ac: number;
  hp: string;
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
  attack: { bonus: number; dice: string; name: string };
  /** a second attack each turn (Multiattack) */
  multi?: { bonus: number; dice: string; name: string };
  undead?: boolean;
  /** BrowserQuest-style aggro radius in cells */
  aggro: number;
}

/** Values from SRD 5.1 stat blocks (open5e `wotc-srd`, fetched 2026-11-25). */
export const MONSTERS: Record<string, MonsterTemplate> = {
  goblin: { srd: 'Goblin', cr: 0.25, ac: 15, hp: '2d6', str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8, attack: { bonus: 4, dice: '1d6+2', name: 'Scimitar' }, aggro: 3 },
  skeleton: { srd: 'Skeleton', cr: 0.25, ac: 13, hp: '2d8+4', str: 10, dex: 14, con: 15, int: 6, wis: 8, cha: 5, attack: { bonus: 4, dice: '1d6+2', name: 'Shortsword' }, undead: true, aggro: 2 },
  zombie: { srd: 'Zombie', cr: 0.25, ac: 8, hp: '3d8+9', str: 13, dex: 6, con: 16, int: 3, wis: 6, cha: 5, attack: { bonus: 3, dice: '1d6+1', name: 'Slam' }, undead: true, aggro: 2 },
  orc: { srd: 'Orc', cr: 0.5, ac: 13, hp: '2d8+6', str: 16, dex: 12, con: 16, int: 7, wis: 11, cha: 10, attack: { bonus: 5, dice: '1d12+3', name: 'Greataxe' }, aggro: 3 },
  gnoll: { srd: 'Gnoll', cr: 0.5, ac: 15, hp: '5d8', str: 14, dex: 12, con: 11, int: 6, wis: 10, cha: 7, attack: { bonus: 4, dice: '1d6+2', name: 'Spear' }, aggro: 3 },
  bugbear: { srd: 'Bugbear', cr: 1, ac: 16, hp: '5d8+5', str: 15, dex: 14, con: 13, int: 8, wis: 11, cha: 9, attack: { bonus: 4, dice: '2d8+2', name: 'Morningstar' }, aggro: 3 },
  ogre: { srd: 'Ogre', cr: 2, ac: 11, hp: '7d10+21', str: 19, dex: 8, con: 16, int: 5, wis: 7, cha: 7, attack: { bonus: 6, dice: '2d8+4', name: 'Greatclub' }, aggro: 4 },
  owlbear: { srd: 'Owlbear', cr: 3, ac: 13, hp: '7d10+21', str: 20, dex: 12, con: 17, int: 3, wis: 12, cha: 7, attack: { bonus: 7, dice: '1d10+5', name: 'Beak' }, multi: { bonus: 7, dice: '2d8+5', name: 'Claws' }, aggro: 4 },
  minotaur: { srd: 'Minotaur', cr: 3, ac: 14, hp: '9d10+27', str: 18, dex: 11, con: 16, int: 6, wis: 16, cha: 9, attack: { bonus: 6, dice: '2d12+4', name: 'Greataxe' }, aggro: 4 },
  wight: { srd: 'Wight', cr: 3, ac: 14, hp: '6d8+18', str: 15, dex: 14, con: 16, int: 10, wis: 13, cha: 15, attack: { bonus: 4, dice: '1d8+2', name: 'Longsword' }, multi: { bonus: 4, dice: '1d6+2', name: 'Life Drain' }, undead: true, aggro: 4 },
};

export const MINIONS = ['goblin', 'skeleton', 'zombie'];
export const SOLDIERS = ['orc', 'gnoll'];
export const ELITES = ['bugbear'];
export const BOSSES = ['ogre', 'owlbear', 'minotaur', 'wight'];

export const passivePerception = (m: MonsterTemplate) => 10 + mod(m.wis);
export const monsterInit = (m: MonsterTemplate) => mod(m.dex);

// ------------------------------------------------------------------ solo micro-game encounter design
/**
 * ADAPTATION (solo play): 5e encounters assume a party of ~4. A lone hero gets double max HP
 * and a short rest between rooms (spend half their hit dice, recharge short-rest features).
 * Encounter plans per character level are calibrated by tests/dnd-balance.test.ts
 * (baseline build L1 ≈ 70 % win, developed builds L2–L5 ≈ 75–90 %).
 * Keys: room 1..3 groups, then the boss room ([boss, ...escort]).
 * 'minion' / 'soldier' are replaced by the spec's chosen SRD variant (goblin/skeleton/zombie, orc/gnoll).
 */
export const SOLO_HP_MULT = 2;
export const ENCOUNTER_PLANS: Record<number, string[][]> = {
  1: [['minion'], ['minion', 'minion'], ['minion'], ['gnoll']],
  2: [['minion'], ['minion', 'minion'], ['soldier'], ['bugbear']],
  3: [['minion', 'minion'], ['soldier'], ['gnoll'], ['bugbear', 'minion']],
  4: [['soldier', 'minion'], ['gnoll'], ['bugbear'], ['ogre']],
  5: [['soldier', 'soldier'], ['bugbear', 'minion'], ['bugbear'], ['$boss']],
};
/** Extra Attack (Fighter 5) */
export const attacksPerAction = (c: ClassDef, level: number) => (c.id === 'fighter' && level >= 5 ? 2 : 1);
/** short rest heal: half the hit dice (rounded up), each = average + CON mod */
export const shortRestHeal = (c: ClassDef, level: number, s: Scores) => Math.ceil(level / 2) * Math.max(1, c.hitDie / 2 + 1 + mod(s.con));

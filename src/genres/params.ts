// ============================================================================
// Axis Y — genre catalogue + the Attribute-Mapping definitions (X → local params).
// Pure data: shared by the main thread (runtime) and the Z-worker (compiler).
// ============================================================================
import type { StatName, StatVector } from '../core/stats';

export const GENRES = [
  'fps',
  'tps',
  'arpg',
  'rpg',
  'rts',
  'roguelike',
  'tycoon',
  'simulation',
  'puzzle',
  'sandbox',
  'battlegrounds',
  'sport',
  'dnd',
] as const;
export type GenreId = (typeof GENRES)[number];
export const GENRE_INDEX = Object.fromEntries(GENRES.map((g, i) => [g, i])) as Record<GenreId, number>;

/** Every genre of the Y axis has a runtime; the Z engine schedules all of them. */
export const RUNTIME_GENRES: readonly GenreId[] = GENRES;

export interface GenreMeta {
  id: GenreId;
  name: string;
  /** Which persistent stats a session of this genre trains (sums to 1). Feeds the Ledger + player-fit. */
  trains: Partial<StatVector>;
}

export const GENRE_META: Record<GenreId, GenreMeta> = {
  fps: { id: 'fps', name: 'FPS', trains: { damage: 0.35, agility: 0.3, speed: 0.2, luck: 0.15 } },
  tps: { id: 'tps', name: 'TPS', trains: { damage: 0.3, armor: 0.2, agility: 0.3, hp: 0.2 } },
  arpg: { id: 'arpg', name: 'ARPG', trains: { damage: 0.3, hp: 0.25, armor: 0.2, luck: 0.25 } },
  rpg: { id: 'rpg', name: 'RPG', trains: { hp: 0.2, damage: 0.2, crafting: 0.2, luck: 0.2, stamina: 0.2 } },
  rts: { id: 'rts', name: 'RTS', trains: { crafting: 0.3, gathering: 0.4, stamina: 0.3 } },
  roguelike: {
    id: 'roguelike',
    name: 'Roguelike',
    trains: { damage: 0.3, agility: 0.25, hp: 0.2, luck: 0.15, stamina: 0.1 },
  },
  tycoon: { id: 'tycoon', name: 'Tycoon', trains: { crafting: 0.35, gathering: 0.35, luck: 0.15, speed: 0.15 } },
  simulation: { id: 'simulation', name: 'Simulation', trains: { crafting: 0.3, gathering: 0.3, stamina: 0.4 } },
  puzzle: { id: 'puzzle', name: 'Puzzle', trains: { luck: 0.3, agility: 0.3, crafting: 0.4 } },
  sandbox: { id: 'sandbox', name: 'Sandbox', trains: { crafting: 0.4, gathering: 0.4, speed: 0.2 } },
  battlegrounds: {
    id: 'battlegrounds',
    name: 'Battlegrounds',
    trains: { damage: 0.3, armor: 0.25, speed: 0.25, luck: 0.2 },
  },
  sport: { id: 'sport', name: 'Sport', trains: { speed: 0.4, stamina: 0.4, agility: 0.2 } },
  dnd: { id: 'dnd', name: 'D&D', trains: { luck: 0.4, hp: 0.2, damage: 0.2, crafting: 0.2 } },
};

// ---------------------------------------------------------------------------
// Local parameter k of genre Y.  y_k = lo + (hi - lo) * σ(z_k)
//   lo  : value at σ = 0  (lo > hi means "lower is better", e.g. cooldown)
//   start: σ for a brand-new player (bias is auto-calibrated to hit it)
//   gain : Σ|w_base| after topic modulation is re-normalized to this
//   base : relative weights on x_hat  (the "level" of the build)
//   diff : weights on D_ab = sgn(x_a-x_b)·ln(1+|x_a-x_b|)  (the "shape" of the build)
// ---------------------------------------------------------------------------
export interface LocalParamDef {
  key: string;
  label: string;
  lo: number;
  hi: number;
  start: number;
  gain: number;
  base: Partial<Record<StatName, number>>;
  diff: [StatName, StatName, number][];
  integer?: boolean;
}

type Diff = [StatName, StatName, number];
/** compact constructor: P(key, label, lo, hi, base, diff?, {start, gain, integer}) */
function P(
  key: string, label: string, lo: number, hi: number,
  base: Partial<Record<StatName, number>>, diff: Diff[] = [],
  o: { start?: number; gain?: number; integer?: boolean } = {},
): LocalParamDef {
  return { key, label, lo, hi, base, diff, start: o.start ?? 0.3, gain: o.gain ?? 1, integer: o.integer };
}
const I = { integer: true };

export const FPS_PARAMS: LocalParamDef[] = [
  P('maxHp', 'Max HP', 60, 240, { hp: 1, armor: 0.3 }, [], I),
  P('damage', 'Weapon damage', 8, 45, { damage: 1 }, [['damage', 'armor', 0.3]]),
  P('fireCooldown', 'Fire cooldown (s)', 0.45, 0.08, { agility: 0.7, stamina: 0.3, speed: 0.2 }),
  P('recoil', 'Recoil (px)', 16, 2, { agility: 0.5, stamina: 0.5 }, [['stamina', 'damage', 0.3]]),
  P('magSize', 'Magazine', 6, 30, { crafting: 0.5, stamina: 0.5 }, [], I),
  P('reloadTime', 'Reload (s)', 2.2, 0.6, { agility: 0.6, crafting: 0.4 }),
  P('critChance', 'Headshot bonus', 0.03, 0.5, { luck: 0.7, agility: 0.3 }, [['damage', 'armor', 0.4]], { start: 0.2 }),
  P('damageReduction', 'Damage reduction', 0, 0.6, { armor: 1 }, [['armor', 'speed', 0.3]], { start: 0.25 }),
  P('aimAssist', 'Aim assist (px)', 0, 40, { luck: 0.5, gathering: 0.5 }, [], { start: 0.25 }),
];

export const TPS_PARAMS: LocalParamDef[] = [
  P('maxHp', 'Max HP', 70, 260, { hp: 1, armor: 0.3 }, [], I),
  P('moveSpeed', 'Strafe speed', 160, 380, { speed: 1, agility: 0.4 }, [['speed', 'armor', 0.3]]),
  P('damage', 'Damage', 6, 36, { damage: 1 }, [['damage', 'armor', 0.3]]),
  P('fireCooldown', 'Fire cooldown (s)', 0.5, 0.1, { agility: 0.7, stamina: 0.3 }),
  P('damageReduction', 'Damage reduction', 0, 0.6, { armor: 1, hp: 0.2 }, [], { start: 0.25 }),
  P('coverRegen', 'Cover regen HP/s', 0, 14, { stamina: 0.6, hp: 0.4 }, [], { start: 0.25 }),
  P('critChance', 'Crit chance', 0.03, 0.45, { luck: 0.8, agility: 0.2 }, [['damage', 'armor', 0.3]], { start: 0.2 }),
  P('grenades', 'Grenades', 1, 5, { crafting: 0.6, stamina: 0.4 }, [], { ...I, start: 0.25 }),
];

export const ARPG_PARAMS: LocalParamDef[] = [
  P('maxHp', 'Max HP', 80, 300, { hp: 1, armor: 0.3, stamina: 0.2 }, [], I),
  P('moveSpeed', 'Move speed', 110, 260, { speed: 1, agility: 0.4 }),
  P('damage', 'Weapon damage', 8, 48, { damage: 1, crafting: 0.2 }, [['damage', 'armor', 0.35]]),
  P('attackCooldown', 'Attack cooldown (s)', 0.7, 0.2, { agility: 0.8, speed: 0.2 }),
  P('skillDamage', 'Skill damage', 20, 140, { damage: 0.5, crafting: 0.3, luck: 0.2 }),
  P('skillCooldown', 'Skill cooldown (s)', 7, 2, { stamina: 0.7, agility: 0.3 }),
  P('critChance', 'Crit chance', 0.03, 0.5, { luck: 0.8, agility: 0.2 }, [], { start: 0.2 }),
  P('lootRarity', 'Loot rarity', 0, 1, { luck: 0.6, gathering: 0.4 }, [], { start: 0.2 }),
  P('lifeSteal', 'Life steal', 0, 0.15, { hp: 0.5, damage: 0.5 }, [['hp', 'armor', 0.3]], { start: 0.2 }),
];

export const RPG_PARAMS: LocalParamDef[] = [
  P('maxHp', 'Max HP', 80, 320, { hp: 1, armor: 0.3 }, [], I),
  P('attack', 'Attack', 10, 60, { damage: 1 }, [['damage', 'armor', 0.3]], I),
  P('defense', 'Defense', 0, 0.6, { armor: 1 }, [], { start: 0.25 }),
  P('magic', 'Skill power', 15, 90, { crafting: 0.6, luck: 0.4 }, [], I),
  P('mpMax', 'Max MP', 10, 60, { stamina: 0.7, crafting: 0.3 }, [], I),
  P('initiative', 'Initiative', 0, 1, { speed: 0.7, agility: 0.3 }, [['speed', 'armor', 0.3]], { start: 0.25 }),
  P('critChance', 'Crit chance', 0.03, 0.5, { luck: 0.8, agility: 0.2 }, [], { start: 0.2 }),
  P('potions', 'Potions', 1, 6, { gathering: 0.6, luck: 0.4 }, [], { ...I, start: 0.25 }),
];

export const RTS_PARAMS: LocalParamDef[] = [
  P('gatherRate', 'Gather rate /s', 0.8, 4, { gathering: 1, stamina: 0.3 }),
  P('unitHp', 'Unit HP', 40, 200, { hp: 1, armor: 0.4 }, [], I),
  P('unitDamage', 'Unit damage', 6, 35, { damage: 1 }, [['damage', 'armor', 0.3]]),
  P('unitSpeed', 'Unit speed', 30, 90, { speed: 1, agility: 0.3 }),
  P('unitCost', 'Unit cost ×', 1.0, 0.5, { crafting: 1 }, [], { start: 0.25 }),
  P('baseHp', 'Base HP', 300, 1200, { armor: 0.6, hp: 0.4 }, [], I),
  P('startResources', 'Start resources', 30, 150, { luck: 0.5, gathering: 0.5 }, [], I),
  P('unitCap', 'Unit cap', 6, 24, { stamina: 0.5, crafting: 0.5 }, [], I),
];

export const SIMULATION_PARAMS: LocalParamDef[] = [
  P('workerEfficiency', 'Worker efficiency ×', 0.6, 2.6, { crafting: 0.5, stamina: 0.5 }),
  P('decayResistance', 'Decay resistance', 0, 0.7, { armor: 0.5, hp: 0.5 }, [], { start: 0.25 }),
  P('storage', 'Storage cap', 60, 300, { gathering: 0.6, armor: 0.4 }, [], I),
  P('growthRate', 'Growth rate ×', 0.5, 2.5, { gathering: 0.6, luck: 0.4 }),
  P('eventLuck', 'Lucky-event chance', 0.1, 0.75, { luck: 1 }),
  P('startPopulation', 'Start population', 4, 14, { hp: 0.5, stamina: 0.5 }, [], I),
  P('buildSpeed', 'Build speed ×', 0.6, 2.6, { crafting: 0.7, speed: 0.3 }, [['crafting', 'damage', 0.2]]),
];

export const PUZZLE_PARAMS: LocalParamDef[] = [
  P('timeBonus', 'Extra time (s)', 0, 40, { stamina: 0.6, speed: 0.4 }, [], I),
  P('scoreMult', 'Score ×', 1, 2.5, { crafting: 0.6, luck: 0.4 }),
  P('comboMult', 'Combo bonus', 0.2, 1, { agility: 0.6, crafting: 0.4 }, [['agility', 'hp', 0.2]]),
  P('specialChance', 'Bomb-tile chance', 0.02, 0.2, { luck: 1 }, [], { start: 0.2 }),
  P('hints', 'Hints', 0, 5, { gathering: 0.5, luck: 0.5 }, [], { ...I, start: 0.25 }),
  P('shuffles', 'Shuffles', 0, 4, { stamina: 0.5, luck: 0.5 }, [], { ...I, start: 0.25 }),
];

export const SANDBOX_PARAMS: LocalParamDef[] = [
  P('gatherPerTap', 'Gather per tap', 1, 6, { gathering: 1, damage: 0.3 }, [], I),
  P('startInventory', 'Start inventory', 5, 40, { luck: 0.5, gathering: 0.5 }, [], I),
  P('blockCost', 'Block cost ×', 1.0, 0.4, { crafting: 1 }, [], { start: 0.25 }),
  P('regenRate', 'Node regen /s', 0.2, 1.5, { gathering: 0.5, stamina: 0.5 }),
  P('bonusChance', 'Double-drop chance', 0.02, 0.4, { luck: 1 }, [], { start: 0.2 }),
];

export const BATTLEGROUNDS_PARAMS: LocalParamDef[] = [
  P('maxHp', 'Max HP', 70, 260, { hp: 1, armor: 0.3 }, [], I),
  P('moveSpeed', 'Move speed', 120, 270, { speed: 1, agility: 0.4 }, [['speed', 'armor', 0.3]]),
  P('damage', 'Damage', 6, 36, { damage: 1 }, [['damage', 'armor', 0.3]]),
  P('fireCooldown', 'Fire cooldown (s)', 0.6, 0.12, { agility: 0.8, stamina: 0.2 }),
  P('damageReduction', 'Damage reduction', 0, 0.55, { armor: 1 }, [], { start: 0.25 }),
  P('zoneResist', 'Zone resistance', 0, 0.8, { stamina: 0.6, hp: 0.4 }, [], { start: 0.25 }),
  P('lootChance', 'Crate luck', 0.2, 0.9, { luck: 0.6, gathering: 0.4 }),
  P('critChance', 'Crit chance', 0.03, 0.4, { luck: 0.8, agility: 0.2 }, [], { start: 0.2 }),
];

export const SPORT_PARAMS: LocalParamDef[] = [
  P('shotPower', 'Shot power', 520, 1100, { damage: 0.5, stamina: 0.5 }, [['stamina', 'armor', 0.2]]),
  P('accuracy', 'Accuracy', 0.35, 0.96, { agility: 0.7, luck: 0.3 }),
  P('curve', 'Curve', 0, 1, { crafting: 0.5, agility: 0.5 }, [], { start: 0.25 }),
  P('goalieReaction', 'Keeper reaction delay (s)', 0.12, 0.5, { speed: 0.6, luck: 0.4 }, [['speed', 'hp', 0.2]]),
  P('extraShots', 'Extra shots', 0, 4, { stamina: 1 }, [], { ...I, start: 0.25 }),
  P('perfectChance', 'Perfect-shot chance', 0.03, 0.3, { luck: 1 }, [], { start: 0.2 }),
];

/**
 * The D&D matrix: the block-matrix kernel projects our 9 persistent stats into the six SRD
 * ability scores (8..20) + level + consumables. Everything else (modifiers, AC, HP, attack
 * bonus, save DCs, spell slots, class) is DERIVED by SRD 5.1 formulas in dnd5e.ts.
 * Diff terms reward specialisation (e.g. damage ≫ agility → a STR build → Fighter).
 */
export const DND_PARAMS: LocalParamDef[] = [
  P('str', 'STR (Strength)', 8, 20, { damage: 0.7, hp: 0.2, armor: 0.1 }, [['damage', 'agility', 0.3]], I),
  P('dex', 'DEX (Dexterity)', 8, 20, { agility: 0.7, speed: 0.3 }, [['agility', 'armor', 0.3]], I),
  P('con', 'CON (Constitution)', 8, 20, { hp: 0.6, stamina: 0.4 }, [['hp', 'speed', 0.2]], I),
  P('int', 'INT (Intelligence)', 8, 20, { crafting: 0.8, luck: 0.2 }, [['crafting', 'damage', 0.3]], I),
  P('wis', 'WIS (Wisdom)', 8, 20, { gathering: 0.6, stamina: 0.2, luck: 0.2 }, [['gathering', 'speed', 0.2]], I),
  P('cha', 'CHA (Charisma)', 8, 20, { luck: 0.7, crafting: 0.3 }, [['luck', 'armor', 0.2]], I),
  P('level', 'Character level', 1, 5, { hp: 1, damage: 1, armor: 1, stamina: 1, speed: 1, agility: 1, luck: 1, crafting: 1, gathering: 1 }, [], { integer: true, start: 0.04, gain: 1.4 }),
  P('potions', 'Healing potions', 0, 3, { gathering: 0.6, luck: 0.4 }, [], { integer: true, start: 0.35 }),
  P('inspiration', 'Heroic inspiration', 0, 2, { luck: 1 }, [], { integer: true, start: 0.3 }),
];

export const ROGUELIKE_PARAMS: LocalParamDef[] = [
  { key: 'maxHp', label: 'Max HP', lo: 60, hi: 260, start: 0.3, gain: 1.1,
    base: { hp: 1, armor: 0.3, stamina: 0.2 }, diff: [['hp', 'speed', 0.25]], integer: true },
  { key: 'moveSpeed', label: 'Move speed', lo: 120, hi: 280, start: 0.35, gain: 1.0,
    base: { speed: 1, agility: 0.5 }, diff: [['speed', 'armor', 0.4], ['agility', 'hp', 0.2]] },
  { key: 'attackDamage', label: 'Attack damage', lo: 5, hi: 40, start: 0.3, gain: 1.1,
    base: { damage: 1, crafting: 0.15 }, diff: [['damage', 'armor', 0.35]] },
  { key: 'attackCooldown', label: 'Attack cooldown (s)', lo: 0.75, hi: 0.15, start: 0.3, gain: 1.0,
    base: { agility: 0.8, stamina: 0.3, speed: 0.2 }, diff: [['agility', 'damage', 0.2]] },
  { key: 'critChance', label: 'Crit chance', lo: 0.02, hi: 0.5, start: 0.2, gain: 1.0,
    base: { luck: 0.8, agility: 0.2 }, diff: [['damage', 'armor', 0.45], ['luck', 'hp', 0.2]] },
  { key: 'damageReduction', label: 'Damage reduction', lo: 0, hi: 0.65, start: 0.25, gain: 1.0,
    base: { armor: 1, hp: 0.2 }, diff: [['armor', 'speed', 0.4]] },
  { key: 'dodgeChance', label: 'Dodge chance', lo: 0, hi: 0.4, start: 0.2, gain: 1.0,
    base: { agility: 0.8, luck: 0.2 }, diff: [['agility', 'armor', 0.5]] },
  { key: 'dashCharges', label: 'Dash charges', lo: 1, hi: 6, start: 0.25, gain: 1.0,
    base: { stamina: 1, speed: 0.2 }, diff: [], integer: true },
  { key: 'lootMultiplier', label: 'Loot multiplier', lo: 0.8, hi: 3, start: 0.25, gain: 1.0,
    base: { luck: 0.5, gathering: 0.7 }, diff: [] },
  { key: 'pickupRadius', label: 'Pickup radius', lo: 24, hi: 140, start: 0.25, gain: 1.0,
    base: { gathering: 1, speed: 0.2 }, diff: [] },
];

export const TYCOON_PARAMS: LocalParamDef[] = [
  { key: 'productionRate', label: 'Production rate ×', lo: 0.6, hi: 3.2, start: 0.3, gain: 1.1,
    base: { crafting: 1, gathering: 0.4 }, diff: [['crafting', 'speed', 0.2]] },
  { key: 'workerSpeed', label: 'Worker speed ×', lo: 0.6, hi: 2.6, start: 0.3, gain: 1.0,
    base: { speed: 0.7, stamina: 0.5 }, diff: [['speed', 'armor', 0.3]] },
  { key: 'salePrice', label: 'Sale price ×', lo: 0.8, hi: 2.4, start: 0.3, gain: 1.0,
    base: { crafting: 0.6, luck: 0.4 }, diff: [['crafting', 'damage', 0.3]] },
  { key: 'upgradeCost', label: 'Upgrade cost ×', lo: 1.0, hi: 0.45, start: 0.25, gain: 1.0,
    base: { crafting: 0.6, gathering: 0.4 }, diff: [] },
  { key: 'eventLuck', label: 'Lucky-event chance', lo: 0.1, hi: 0.75, start: 0.3, gain: 1.0,
    base: { luck: 1 }, diff: [['luck', 'damage', 0.3]] },
  { key: 'clickPower', label: 'Click power', lo: 1, hi: 10, start: 0.25, gain: 1.0,
    base: { damage: 0.6, stamina: 0.3, hp: 0.2 }, diff: [], integer: true },
  { key: 'storageCap', label: 'Storage cap', lo: 40, hi: 400, start: 0.3, gain: 1.0,
    base: { armor: 0.5, hp: 0.5 }, diff: [], integer: true },
  { key: 'autoCollect', label: 'Auto-collect share', lo: 0, hi: 0.9, start: 0.2, gain: 1.0,
    base: { gathering: 1, agility: 0.3 }, diff: [['gathering', 'damage', 0.2]] },
  { key: 'startCapital', label: 'Start capital', lo: 15, hi: 160, start: 0.3, gain: 1.0,
    base: { luck: 0.5, gathering: 0.5 }, diff: [], integer: true },
];

export const PARAMS_BY_GENRE: Record<GenreId, LocalParamDef[]> = {
  fps: FPS_PARAMS,
  tps: TPS_PARAMS,
  arpg: ARPG_PARAMS,
  rpg: RPG_PARAMS,
  rts: RTS_PARAMS,
  roguelike: ROGUELIKE_PARAMS,
  tycoon: TYCOON_PARAMS,
  simulation: SIMULATION_PARAMS,
  puzzle: PUZZLE_PARAMS,
  sandbox: SANDBOX_PARAMS,
  battlegrounds: BATTLEGROUNDS_PARAMS,
  sport: SPORT_PARAMS,
  dnd: DND_PARAMS,
};

// ---------------------------------------------------------------------------
// What each genre needs from the Z axis ("cast") — drives the generator, the
// LLM schema (exact list lengths) and the glyph table.
// ---------------------------------------------------------------------------
export type CastKey = 'enemies' | 'boss' | 'loot' | 'stations' | 'resource' | 'events' | 'rooms' | 'allies';
export const GENRE_CAST: Record<GenreId, Partial<Record<CastKey, number>>> = {
  fps: { enemies: 3, boss: 1, loot: 1 },
  tps: { enemies: 3, boss: 1, loot: 1 },
  arpg: { enemies: 3, boss: 1, loot: 3 },
  rpg: { enemies: 3, boss: 1, allies: 1, loot: 1 },
  rts: { enemies: 3, boss: 1, allies: 3, resource: 1, stations: 1 },
  roguelike: { enemies: 3, boss: 1, loot: 2 },
  tycoon: { stations: 4, resource: 1, events: 3 },
  simulation: { stations: 4, resource: 1, events: 3 },
  puzzle: { loot: 5 },
  sandbox: { stations: 4, loot: 2 },
  battlegrounds: { enemies: 3, loot: 2 },
  sport: { enemies: 2, loot: 1, resource: 1 },
  dnd: { rooms: 5, enemies: 3, boss: 1, loot: 2 },
};

export function paramsFor(g: GenreId): LocalParamDef[] {
  const p = PARAMS_BY_GENRE[g];
  if (!p) throw new Error(`unknown genre ${g}`);
  return p;
}

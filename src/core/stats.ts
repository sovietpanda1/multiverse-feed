// ============================================================================
// Axis X — Persistent Universal State Vector
// ============================================================================

export const STATS = [
  'hp',
  'damage',
  'armor',
  'stamina',
  'speed',
  'agility',
  'luck',
  'crafting',
  'gathering',
] as const;

export type StatName = (typeof STATS)[number];

/** Real stat count. */
export const N_STATS = STATS.length; // 9
/** Padded to a multiple of 4 so every row of D(x) is exactly 3 x v128. */
export const NP = 12;

export const STAT_INDEX: Record<StatName, number> = Object.fromEntries(
  STATS.map((s, i) => [s, i]),
) as Record<StatName, number>;

export const STAT_LABELS: Record<StatName, string> = {
  hp: 'HP',
  damage: 'Damage',
  armor: 'Armor',
  stamina: 'Stamina',
  speed: 'Speed',
  agility: 'Agility',
  luck: 'Luck',
  crafting: 'Crafting',
  gathering: 'Gathering',
};

/** Every new player starts here. */
export const BASE_STAT = 10;

/**
 * Soft-cap reference for x_hat = ln(1 + raw / REF).
 * raw = 10 → 0.69, 100 → 2.40, 1000 → 4.62, 10000 → 6.91.
 */
export const STAT_REF = 10;

export type StatVector = Record<StatName, number>;

export function baseStats(): StatVector {
  return Object.fromEntries(STATS.map((s) => [s, BASE_STAT])) as StatVector;
}

export function xHatScalar(raw: number): number {
  return Math.log1p(Math.max(0, raw) / STAT_REF);
}

/** x_hat of a fresh player — the calibration point for every block's bias. */
export const X_HAT_0 = xHatScalar(BASE_STAT);

export function statsToArray(v: StatVector): number[] {
  return STATS.map((s) => v[s]);
}

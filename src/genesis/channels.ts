// ============================================================================
// X → Y for generated games. The Rust kernel still projects the player's stats into each
// genre's local params y_k (block matrix, unchanged). Genesis games read those through
// 8 generic channels: each y_k is compared with what a brand-new player gets (y at σ=start),
// so a fresh player plays exactly the playtested balance (multiplier 1) and X bends it.
// ============================================================================
import type { LocalParamDef } from '../genres/params';
import type { SeatMul } from './engine';

type Ch = keyof SeatMul;
/** which channel a local param feeds; `inv` = lower is better (cooldowns, reloads) */
const CHANNEL: Record<string, { ch: Ch; inv?: boolean; abs?: boolean }> = {
  maxHp: { ch: 'hp' }, unitHp: { ch: 'hp' }, baseHp: { ch: 'hp' }, con: { ch: 'hp' }, startPopulation: { ch: 'hp' },
  damage: { ch: 'dmg' }, attackDamage: { ch: 'dmg' }, attack: { ch: 'dmg' }, unitDamage: { ch: 'dmg' }, skillDamage: { ch: 'dmg' },
  magic: { ch: 'dmg' }, str: { ch: 'dmg' }, shotPower: { ch: 'dmg' },
  moveSpeed: { ch: 'speed' }, unitSpeed: { ch: 'speed' }, dex: { ch: 'speed' },
  fireCooldown: { ch: 'rate', inv: true }, attackCooldown: { ch: 'rate', inv: true }, skillCooldown: { ch: 'rate', inv: true },
  reloadTime: { ch: 'rate', inv: true }, initiative: { ch: 'rate' }, buildSpeed: { ch: 'rate' },
  critChance: { ch: 'crit', abs: true }, perfectChance: { ch: 'crit', abs: true },
  damageReduction: { ch: 'armor', abs: true },
  gatherRate: { ch: 'res' }, workerEfficiency: { ch: 'res' }, gatherPerTap: { ch: 'res' }, scoreMult: { ch: 'res' }, storage: { ch: 'res' },
  aimAssist: { ch: 'reach' }, accuracy: { ch: 'reach' }, pickupRadius: { ch: 'reach' },
};

export const NEUTRAL: SeatMul = { hp: 1, dmg: 1, speed: 1, rate: 1, crit: 0.05, armor: 0, res: 1, reach: 1 };

export function seatMul(defs: LocalParamDef[], p: Record<string, number>): SeatMul {
  const acc: Record<Ch, number[]> = { hp: [], dmg: [], speed: [], rate: [], crit: [], armor: [], res: [], reach: [] };
  for (const d of defs) {
    const c = CHANNEL[d.key];
    const y = p[d.key];
    if (!c || !Number.isFinite(y)) continue;
    if (c.abs) {
      acc[c.ch].push(y);
      continue;
    }
    const y0 = d.lo + (d.hi - d.lo) * d.start;
    if (Math.abs(y0) < 1e-6 || Math.abs(y) < 1e-6) continue;
    acc[c.ch].push(c.inv ? y0 / y : y / y0);
  }
  const out = { ...NEUTRAL };
  for (const k of Object.keys(acc) as Ch[]) {
    const v = acc[k];
    if (!v.length) continue;
    if (k === 'crit' || k === 'armor') out[k] = v.reduce((a, b) => a + b, 0) / v.length;
    else out[k] = Math.exp(v.reduce((a, b) => a + Math.log(Math.max(0.05, b)), 0) / v.length); // geometric mean
  }
  return out;
}

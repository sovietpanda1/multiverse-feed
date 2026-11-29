// ============================================================================
// Onboarding for generated games: every game is new, so its tutorial is generated too.
//   howToPlay(genome)    → the card shown before play: goal, the rules that matter, controls
//   guideTarget(state)   → where the player should head right now (the arrow in the HUD)
// Both read only the genome + the state, so they work for any game Genesis invents.
// ============================================================================
import type { Ent, RtState } from '../rt/core';
import type { GenomeView } from './engine';
import { objectiveText } from './sim';

export interface HowTo {
  goal: string;
  rules: string[];
  controls: string[];
}

const ABILITY_TEXT: Record<string, string> = {
  shoot: '🏹 shoot', melee: '⚔️ strike', nova: '💥 blast around you', dash: '💨 dash', heal: '💚 heal yourself and allies',
  build: '🏗️ build', kick: '⚽ kick the ball', summon: '📯 call an ally', harvest: '⛏️ gather', undo: '↩️ undo a move',
};

/** the card: at most 3 rules, picked by how much they change what the player should do */
export function howToPlay(g: GenomeView, names: string[]): HowTo {
  const nm = (i: number) => names[i] ?? 'it';
  const scored: [number, string][] = [];
  const add = (w: number, t: string) => scored.push([w, t]);
  for (const r of g.rules) {
    const a = nm(r.a);
    if (r.when === 'deliver') add(10, `🎒 Carry ${r.t >= 255 ? 'items' : nm(r.t)} to the ${a}`);
    else if (r.when === 'chain') add(8, `🔥 Grab ${a} in a row for combos`);
    else if (r.then === 'claim') add(9, `🚩 ${r.when === 'hold' ? 'Stand on' : 'Touch'} ${a} to claim it — it scores for you`);
    else if (r.when === 'hold') add(8, `⏳ Stand on the ${a} to score`);
    else if (r.when === 'ball_in') add(9, '⚽ Kick the ball into the other goal');
    else if (r.when === 'touch' && (r.then === 'hurt' || (r.then === 'score' && r.n < 0) || r.then === 'lose')) add(7, `⚠️ Avoid ${a}`);
    else if (r.when === 'touch' && r.then === 'heal') add(4, `❤️ ${a} heals you`);
    else if (r.when === 'touch' && r.then === 'haste') add(3, `⚡ ${a} makes you faster`);
    else if (r.when === 'touch' && (r.then === 'score' || r.then === 'res') && r.n > 0) add(6, `✨ Collect ${a}`);
    else if (r.when === 'kill' && r.then === 'score') add(5, `💀 Defeating ${a} scores`);
    else if (r.when === 'every' && r.then === 'res' && r.n > 0 && g.archs[r.a]?.role === 'structure') add(6, `🏭 Every ${a} you build earns over time`);
    else if (r.when === 'every' && r.then === 'res' && r.n < 0) add(7, '🍞 Supplies drain — keep them above zero');
  }
  if (g.zone) add(9, '🌀 The safe zone shrinks — stay inside');
  if (g.grid) add(10, '📦 Crates only move when pushed — don\'t trap them in a corner');
  if (g.dice) add(2, '🎲 Attacks roll a d20');
  scored.sort((a, b) => b[0] - a[0]);
  const rules = [...new Set(scored.map((x) => x[1]))].slice(0, 3);
  const controls = [g.grid ? '👆 Drag / arrows: one step at a time' : '👆 Drag anywhere to move'];
  for (const a of g.abilities) {
    const txt = ABILITY_TEXT[a.kind] ?? a.kind;
    controls.push(a.trig === 'auto' ? `${txt} — automatic` : `${txt} — ${a.trig === 'a1' ? 'big button' : 'small button'}`);
  }
  return { goal: objectiveText(g, names), rules, controls: controls.slice(0, 4) };
}

/**
 * Where the player should head now: the thing the win condition and rules are about.
 * Returns an entity (preferred) or null when the game has no single direction (survive, build…).
 */
export function guideTarget(g: GenomeView, st: RtState, playerId: string): Ent | null {
  const pl = st.players.find((p) => p.id === playerId);
  const me = pl ? st.ents.find((e) => e.id === pl.ent) : undefined;
  if (!pl || !me || me.dead || g.grid) return null;
  const alive = (e: Ent) => !e.dead && e.arch !== undefined;
  const nearest = (pred: (e: Ent) => boolean) => {
    let best: Ent | null = null;
    let bd = Infinity;
    for (const e of st.ents) {
      if (!alive(e) || !pred(e)) continue;
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      if (d < bd) (bd = d), (best = e);
    }
    return best;
  };
  const roleOf = (e: Ent) => g.archs[e.arch!]?.role;
  // carrying something → where it is worth something
  const carrying = (pl.data.carry ?? -1) >= 0 ? pl.data.carry : -1;
  if (carrying >= 0) {
    const dest = new Set(g.rules.filter((r) => r.when === 'deliver' && (r.t >= 255 || r.t === carrying)).map((r) => r.a));
    const t = nearest((e) => dest.has(e.arch!) && (g.mode === 'coop' || e.team === pl.team || e.team === 9));
    if (t) return t;
  }
  // something to pick up and carry
  const carryable = new Set(g.rules.filter((r) => r.then === 'carry').map((r) => r.a));
  if (carryable.size) {
    const t = nearest((e) => carryable.has(e.arch!));
    if (t) return t;
  }
  if (g.archs.some((a) => a.role === 'ball')) return nearest((e) => e.kind === 'ball');
  // points to claim / hold
  const points = new Set(g.rules.filter((r) => r.then === 'claim' || r.when === 'hold').map((r) => r.a));
  if (points.size) {
    const t = nearest((e) => points.has(e.arch!) && e.owner !== playerId && !(g.mode !== 'coop' && st.players.some((q) => q.id === e.owner && q.team === pl.team)));
    if (t) return t;
  }
  if (g.win === 'destroy' || g.win === 'kill') {
    const t = nearest((e) => e.arch === g.winA);
    if (t) return t;
  }
  if (g.win === 'score' || g.win === 'resource') {
    const good = new Set(g.rules.filter((r) => r.when === 'touch' && (r.then === 'score' || r.then === 'res') && r.n > 0).map((r) => r.a));
    const t = nearest((e) => good.has(e.arch!));
    if (t) return t;
    if (g.abilities.some((a) => a.kind === 'harvest')) return nearest((e) => roleOf(e) === 'resource');
  }
  return null;
}

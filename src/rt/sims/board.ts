// Board/menu genres on the shared core: Puzzle (live versus match-3 on the same seed) and
// RPG (co-op ATB battle: gauges fill by speed, players pick actions when ready).
import { BOMB, COLS, ROWS, adjacent, createBoard, fillPlayable, findMove, hasMatch, resolveStep, swap, type Board } from '../../genres/match3';
import {
  damage, newState, rand, say, spawn, type Button, type Player, type PlayerInit, type RtSim, type RtState,
} from '../core';
import { n } from './action';

const BOT_NAMES = ['Bram', 'Vex', 'Iliana', 'Tomas'];

// ================================================================ Puzzle — live versus
const N = COLS * ROWS;
function boardOf(st: RtState, idx: number): Board {
  const b = createBoard();
  const g = st.arr[`g${idx}`];
  const sp = st.arr[`s${idx}`];
  for (let i = 0; i < N; i++) ((b.grid[i] = g[i]), (b.special[i] = sp[i]));
  return b;
}
function storeBoard(st: RtState, idx: number, b: Board): void {
  st.arr[`g${idx}`] = Array.from(b.grid);
  st.arr[`s${idx}`] = Array.from(b.special);
}

export const puzzleSim: RtSim = {
  genre: 'puzzle', camera: 'board', maxHumans: 4, seats: 4, usesJoystick: false,
  create(spec, seed, humans) {
    const st = newState('puzzle', seed, { w: COLS, h: ROWS, solid: new Array(N).fill(0), kind: 'board' }, spec.objective.timeLimitSec + 15);
    st.data.target = spec.objective.target;
    for (const h of humans) this.join(st, h);
    while (st.players.length < this.seats) addPuzzler(st, { id: `bot-${st.players.length}`, name: `${BOT_NAMES[st.players.length]} (bot)`, bot: true, p: {} });
    return st;
  },
  join(st, p) {
    const bot = st.players.find((x) => x.bot);
    if (bot && st.players.length >= this.seats) Object.assign(bot, { id: p.id, name: p.name, bot: false, connected: true, p: p.p });
    else addPuzzler(st, p);
  },
  command(st, id, cmd, arg) {
    const pl = st.players.find((p) => p.id === id);
    if (!pl || cmd !== 'swap' || !Number.isInteger(arg) || arg! < 0 || st.result) return;
    const a = Math.floor(arg! / 64);
    const c = arg! % 64;
    if (a >= N || c >= N) return;
    playSwap(st, pl, a, c);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    for (const pl of st.players) {
      if (!pl.bot) continue;
      pl.data.think = (pl.data.think ?? 0) + dt;
      if (pl.data.think > 1.6 + rand(st)) {
        pl.data.think = 0;
        const m = findMove(boardOf(st, pl.data.idx));
        if (m) playSwap(st, pl, m[0], m[1]);
      }
    }
    const top = [...st.players].sort((a, b) => b.score - a.score)[0];
    if (top.score >= st.data.target || st.t >= st.timeLimit) st.result = { won: top.bot ? [] : [top.id], text: `${top.name} wins with ${top.score}!` };
  },
  buttons: () => [],
  hud: (st, id) => [
    `Race to ${st.data.target} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s · swipe tiles`,
    [...st.players].sort((a, b) => b.score - a.score).map((p, i) => `${i + 1}.${p.id === id ? '★' : ''}${p.name.slice(0, 8)} ${p.score}`).join('  '),
  ],
};

function addPuzzler(st: RtState, p: PlayerInit): void {
  const idx = st.players.length;
  const pl: Player = { id: p.id, name: p.name, bot: p.bot, connected: true, ent: -1, team: idx, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: p.p, data: { idx } };
  st.players.push(pl);
  const b = createBoard();
  const r = (() => {
    let s = st.seed >>> 0; // same seed for everyone: a fair race
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  })();
  fillPlayable(b, r);
  storeBoard(st, idx, b);
}

function playSwap(st: RtState, pl: Player, a: number, c: number): void {
  const b = boardOf(st, pl.data.idx);
  if (!adjacent(a, c)) return;
  const bomb = b.grid[a] === BOMB ? c : b.grid[c] === BOMB ? a : -1;
  swap(b, a, c);
  if (bomb < 0 && !hasMatch(b)) return void swap(b, a, c);
  let combo = 0;
  let total = 0;
  const r = () => rand(st);
  for (let step = 0; step < 40; step++) {
    const res = resolveStep(b, r, { specialChance: n(pl.p, 'specialChance', 0.06), swapCells: step === 0 ? [a, c] : undefined, forceBlast: step === 0 && bomb >= 0 ? bomb : undefined });
    if (!res.cleared && !res.blasts && !res.specialsMade) break;
    combo++;
    total += Math.round((res.cleared + 2 * res.blasts) * 10 * n(pl.p, 'scoreMult', 1.2) * (1 + (combo - 1) * n(pl.p, 'comboMult', 0.4)));
  }
  if (!findMove(b)) fillPlayable(b, r);
  for (let i = 0; i < N; i++) b.fall[i] = 0;
  storeBoard(st, pl.data.idx, b);
  pl.score += total;
  pl.data.combo = combo;
  if (!pl.bot) st.events.push({ type: 'fx', tier: combo > 2 ? 'medium' : 'small', sound: combo > 1 ? 'match' : 'match', x: a % COLS, y: Math.floor(a / COLS) });
}

// ================================================================ RPG — co-op ATB battle
const ACTIONS = [
  { id: 'attack', label: '⚔ Attack' },
  { id: 'skill', label: '✨ Skill (8 MP)' },
  { id: 'guard', label: '🛡 Guard' },
  { id: 'potion', label: '🧪 Potion' },
];
const HERO_LOOKS = ['fighter', 'wizard', 'cleric', 'rogue'] as const;

export const rpgSim: RtSim = {
  genre: 'rpg', camera: 'overview', maxHumans: 4, seats: 4, usesJoystick: false,
  create(spec, seed, humans) {
    const st = newState('rpg', seed, { w: 12, h: 10, solid: new Array(120).fill(0), kind: 'arena' }, Math.max(180, spec.objective.timeLimitSec));
    st.data.wave = 0;
    st.data.hpMult = spec.tuning.hpMult ?? 3;
    st.data.dmgMult = spec.tuning.dmgMult ?? 2;
    for (const h of humans) this.join(st, h);
    while (st.players.length < this.seats) addHero(st, { id: `bot-${st.players.length}`, name: `${BOT_NAMES[st.players.length]} (bot)`, bot: true, p: {} });
    nextWave(st, spec.cast.enemies?.map((e) => e.name) ?? [], spec.cast.boss?.name ?? 'Boss');
    st.data.names = 0;
    return st;
  },
  join(st, p) {
    const bot = st.players.find((x) => x.bot);
    if (bot && st.players.length >= this.seats) {
      Object.assign(bot, { id: p.id, name: p.name, bot: false, connected: true, p: p.p });
      const a = st.ents.find((e) => e.id === bot.ent);
      if (a) (a.name = p.name), (a.owner = p.id);
    } else addHero(st, p);
  },
  command(st, id, cmd) {
    const pl = st.players.find((p) => p.id === id);
    if (pl && (pl.data.atb ?? 0) >= 1) act(st, pl, cmd);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    for (const pl of st.players) {
      const a = st.ents.find((e) => e.id === pl.ent)!;
      if (a.dead) continue;
      pl.data.atb = Math.min(1, (pl.data.atb ?? 0) + dt * (0.22 + 0.25 * n(pl.p, 'initiative', 0.3)));
      if (pl.data.atb >= 1 && pl.bot) {
        pl.data.think = (pl.data.think ?? 0) + dt;
        if (pl.data.think > 0.5) {
          pl.data.think = 0;
          act(st, pl, a.hp < a.maxHp * 0.35 && (pl.data.potions ?? 0) > 0 ? 'potion' : (pl.data.mp ?? 0) >= 8 && rand(st) < 0.35 ? 'skill' : 'attack');
        }
      }
    }
    for (const m of st.ents) {
      if (m.kind !== 'mob' || m.dead) continue;
      m.t += dt * (m.tag === 3 ? 0.26 : 0.2);
      if (m.t < 1) continue;
      m.t = 0;
      const targets = st.players.map((p) => st.ents.find((e) => e.id === p.ent)!).filter((e) => !e.dead);
      if (!targets.length) break;
      const t = targets[Math.floor(rand(st) * targets.length)];
      const tp = st.players.find((p) => p.ent === t.id)!;
      st.events.push({ type: 'anim', id: m.id, anim: 'attack' });
      const dmg = m.dmg * (0.9 + rand(st) * 0.2) * (1 - n(tp.p, 'defense', 0.2)) * ((tp.data.guard ?? 0) > 0 ? 0.45 : 1);
      if (damage(st, t, dmg)) say(st, `${t.name} falls!`, '#ff6b6b');
      st.events.push({ type: 'fx', tier: 'medium', sound: 'hurt', x: t.x, y: t.y, color: '#ff6b6b' });
    }
    for (const pl of st.players) pl.data.guard = Math.max(0, (pl.data.guard ?? 0) - dt);
    if (!st.ents.some((e) => e.kind === 'mob' && !e.dead)) {
      if (st.data.wave >= 3) st.result = { won: st.players.filter((p) => !p.bot).map((p) => p.id), text: 'Victory in all three battles!' };
      else nextWave(st, [], 'Boss');
    }
    if (st.players.every((p) => st.ents.find((e) => e.id === p.ent)!.dead)) st.result = { won: [], text: 'The party was defeated.' };
    else if (st.t >= st.timeLimit) st.result = { won: [], text: 'Out of time.' };
  },
  buttons: (st, id): Button[] => {
    const pl = st.players.find((p) => p.id === id);
    const a = pl && st.ents.find((e) => e.id === pl.ent);
    const ready = !!pl && (pl.data.atb ?? 0) >= 1 && !a?.dead;
    return ACTIONS.map((x) => ({
      id: x.id,
      label: x.id === 'potion' ? `🧪 Potion ×${pl?.data.potions ?? 0}` : x.label,
      enabled: ready && !(x.id === 'skill' && (pl!.data.mp ?? 0) < 8) && !(x.id === 'potion' && (pl!.data.potions ?? 0) <= 0),
    }));
  },
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [`Battle ${st.data.wave}/3 · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `ATB ${Math.round((pl?.data.atb ?? 0) * 100)}% · MP ${Math.floor(pl?.data.mp ?? 0)} · ${(pl?.data.atb ?? 0) >= 1 ? 'READY — choose an action!' : 'charging…'}`];
  },
};

function addHero(st: RtState, p: PlayerInit): void {
  const i = st.players.length;
  const pl: Player = { id: p.id, name: p.name, bot: p.bot, connected: true, ent: -1, team: 0, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: p.p, data: {} };
  st.players.push(pl);
  const hp = n(p.p, 'maxHp', 150);
  const e = spawn(st, { kind: 'avatar', look: HERO_LOOKS[i % 4], name: p.name, owner: p.id, x: 3 + i * 2, y: 7.5, yaw: Math.PI, hp, maxHp: hp, dmg: n(p.p, 'attack', 25), r: 0.4 });
  pl.ent = e.id;
  pl.data.mp = n(p.p, 'mpMax', 20);
  pl.data.potions = n(p.p, 'potions', 2);
  pl.data.atb = rand(st) * 0.5;
}

function nextWave(st: RtState, names: string[], bossName: string): void {
  st.data.wave++;
  const boss = st.data.wave === 3;
  const count = boss ? 1 : 2 + (st.data.wave % 2);
  for (let k = 0; k < count; k++) {
    const hp = boss ? 520 : 26 * st.data.hpMult;
    spawn(st, {
      kind: 'mob', look: boss ? 'skel_warrior' : (['skel_minion', 'skel_warrior', 'skel_rogue'] as const)[k % 3], name: boss ? bossName : names[k % 3] ?? 'Skeleton',
      team: 1, x: boss ? 6 : 3.5 + k * 2.5, y: 2.5, yaw: 0, hp, maxHp: hp, dmg: (boss ? 16 : 7) * st.data.dmgMult, r: boss ? 0.8 : 0.45, scale: boss ? 1.8 : 1.05, tag: boss ? 3 : k, t: rand(st) * 0.5,
    });
  }
  st.events.push({ type: 'banner', text: boss ? `${bossName} appears!` : `Battle ${st.data.wave}` });
  for (const p of st.players) p.data.mp = Math.min(n(p.p, 'mpMax', 20), (p.data.mp ?? 0) + 8);
}

function act(st: RtState, pl: Player, id: string): void {
  const a = st.ents.find((e) => e.id === pl.ent)!;
  const foes = st.ents.filter((e) => e.kind === 'mob' && !e.dead);
  if (a.dead || !foes.length) return;
  const t = foes[0];
  const crit = rand(st) < n(pl.p, 'critChance', 0.1);
  if (id === 'attack') {
    st.events.push({ type: 'anim', id: a.id, anim: 'attack' });
    if (damage(st, t, a.dmg * (0.9 + rand(st) * 0.2) * (crit ? 1.75 : 1), crit)) (pl.score++, st.events.push({ type: 'fx', tier: 'medium', sound: 'kill', x: t.x, y: t.y }));
    else st.events.push({ type: 'fx', tier: crit ? 'medium' : 'small', sound: 'hit', x: t.x, y: t.y });
  } else if (id === 'skill') {
    if ((pl.data.mp ?? 0) < 8) return;
    pl.data.mp -= 8;
    st.events.push({ type: 'anim', id: a.id, anim: 'cast' }, { type: 'fx', tier: 'large', sound: 'explosion', x: 6, y: 2.5, color: '#4fc3f7' });
    for (const f of foes) if (damage(st, f, n(pl.p, 'magic', 30) * (0.8 + rand(st) * 0.4))) pl.score++;
  } else if (id === 'guard') {
    pl.data.guard = 4;
    pl.data.mp = Math.min(n(pl.p, 'mpMax', 20), (pl.data.mp ?? 0) + 4);
    st.events.push({ type: 'anim', id: a.id, anim: 'block' });
  } else if (id === 'potion') {
    if ((pl.data.potions ?? 0) <= 0) return;
    pl.data.potions--;
    // heal the most wounded living ally
    const ally = st.players.map((p) => st.ents.find((e) => e.id === p.ent)!).filter((e) => !e.dead).sort((p, q) => p.hp / p.maxHp - q.hp / q.maxHp)[0];
    ally.hp = Math.min(ally.maxHp, ally.hp + ally.maxHp * 0.4);
    st.events.push({ type: 'anim', id: a.id, anim: 'use' }, { type: 'fx', tier: 'small', sound: 'heal', x: ally.x, y: ally.y });
  } else return;
  pl.data.atb = 0;
}

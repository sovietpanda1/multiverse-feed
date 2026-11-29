// Real-time action genres on the shared core: Roguelike (co-op survival), ARPG (co-op dungeon),
// Battlegrounds (free-for-all royale), FPS/TPS (3v3 team deathmatch; same sim, different camera).
import { generateDungeon } from '../../genres/dungeon';
import type { GenreId } from '../../genres/params';
import type { GameSpec } from '../../z/schema';
import {
  arenaMap, avatarOf, damage, dist, fire, freeSpot, joinHuman, los, move, nearestEnt, newState, pathStep, pressedA2, projectiles, rand,
  say, separate, spawn, steer, sweep, type Ent, type Look, type Player, type PlayerInit, type RtMap, type RtSim, type RtState,
} from '../core';

const HERO_LOOKS: Look[] = ['fighter', 'rogue', 'wizard', 'cleric'];
const MOB_LOOK: Look[] = ['skel_minion', 'skel_warrior', 'skel_rogue'];
const BOT_NAMES = ['Bram', 'Vex', 'Iliana', 'Tomas', 'Kara', 'Ulf', 'Mira', 'Oren', 'Sela', 'Dax'];

export const n = (p: Record<string, number>, k: string, d: number) => (Number.isFinite(p[k]) ? p[k] : d);

// ---------------------------------------------------------------- shared helpers
export function botInput(st: RtState, pl: Player, me: Ent, foe: Ent | undefined, keep = 0): void {
  if (!foe) {
    // wander toward the map centre
    const cx = st.map.w / 2 - me.x;
    const cy = st.map.h / 2 - me.y;
    const d = Math.hypot(cx, cy) || 1;
    pl.input = { mx: d > 2 ? cx / d : 0, my: d > 2 ? cy / d : 0, a1: false, a2: false };
    return;
  }
  // no straight line → follow the BFS path around obstacles
  const goal = los(st.map, me, foe) ? foe : pathStep(st.map, me, foe);
  const dx = goal.x - me.x;
  const dy = goal.y - me.y;
  const d = Math.hypot(dx, dy) || 1;
  let mx = dx / d;
  let my = dy / d;
  if (keep && d < keep && goal === foe) (mx = -my * 0.8 - mx * 0.4), (my = (dx / d) * 0.8 - my * 0.4); // strafe at range
  pl.input = { mx, my, a1: true, a2: rand(st) < 0.01 };
}

export function heroAvatar(st: RtState, pl: Player, i: number, spot: { x: number; y: number }, hp: number, speed: number, dmg: number): Ent {
  const e = spawn(st, {
    kind: 'avatar', look: HERO_LOOKS[i % 4], name: pl.name, owner: pl.id, team: pl.team, x: spot.x, y: spot.y,
    hp, maxHp: hp, speed, dmg, r: 0.34,
  });
  pl.ent = e.id;
  return e;
}

export function botPlayers(st: RtState, seats: number, make: (pl: Player, i: number) => void, team: (i: number) => number = () => 0): void {
  let i = st.players.length;
  while (st.players.length < seats) {
    const pl: Player = { id: `bot-${i}`, name: `${BOT_NAMES[i % BOT_NAMES.length]} (bot)`, bot: true, connected: true, ent: -1, team: team(i), score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: {}, data: {} };
    st.players.push(pl);
    make(pl, i);
    i++;
  }
}

function mobChase(st: RtState, m: Ent, dt: number, aggro = 99): void {
  const target = nearestEnt(st, m, (e) => e.kind === 'avatar' && e.team !== m.team, aggro);
  if (!target || (aggro < 99 && !(m.tag & 8) && !los(st.map, m, target))) {
    m.vx *= 0.8;
    m.vy *= 0.8;
    return;
  }
  m.tag |= 8; // awake
  const dx = target.x - m.x;
  const dy = target.y - m.y;
  const d = Math.hypot(dx, dy) || 1;
  if (d > m.r + target.r + 0.15) {
    const wp = los(st.map, m, target) ? target : pathStep(st.map, m, target);
    const wx = wp.x - m.x;
    const wy = wp.y - m.y;
    const wd = Math.hypot(wx, wy) || 1;
    m.vx = (wx / wd) * m.speed;
    m.vy = (wy / wd) * m.speed;
  } else {
    m.vx = m.vy = 0;
    m.yaw = Math.atan2(dx, dy);
    m.cd -= dt;
    if (m.cd <= 0) {
      m.cd = 1;
      st.events.push({ type: 'anim', id: m.id, anim: 'attack' });
      const dr = n(st.players.find((p) => p.ent === target.id)?.p ?? {}, 'damageReduction', 0);
      if (damage(st, target, m.dmg * (1 - dr))) say(st, `${target.name} has fallen!`, '#ff6b6b');
    }
  }
  m.cd = Math.max(-1, m.cd);
}

// ================================================================ Roguelike — co-op survival
export const roguelikeSim: RtSim = {
  genre: 'roguelike', camera: 'topdown', maxHumans: 4, seats: 4, usesJoystick: true,
  create(spec: GameSpec, seed: number, humans: PlayerInit[]) {
    const st = newState('roguelike', seed, { w: 1, h: 1, solid: [], kind: 'arena' }, spec.objective.timeLimitSec);
    st.map = arenaMap(18, 18, () => rand(st), 16);
    st.data.wave = 0;
    st.data.waveT = 2;
    st.data.waveEvery = spec.tuning.waveInterval ?? 5;
    st.data.kills = 0;
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => mk(st, pl, i));
    return st;
    function mk(s: RtState, pl: Player, i: number) {
      heroAvatar(s, pl, i, freeSpot(s, { x: s.map.w / 2, y: s.map.h / 2 }), n(pl.p, 'maxHp', 120), n(pl.p, 'moveSpeed', 180) / 55, n(pl.p, 'attackDamage', 14));
      pl.data.dash = n(pl.p, 'dashCharges', 2);
    }
  },
  join(st, p) {
    joinHuman(st, p, (pl) => {
      const i = st.players.length - 1;
      heroAvatar(st, pl, i, freeSpot(st, { x: st.map.w / 2, y: st.map.h / 2 }), n(pl.p, 'maxHp', 120), n(pl.p, 'moveSpeed', 180) / 55, n(pl.p, 'attackDamage', 14));
      pl.data.dash = n(pl.p, 'dashCharges', 2);
    }, this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    const live = st.players.filter((pl) => !avatarOf(st, pl)?.dead);
    // waves from the edges, scaled by the number of heroes
    st.data.waveT -= dt;
    if (st.data.waveT <= 0) {
      st.data.wave++;
      st.data.waveT = st.data.waveEvery;
      const count = 2 + Math.floor(st.data.wave * 0.9) + live.length;
      for (let i = 0; i < count; i++) {
        const tier = rand(st) < 0.15 + st.data.wave * 0.02 ? 1 : rand(st) < 0.2 ? 2 : 0;
        const edge = Math.floor(rand(st) * 4);
        const tpos = rand(st) * (st.map.w - 2) + 1;
        const spot = freeSpot(st, edge === 0 ? { x: tpos, y: 1.5 } : edge === 1 ? { x: st.map.w - 1.5, y: tpos } : edge === 2 ? { x: tpos, y: st.map.h - 1.5 } : { x: 1.5, y: tpos });
        const hp = [16, 34, 22][tier] * (1 + st.data.wave * 0.12);
        spawn(st, { kind: 'mob', look: MOB_LOOK[tier], name: ['Minion', 'Warrior', 'Stalker'][tier], team: 1, x: spot.x, y: spot.y, hp, maxHp: hp, speed: [1.9, 1.3, 2.6][tier], dmg: [5, 10, 7][tier], r: [0.3, 0.38, 0.3][tier], scale: [0.9, 1.05, 0.95][tier], tag: tier });
      }
      st.events.push({ type: 'banner', text: `Wave ${st.data.wave}` });
    }
    for (const pl of st.players) {
      const a = avatarOf(st, pl);
      if (!a) continue;
      if (a.dead) {
        // co-op: fallen heroes return after 8 s while someone still stands
        a.t += dt;
        if (a.t > 8 && live.length) Object.assign(a, { dead: false, hp: a.maxHp * 0.5, t: 0, ...freeSpot(st, avatarOf(st, live[0])) });
        continue;
      }
      if (pl.bot) botInput(st, pl, a, nearestEnt(st, a, (e) => e.kind === 'mob', 8), 3);
      steer(a, pl.input, a.speed, dt);
      if (pressedA2(pl) && pl.data.dash >= 1) {
        pl.data.dash--;
        a.vx *= 3.2;
        a.vy *= 3.2;
        st.events.push({ type: 'anim', id: a.id, anim: 'dodge' }, { type: 'fx', tier: 'small', sound: 'whoosh', x: a.x, y: a.y });
      }
      pl.data.dashT = (pl.data.dashT ?? 0) + dt;
      if (pl.data.dashT > 3) ((pl.data.dashT = 0), (pl.data.dash = Math.min(n(pl.p, 'dashCharges', 2), pl.data.dash + 1)));
      a.cd -= dt;
      const t = nearestEnt(st, a, (e) => e.kind === 'mob', 6.5);
      if (t && a.cd <= 0 && los(st.map, a, t)) {
        a.cd = n(pl.p, 'attackCooldown', 0.45);
        const crit = rand(st) < n(pl.p, 'critChance', 0.1);
        fire(st, a, t.x, t.y, 13, a.dmg * (crit ? 2 : 1));
        st.events.push({ type: 'anim', id: a.id, anim: a.look === 'wizard' || a.look === 'cleric' ? 'cast' : 'attack' }, { type: 'fx', tier: 'small', sound: 'shoot', x: a.x, y: a.y });
      }
    }
    for (const m of st.ents) if (m.kind === 'mob' && !m.dead) mobChase(st, m, dt);
    projectiles(st, dt, (target, p) => {
      if (target.kind !== 'mob') return;
      if (damage(st, target, p.dmg, p.dmg > 30)) {
        st.data.kills++;
        const owner = st.players.find((pl) => pl.id === p.owner);
        if (owner) owner.score++;
        st.events.push({ type: 'fx', tier: 'medium', sound: 'kill', x: target.x, y: target.y });
        if (rand(st) < 0.12) spawn(st, { kind: 'pickup', look: 'potion', x: target.x, y: target.y, r: 0.3, t: 20 });
      }
    });
    for (const pk of st.ents)
      if (pk.kind === 'pickup' && !pk.dead) {
        pk.t -= dt;
        const a = nearestEnt(st, pk, (e) => e.kind === 'avatar', 0.9);
        if (a) ((pk.dead = true), (a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.25)), st.events.push({ type: 'fx', tier: 'small', sound: 'heal', x: a.x, y: a.y }));
        if (pk.t <= 0) pk.dead = true;
      }
    for (const pl of st.players) avatarOf(st, pl) && !avatarOf(st, pl)!.dead && move(st, avatarOf(st, pl)!, dt);
    for (const m of st.ents) if (m.kind === 'mob' && !m.dead) move(st, m, dt);
    separate(st);
    st.ents = st.ents.filter((e) => !(e.dead && e.kind === 'mob' && (e.t += dt) > 3));
    sweep(st);
    if (!st.players.some((pl) => !avatarOf(st, pl)?.dead)) st.result = { won: [], text: 'The horde overwhelmed the party.' };
    else if (st.t >= st.timeLimit) st.result = { won: st.players.filter((pl) => !pl.bot).map((pl) => pl.id), text: `Survived ${st.data.wave} waves!` };
  },
  buttons: () => [{ id: 'a2', label: '💨 Dash', enabled: true }],
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [`Wave ${st.data.wave} · ☠ ${st.data.kills} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `Dash ${Math.floor(pl?.data.dash ?? 0)} · your kills ${pl?.score ?? 0}`];
  },
};

// ================================================================ ARPG — co-op dungeon
export const arpgSim: RtSim = {
  genre: 'arpg', camera: 'topdown', maxHumans: 4, seats: 4, usesJoystick: true,
  create(spec, seed, humans) {
    const d = generateDungeon(seed, 6, 19);
    const map: RtMap = { w: d.w, h: d.h, solid: Array.from(d.cells), kind: 'dungeon' };
    const st = newState('arpg', seed, map, spec.objective.timeLimitSec + 60);
    st.data.sx = d.start.x + 0.5;
    st.data.sy = d.start.y + 0.5;
    const packSize = spec.tuning.packSize ?? 4;
    d.rooms.slice(1).forEach((r, i) => {
      const last = i === d.rooms.length - 2;
      const count = last ? 3 : packSize;
      for (let k = 0; k < count; k++) {
        const tier = last && k === 0 ? 3 : Math.floor(rand(st) * 3);
        const hp = [40, 70, 48, 650][tier]; // sized for a party of 4
        spawn(st, {
          kind: 'mob', look: tier === 3 ? 'skel_warrior' : MOB_LOOK[tier], name: tier === 3 ? spec.cast.boss?.name ?? 'Boss' : spec.cast.enemies?.[tier]?.name ?? 'Skeleton',
          team: 1, x: r.x + 0.5 + rand(st) * (r.w - 1), y: r.y + 0.5 + rand(st) * (r.h - 1), hp, maxHp: hp, speed: tier === 3 ? 1.4 : [1.8, 1.3, 2.4][tier],
          dmg: [6, 11, 8, 18][tier], r: tier === 3 ? 0.6 : 0.32, scale: tier === 3 ? 1.75 : 1, tag: tier,
        });
      }
    });
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => arpgAvatar(st, pl, i));
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => arpgAvatar(st, pl, st.players.length - 1), this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    for (const pl of st.players) {
      const a = avatarOf(st, pl);
      if (!a || a.dead) continue;
      if (pl.bot) {
        const foe = nearestEnt(st, a, (e) => e.kind === 'mob' && (e.tag & 8) > 0, 7);
        const leader = st.players.find((x) => !x.bot && !avatarOf(st, x)?.dead);
        const la = leader && avatarOf(st, leader);
        if (foe) botInput(st, pl, a, foe);
        else if (la && dist(la, a) > 2) botInput(st, pl, a, la);
        else if (!la) {
          // all-bot party: head for the nearest live monster
          botInput(st, pl, a, nearestEnt(st, a, (e) => e.kind === 'mob'));
        } else pl.input = { mx: 0, my: 0, a1: false, a2: false };
      }
      steer(a, pl.input, a.speed, dt);
      a.cd -= dt;
      const t = nearestEnt(st, a, (e) => e.kind === 'mob', a.r + 1.1);
      if (t && a.cd <= 0) {
        a.cd = n(pl.p, 'attackCooldown', 0.5);
        const crit = rand(st) < n(pl.p, 'critChance', 0.1);
        const dmg = a.dmg * (crit ? 2 : 1) * (1 + (pl.data.gear ?? 0));
        a.yaw = Math.atan2(t.x - a.x, t.y - a.y);
        st.events.push({ type: 'anim', id: a.id, anim: 'attack' });
        a.hp = Math.min(a.maxHp, a.hp + dmg * n(pl.p, 'lifeSteal', 0.03));
        if (damage(st, t, dmg, crit)) arpgKill(st, pl, t);
        t.tag |= 8;
      }
      pl.data.skillT = Math.max(0, (pl.data.skillT ?? 0) - dt);
      if (pressedA2(pl) && pl.data.skillT <= 0) {
        pl.data.skillT = n(pl.p, 'skillCooldown', 5);
        st.events.push({ type: 'anim', id: a.id, anim: 'cast' }, { type: 'fx', tier: 'large', sound: 'explosion', x: a.x, y: a.y, color: '#ffd166' });
        for (const m of st.ents) if (m.kind === 'mob' && !m.dead && dist(m, a) < 2.4 && damage(st, m, n(pl.p, 'skillDamage', 40))) arpgKill(st, pl, m);
      }
    }
    for (const m of st.ents) if (m.kind === 'mob' && !m.dead) mobChase(st, m, dt, (m.tag & 8) ? 9 : 4.5);
    for (const pk of st.ents)
      if (pk.kind === 'pickup' && !pk.dead) {
        const a = nearestEnt(st, pk, (e) => e.kind === 'avatar', 0.9);
        if (!a) continue;
        pk.dead = true;
        const pl = st.players.find((x) => x.ent === a.id)!;
        if (pk.look === 'potion') a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.35);
        else pl.data.gear = (pl.data.gear ?? 0) + [0.05, 0.12, 0.25][pk.tag];
        st.events.push({ type: 'fx', tier: 'small', sound: 'coin', x: a.x, y: a.y, color: ['#cfd8dc', '#4fc3f7', '#ba68c8'][pk.tag] });
      }
    for (const e of st.ents) if (!e.dead && (e.kind === 'avatar' || e.kind === 'mob')) move(st, e, dt);
    separate(st);
    sweep(st);
    const boss = st.ents.find((e) => e.kind === 'mob' && e.tag % 8 === 3);
    if (boss?.dead) st.result = { won: st.players.filter((p) => !p.bot).map((p) => p.id), text: 'The boss is slain!' };
    else if (!st.players.some((pl) => !avatarOf(st, pl)?.dead)) st.result = { won: [], text: 'The party fell.' };
    else if (st.t >= st.timeLimit) st.result = { won: [], text: 'Out of time.' };
  },
  buttons: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [{ id: 'a2', label: (pl?.data.skillT ?? 0) > 0 ? `⚡ ${(pl!.data.skillT).toFixed(1)}s` : '⚡ Whirlwind', enabled: (pl?.data.skillT ?? 0) <= 0 }];
  },
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    const left = st.ents.filter((e) => e.kind === 'mob' && !e.dead).length;
    return [`Foes left ${left} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `Gear +${Math.round((pl?.data.gear ?? 0) * 100)}% · kills ${pl?.score ?? 0}`];
  },
};

function arpgAvatar(st: RtState, pl: Player, i: number): void {
  heroAvatar(st, pl, i, freeSpot(st, { x: st.data.sx, y: st.data.sy }), n(pl.p, 'maxHp', 150), n(pl.p, 'moveSpeed', 170) / 55, n(pl.p, 'damage', 16));
}

function arpgKill(st: RtState, pl: Player, m: Ent): void {
  pl.score++;
  st.events.push({ type: 'fx', tier: m.tag % 8 === 3 ? 'large' : 'medium', sound: 'kill', x: m.x, y: m.y });
  const r = rand(st) + n(pl.p, 'lootRarity', 0.2) * 0.5;
  if (rand(st) < 0.45) spawn(st, { kind: 'pickup', look: rand(st) < 0.4 ? 'potion' : 'gem', x: m.x, y: m.y, r: 0.3, t: 60, tag: r > 1.05 ? 2 : r > 0.7 ? 1 : 0 });
}

// ================================================================ Battlegrounds — royale
export const battlegroundsSim: RtSim = {
  genre: 'battlegrounds', camera: 'topdown', maxHumans: 8, seats: 10, usesJoystick: true,
  create(spec, seed, humans) {
    const st = newState('battlegrounds', seed, { w: 1, h: 1, solid: [], kind: 'arena' }, spec.objective.timeLimitSec);
    st.map = arenaMap(28, 28, () => rand(st), 60);
    st.data.zone = 19;
    for (let i = 0; i < 10; i++) {
      const s = freeSpot(st);
      spawn(st, { kind: 'pickup', look: rand(st) < 0.6 ? 'crate' : 'potion', x: s.x, y: s.y, r: 0.35, t: 1e9 });
    }
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => brAvatar(st, pl, i));
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => brAvatar(st, pl, st.players.length - 1), this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    const cx = st.map.w / 2;
    const cy = st.map.h / 2;
    st.data.zone = Math.max(2.5, 19 - 16.5 * Math.min(1, st.t / (st.timeLimit * 0.8)));
    for (const pl of st.players) {
      const a = avatarOf(st, pl);
      if (!a || a.dead) continue;
      if (pl.bot) {
        const outside = Math.hypot(a.x - cx, a.y - cy) > st.data.zone * 0.8;
        const foe = nearestEnt(st, a, (e) => e.kind === 'avatar' && e.team !== a.team, st.t < 30 ? 2.5 : 7);
        const crate = st.t < 35 ? nearestEnt(st, a, (e) => e.kind === 'pickup', 12) : undefined;
        if (pl.data.wx === undefined || Math.hypot(pl.data.wx - a.x, pl.data.wy - a.y) < 1 || Math.hypot(pl.data.wx - cx, pl.data.wy - cy) > st.data.zone * 0.7) {
          const ang = rand(st) * Math.PI * 2;
          const rad = rand(st) * st.data.zone * 0.6;
          pl.data.wx = cx + Math.cos(ang) * rad;
          pl.data.wy = cy + Math.sin(ang) * rad;
        }
        const roam = { ...a, x: pl.data.wx, y: pl.data.wy } as Ent;
        if (outside) botInput(st, pl, a, { ...a, x: cx, y: cy } as Ent);
        else if (!foe && crate) botInput(st, pl, a, crate);
        else if (!foe) botInput(st, pl, a, roam);
        else botInput(st, pl, a, foe, 4);
      }
      steer(a, pl.input, a.speed, dt);
      a.cd -= dt;
      const t = nearestEnt(st, a, (e) => e.kind === 'avatar' && e.team !== a.team, 6.5);
      if (t && a.cd <= 0 && los(st.map, a, t)) {
        a.cd = n(pl.p, 'fireCooldown', 0.4);
        const crit = rand(st) < n(pl.p, 'critChance', 0.08);
        const miss = pl.bot ? (rand(st) - 0.5) * 2.2 : 0;
        fire(st, a, t.x + miss, t.y + miss, 15, a.dmg * (1 + 0.3 * (pl.data.tier ?? 0)) * (crit ? 2 : 1));
        st.events.push({ type: 'anim', id: a.id, anim: 'attack' }, { type: 'fx', tier: 'small', sound: 'shoot', x: a.x, y: a.y });
      }
      // the storm
      pl.data.zt = (pl.data.zt ?? 0) + dt;
      if (pl.data.zt > 1) {
        pl.data.zt = 0;
        if (Math.hypot(a.x - cx, a.y - cy) > st.data.zone) damage(st, a, (6 + st.t * 0.15) * (1 - n(pl.p, 'zoneResist', 0)));
      }
      for (const pk of st.ents)
        if (pk.kind === 'pickup' && !pk.dead && dist(pk, a) < 0.8) {
          pk.dead = true;
          if (pk.look === 'crate') pl.data.tier = (pl.data.tier ?? 0) + 1;
          else a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.35);
          st.events.push({ type: 'fx', tier: 'medium', sound: pk.look === 'crate' ? 'levelup' : 'heal', x: a.x, y: a.y });
        }
    }
    projectiles(st, dt, (target, p) => {
      const pl = st.players.find((x) => x.ent === target.id);
      if (target.kind !== 'avatar') return;
      if (damage(st, target, p.dmg * (1 - n(pl?.p ?? {}, 'damageReduction', 0)))) {
        const killer = st.players.find((x) => x.id === p.owner);
        if (killer) killer.score++;
        say(st, `${killer?.name ?? '?'} eliminated ${target.name} · ${st.players.filter((x) => !avatarOf(st, x)?.dead).length} left`, '#fff');
      }
    });
    for (const pl of st.players) {
      const a = avatarOf(st, pl);
      if (a && !a.dead) move(st, a, dt);
    }
    separate(st);
    sweep(st);
    const alive = st.players.filter((x) => !avatarOf(st, x)?.dead);
    if (alive.length <= 1) st.result = { won: alive.filter((x) => !x.bot).map((x) => x.id), text: alive[0] ? `${alive[0].name} wins the royale!` : 'No one survived.' };
    else if (st.t >= st.timeLimit + 30) st.result = { won: [], text: 'The storm took everyone.' };
  },
  buttons: () => [],
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [`👥 ${st.players.filter((x) => !avatarOf(st, x)?.dead).length} alive · zone ${st.data.zone.toFixed(1)}`, `☠ ${pl?.score ?? 0} · weapon T${(pl?.data.tier ?? 0) + 1}`];
  },
};

function brAvatar(st: RtState, pl: Player, i: number): void {
  pl.team = i + 1; // free-for-all
  heroAvatar(st, pl, i, freeSpot(st, undefined, 5), n(pl.p, 'maxHp', 130) * 1.6, n(pl.p, 'moveSpeed', 180) / 55, n(pl.p, 'damage', 14));
}

// ================================================================ FPS / TPS — 3v3 team deathmatch
function shooterSim(genre: GenreId, camera: 'first' | 'third'): RtSim {
  const KILLS = 10;
  const spawnFor = (st: RtState, team: number) => freeSpot(st, { x: team === 0 ? 3 : st.map.w - 3, y: st.map.h / 2 });
  const mk = (st: RtState, pl: Player, i: number) => {
    pl.team = i % 2;
    const s = spawnFor(st, pl.team);
    const e = heroAvatar(st, pl, pl.team === 0 ? 0 : 1, s, n(pl.p, 'maxHp', 120), (n(pl.p, 'moveSpeed', 200) || 200) / 55, n(pl.p, 'damage', 16));
    e.look = pl.team === 0 ? (i % 4 < 2 ? 'rogue' : 'wizard') : (i % 4 < 2 ? 'skel_rogue' : 'skel_mage');
    pl.data.mag = n(pl.p, 'magSize', 12);
  };
  return {
    genre, camera, maxHumans: 6, seats: 6, usesJoystick: true,
    create(spec, seed, humans) {
      const st = newState(genre, seed, { w: 1, h: 1, solid: [], kind: 'arena' }, Math.max(90, spec.objective.timeLimitSec));
      st.map = arenaMap(20, 16, () => rand(st), 34);
      st.data.k0 = 0;
      st.data.k1 = 0;
      for (const h of humans) this.join(st, h);
      botPlayers(st, this.seats, (pl, i) => mk(st, pl, i));
      return st;
    },
    join(st, p) {
      joinHuman(st, p, (pl) => mk(st, pl, st.players.length - 1), this.seats);
    },
    tick(st, dt) {
      if (st.result) return;
      st.t += dt;
      for (const pl of st.players) {
        const a = avatarOf(st, pl);
        if (!a) continue;
        if (a.dead) {
          a.t += dt;
          if (a.t > 3) Object.assign(a, { dead: false, hp: a.maxHp, t: 0, ...spawnFor(st, pl.team) }), (pl.data.mag = n(pl.p, 'magSize', 12));
          continue;
        }
        if (pl.bot) botInput(st, pl, a, nearestEnt(st, a, (e) => e.kind === 'avatar' && e.team !== a.team && !e.dead), 5);
        steer(a, pl.input, a.speed, dt);
        // aim assist: the nearest enemy inside a 40° cone in front, with line of sight
        const t = nearestEnt(st, a, (e) => {
          if (e.kind !== 'avatar' || e.team === a.team) return false;
          const ang = Math.atan2(e.x - a.x, e.y - a.y);
          const diff = Math.abs(((ang - (pl.input.aim ?? a.yaw) + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          return diff < 0.7 && los(st.map, a, e);
        }, 11);
        a.cd -= dt;
        pl.data.reload = Math.max(0, (pl.data.reload ?? 0) - dt);
        if (pressedA2(pl) || (pl.data.mag ?? 0) <= 0) {
          if ((pl.data.reload ?? 0) <= 0 && (pl.data.mag ?? 0) < n(pl.p, 'magSize', 12)) ((pl.data.reload = n(pl.p, 'reloadTime', 1.4)), (pl.data.mag = n(pl.p, 'magSize', 12)), st.events.push({ type: 'fx', tier: 'small', sound: 'click', x: a.x, y: a.y }));
        }
        if (t && a.cd <= 0 && (pl.data.reload ?? 0) <= 0 && (pl.data.mag ?? 1) > 0) {
          a.cd = n(pl.p, 'fireCooldown', 0.3);
          pl.data.mag = (pl.data.mag ?? 1) - 1;
          const crit = rand(st) < n(pl.p, 'critChance', 0.1);
          const miss = pl.bot ? (rand(st) - 0.5) * 1.4 : 0;
          fire(st, a, t.x + miss, t.y + miss, 22, a.dmg * (crit ? 2 : 1), 'arrow');
          a.yaw = Math.atan2(t.x - a.x, t.y - a.y);
          st.events.push({ type: 'anim', id: a.id, anim: 'attack' }, { type: 'fx', tier: 'small', sound: 'shoot', x: a.x, y: a.y });
        }
      }
      projectiles(st, dt, (target, p) => {
        if (target.kind !== 'avatar') return;
        const tp = st.players.find((x) => x.ent === target.id);
        if (damage(st, target, p.dmg * (1 - n(tp?.p ?? {}, 'damageReduction', 0)), p.dmg > 40)) {
          const killer = st.players.find((x) => x.id === p.owner);
          if (killer) {
            killer.score++;
            st.data[`k${killer.team}`]++;
          }
          st.events.push({ type: 'fx', tier: 'medium', sound: 'kill', x: target.x, y: target.y });
          say(st, `${killer?.name ?? '?'} ⟶ ${target.name}`, killer?.team === 0 ? '#8ecae6' : '#ff9f9f');
        }
      });
      for (const pl of st.players) {
        const a = avatarOf(st, pl);
        if (!a || a.dead) continue;
        move(st, a, dt);
        if (pl.input.aim !== undefined && a.cd < n(pl.p, 'fireCooldown', 0.3) - 0.12) a.yaw = pl.input.aim; // strafe: body keeps facing the look direction
      }
      separate(st);
      sweep(st);
      const done = st.data.k0 >= KILLS || st.data.k1 >= KILLS || st.t >= st.timeLimit;
      if (done) {
        const win = st.data.k0 === st.data.k1 ? -1 : st.data.k0 > st.data.k1 ? 0 : 1;
        st.result = { won: st.players.filter((x) => !x.bot && x.team === win).map((x) => x.id), text: win < 0 ? 'Draw!' : `${win === 0 ? 'Blue' : 'Red'} team wins ${st.data.k0}–${st.data.k1}` };
      }
    },
    buttons: (st, id) => {
      const pl = st.players.find((p) => p.id === id);
      return [{ id: 'a2', label: (pl?.data.reload ?? 0) > 0 ? '…reloading' : `🔄 ${pl?.data.mag ?? 0}`, enabled: (pl?.data.reload ?? 0) <= 0 }];
    },
    hud: (st, id) => {
      const pl = st.players.find((p) => p.id === id);
      return [`🔵 ${st.data.k0}  ·  🔴 ${st.data.k1}  (first to ${KILLS})`, `You: ${pl?.score ?? 0} kills · ${pl?.team === 0 ? 'Blue' : 'Red'} team · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`];
    },
  };
}

export const fpsSim = shooterSim('fps', 'first');
export const tpsSim = shooterSim('tps', 'third');

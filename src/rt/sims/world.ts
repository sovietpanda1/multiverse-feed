// Real-time "world" genres on the shared core: Sport (3v3 football), RTS (two commanders),
// Tycoon (shared market plaza, live competition), Simulation (co-op colony), Sandbox (co-op build).
import {
  arenaMap, avatarOf, damage, dist, freeSpot, joinHuman, move, nearestEnt, newState, pressedA2, rand, say, separate, spawn, steer,
  sweep, type Ent, type Player, type RtMap, type RtSim, type RtState,
} from '../core';
import { botInput, botPlayers, heroAvatar, n } from './action';

const fieldMap = (w: number, h: number): RtMap => {
  const solid = new Array<number>(w * h).fill(0);
  for (let x = 0; x < w; x++) (solid[x] = 1), (solid[(h - 1) * w + x] = 1);
  for (let y = 0; y < h; y++) (solid[y * w] = 1), (solid[y * w + w - 1] = 1);
  return { w, h, solid, kind: 'field' };
};

// ================================================================ Sport — 3v3 football
const GOAL_LO = 4.2;
const GOAL_HI = 7.8;
export const sportSim: RtSim = {
  genre: 'sport', camera: 'topdown', maxHumans: 6, seats: 6, usesJoystick: true,
  create(spec, seed, humans) {
    const st = newState('sport', seed, fieldMap(22, 12), Math.max(90, spec.objective.timeLimitSec));
    // open the goal mouths in the end walls
    for (let y = Math.floor(GOAL_LO); y <= Math.floor(GOAL_HI); y++) ((st.map.solid[y * 22] = 0), (st.map.solid[y * 22 + 21] = 0));
    st.data.g0 = 0;
    st.data.g1 = 0;
    st.data.target = 3;
    st.data.ball = spawn(st, { kind: 'ball', look: 'ball', x: 11, y: 6, r: 0.22 }).id;
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => mkSport(st, pl, i));
    kickoff(st);
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => mkSport(st, pl, st.players.length - 1), this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    const ball = st.ents.find((e) => e.id === st.data.ball)!;
    for (const pl of st.players) {
      const a = avatarOf(st, pl)!;
      if (pl.bot) {
        const goalX = pl.team === 0 ? 21.5 : 0.5;
        const behind = { x: ball.x + (pl.team === 0 ? -0.6 : 0.6), y: ball.y } as Ent;
        const near = dist(a, ball) < 0.8;
        const mates = st.players.filter((o) => o.team === pl.team).map((o) => avatarOf(st, o)!);
        const ownGoalX = pl.team === 0 ? 1.6 : 20.4;
        const keeper = mates.sort((p, q) => Math.abs(p.x - ownGoalX) - Math.abs(q.x - ownGoalX))[0] === a;
        const field = mates.filter((m) => m !== mates[0]);
        const chaser = field.sort((p, q) => dist(p, ball) - dist(q, ball))[0] === a;
        if (keeper && !chaser) botInput(st, pl, a, { x: ownGoalX, y: Math.max(GOAL_LO + 0.4, Math.min(GOAL_HI - 0.4, ball.y)) } as Ent);
        else if (chaser) botInput(st, pl, a, near ? ({ x: goalX, y: 6 } as Ent) : behind);
        else botInput(st, pl, a, { x: pl.team === 0 ? 8 : 14, y: 3 + (pl.data.lane ?? 0) * 6 } as Ent);
        pl.input.a2 = near && Math.abs(a.x - goalX) < 9;
      }
      steer(a, pl.input, a.speed, dt);
      // dribble: touching the ball nudges it ahead; a2 = shot toward where you face
      if (dist(a, ball) < a.r + ball.r + 0.12) {
        const shoot = pressedA2(pl);
        const power = shoot ? n(pl.p, 'shotPower', 700) / 95 : Math.hypot(a.vx, a.vy) * 1.1;
        const spread = shoot ? (rand(st) - 0.5) * (1 - n(pl.p, 'accuracy', 0.6)) * 0.6 : 0;
        const ang = a.yaw + spread;
        ball.vx = Math.sin(ang) * power;
        ball.vy = Math.cos(ang) * power;
        if (shoot) st.events.push({ type: 'anim', id: a.id, anim: 'attack' }, { type: 'fx', tier: 'small', sound: 'kick', x: ball.x, y: ball.y });
      } else pressedA2(pl);
    }
    // ball physics: friction, wall bounces, goals
    ball.vx *= 1 - Math.min(1, dt * 0.9);
    ball.vy *= 1 - Math.min(1, dt * 0.9);
    const nx = ball.x + ball.vx * dt;
    const ny = ball.y + ball.vy * dt;
    const inMouth = ny > GOAL_LO && ny < GOAL_HI;
    if (nx < 0.6 && inMouth) return goal(st, 1);
    if (nx > 21.4 && inMouth) return goal(st, 0);
    if ((nx < 1.2 || nx > 20.8) && !inMouth) ball.vx *= -0.7;
    else ball.x = nx;
    if (ny < 1.2 || ny > 10.8) ball.vy *= -0.7;
    else ball.y = ny;
    for (const pl of st.players) move(st, avatarOf(st, pl)!, dt);
    separate(st);
    if (st.data.g0 >= st.data.target || st.data.g1 >= st.data.target || st.t >= st.timeLimit) {
      const w = st.data.g0 === st.data.g1 ? -1 : st.data.g0 > st.data.g1 ? 0 : 1;
      st.result = { won: st.players.filter((x) => !x.bot && x.team === w).map((x) => x.id), text: w < 0 ? `Draw ${st.data.g0}–${st.data.g1}` : `${w === 0 ? 'Blue' : 'Red'} wins ${st.data.g0}–${st.data.g1}!` };
    }
  },
  buttons: () => [{ id: 'a2', label: '⚽ Shoot', enabled: true }],
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [`🔵 ${st.data.g0} – ${st.data.g1} 🔴  · first to ${st.data.target} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `You play for ${pl?.team === 0 ? 'Blue →' : '← Red'} · goals ${pl?.score ?? 0}`];
  },
};

function mkSport(st: RtState, pl: Player, i: number): void {
  pl.team = i % 2;
  pl.data.lane = Math.floor(i / 2) % 2;
  const e = heroAvatar(st, pl, i, { x: 11, y: 6 }, 100, (n(pl.p, 'shotPower', 700) / 700) * 4.2 + 1, 0);
  e.look = pl.team === 0 ? 'fighter' : 'skel_warrior';
}

function kickoff(st: RtState): void {
  const ball = st.ents.find((e) => e.id === st.data.ball)!;
  Object.assign(ball, { x: 11, y: 6, vx: 0, vy: 0 });
  st.players.forEach((pl, i) => {
    const a = avatarOf(st, pl)!;
    const k = Math.floor(i / 2);
    Object.assign(a, { x: pl.team === 0 ? 7 - k * 2 : 15 + k * 2, y: 3 + k * 3, vx: 0, vy: 0, yaw: pl.team === 0 ? Math.PI / 2 : -Math.PI / 2 });
  });
}

function goal(st: RtState, team: number): void {
  st.data[`g${team}`]++;
  const ball = st.ents.find((e) => e.id === st.data.ball)!;
  const scorer = st.players.filter((p) => p.team === team).map((p) => ({ p, d: dist(avatarOf(st, p)!, ball) })).sort((a, b) => a.d - b.d)[0]?.p;
  if (scorer) scorer.score++;
  st.events.push({ type: 'fx', tier: 'large', sound: 'goal', x: ball.x, y: ball.y, color: team === 0 ? '#8ecae6' : '#ff6b6b' }, { type: 'banner', text: `GOAL! ${scorer?.name ?? ''}` });
  for (const pl of st.players) if (pl.team === team) st.events.push({ type: 'anim', id: pl.ent, anim: 'cheer' });
  kickoff(st);
}

// ================================================================ RTS — two commanders
const UNIT = [
  { name: 'Scout', look: 'skel_rogue' as const, hp: 0.6, dmg: 0.7, spd: 1.6, cost: 10, range: 0.9 },
  { name: 'Soldier', look: 'skel_warrior' as const, hp: 1.0, dmg: 1.0, spd: 1.0, cost: 22, range: 0.9 },
  { name: 'Archer', look: 'skel_mage' as const, hp: 0.8, dmg: 0.8, spd: 0.9, cost: 30, range: 3.5 },
];
export const rtsSim: RtSim = {
  genre: 'rts', camera: 'overview', maxHumans: 2, seats: 2, usesJoystick: false,
  create(spec, seed, humans) {
    const st = newState('rts', seed, { w: 1, h: 1, solid: [], kind: 'field' }, Math.max(150, spec.objective.timeLimitSec));
    st.map = arenaMap(16, 22, () => rand(st), 10, 'field');
    for (const h of humans) this.join(st, h);
    while (st.players.length < 2) st.players.push({ id: `bot-${st.players.length}`, name: 'Warlord (bot)', bot: true, connected: true, ent: -1, team: st.players.length, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: {}, data: {} });
    st.players.forEach((pl, i) => {
      pl.team = i;
      pl.data.res = n(pl.p, 'startResources', 60);
      const base = spawn(st, { kind: 'building', look: 'building', name: `${pl.name}'s keep`, team: i, owner: pl.id, x: 8, y: i === 0 ? 19.5 : 2.5, hp: n(pl.p, 'baseHp', 600), r: 1.1, scale: 1.6 });
      pl.data.base = base.id;
    });
    return st;
  },
  join(st, p) {
    const bot = st.players.find((x) => x.bot);
    if (bot) Object.assign(bot, { id: p.id, name: p.name, bot: false, connected: true, p: p.p });
    else if (st.players.length < 2) st.players.push({ id: p.id, name: p.name, bot: false, connected: true, ent: -1, team: st.players.length, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: p.p, data: {} });
  },
  command(st, id, cmd) {
    const pl = st.players.find((p) => p.id === id);
    const k = ['train0', 'train1', 'train2'].indexOf(cmd);
    if (!pl || k < 0) return;
    const u = UNIT[k];
    const cost = Math.round(u.cost * n(pl.p, 'unitCost', 1));
    const mine = st.ents.filter((e) => e.kind === 'unit' && e.team === pl.team && !e.dead).length;
    if (pl.data.res < cost || mine >= n(pl.p, 'unitCap', 12)) return;
    pl.data.res -= cost;
    const base = st.ents.find((e) => e.id === pl.data.base)!;
    const hp = n(pl.p, 'unitHp', 80) * u.hp;
    spawn(st, { kind: 'unit', look: u.look, name: u.name, team: pl.team, owner: pl.id, x: base.x + (rand(st) - 0.5) * 2, y: base.y + (pl.team === 0 ? -1.6 : 1.6), hp, maxHp: hp, dmg: n(pl.p, 'unitDamage', 14) * u.dmg, speed: (n(pl.p, 'unitSpeed', 50) / 50) * 1.6 * u.spd, r: 0.3, tag: k, scale: pl.team === 0 ? 0.95 : 0.95 });
    st.events.push({ type: 'fx', tier: 'small', sound: 'build', x: base.x, y: base.y });
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    for (const pl of st.players) {
      pl.data.res += n(pl.p, 'gatherRate', 1.6) * dt * 2;
      if (pl.bot) {
        pl.data.ai = (pl.data.ai ?? 0) + dt;
        if (pl.data.ai > 2.2) ((pl.data.ai = 0), this.command!(st, pl.id, `train${Math.floor(rand(st) * 3)}`));
      }
    }
    for (const u of st.ents) {
      if (u.kind !== 'unit' || u.dead) continue;
      const foe = nearestEnt(st, u, (e) => (e.kind === 'unit' || e.kind === 'building') && e.team !== u.team, 5);
      const enemyBase = st.ents.find((e) => e.kind === 'building' && e.team !== u.team)!;
      const goal = foe ?? enemyBase;
      const d = dist(u, goal);
      const reach = UNIT[u.tag].range + goal.r;
      if (d > reach) {
        u.vx = ((goal.x - u.x) / d) * u.speed;
        u.vy = ((goal.y - u.y) / d) * u.speed;
      } else {
        u.vx = u.vy = 0;
        u.yaw = Math.atan2(goal.x - u.x, goal.y - u.y);
        u.cd -= dt;
        if (u.cd <= 0) {
          u.cd = 1;
          st.events.push({ type: 'anim', id: u.id, anim: u.tag === 2 ? 'cast' : 'attack' });
          if (damage(st, goal, u.dmg) && goal.kind === 'unit') st.players.find((p) => p.team === u.team)!.score++;
        }
      }
      move(st, u, dt);
    }
    separate(st);
    st.ents = st.ents.filter((e) => !(e.dead && e.kind === 'unit' && (e.t += dt) > 2.5));
    const fallen = st.ents.find((e) => e.kind === 'building' && e.dead);
    if (fallen) {
      const w = 1 - fallen.team;
      st.result = { won: st.players.filter((p) => !p.bot && p.team === w).map((p) => p.id), text: `${st.players[w].name} razes the enemy keep!` };
      st.events.push({ type: 'fx', tier: 'large', sound: 'explosion', x: fallen.x, y: fallen.y });
    } else if (st.t >= st.timeLimit) {
      const hp = st.players.map((p) => st.ents.find((e) => e.id === p.data.base)!.hp / st.ents.find((e) => e.id === p.data.base)!.maxHp);
      const w = hp[0] === hp[1] ? -1 : hp[0] > hp[1] ? 0 : 1;
      st.result = { won: st.players.filter((p) => !p.bot && p.team === w).map((p) => p.id), text: w < 0 ? 'Stalemate.' : `${st.players[w].name} holds the field.` };
    }
  },
  buttons: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return UNIT.map((u, k) => {
      const cost = Math.round(u.cost * n(pl?.p ?? {}, 'unitCost', 1));
      return { id: `train${k}`, label: `${['🗡', '⚔', '🏹'][k]} ${u.name} ${cost}`, enabled: (pl?.data.res ?? 0) >= cost };
    });
  },
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    const mine = st.ents.filter((e) => e.kind === 'unit' && e.team === pl?.team && !e.dead).length;
    const bases = st.players.map((p) => st.ents.find((e) => e.id === p.data.base));
    return [`💰 ${Math.floor(pl?.data.res ?? 0)} · units ${mine}/${n(pl?.p ?? {}, 'unitCap', 12)} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `Keeps: ${bases.map((b) => `${Math.max(0, Math.round(b!.hp))}`).join(' vs ')} · you defend the ${pl?.team === 0 ? 'south' : 'north'}`];
  },
};

// ================================================================ Tycoon — shared plaza, live race
const STATION_RATE = [1.0, 0.6, 0.35, 0.2];
const STATION_VALUE = [1, 2.5, 6, 15];
const STATION_COST = [15, 30, 90, 240];
export const tycoonSim: RtSim = {
  genre: 'tycoon', camera: 'topdown', maxHumans: 4, seats: 4, usesJoystick: true,
  create(spec, seed, humans) {
    const st = newState('tycoon', seed, fieldMap(18, 18), Math.max(90, spec.objective.timeLimitSec));
    // live plaza: walking replaces clicking, so the money race is scaled to ~90 s of play
    st.data.target = Math.round((spec.objective.target * 0.3) / 50) * 50;
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => mkShop(st, pl, i));
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => mkShop(st, pl, st.players.length - 1), this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    for (const pl of st.players) {
      const a = avatarOf(st, pl)!;
      const mine = st.ents.filter((e) => e.kind === 'building' && e.owner === pl.id);
      for (const b of mine) if (b.tag > 0) b.hp = Math.min(n(pl.p, 'storageCap', 120) * (1 + 0.5 * (b.tag - 1)), b.hp + STATION_RATE[b.t] * n(pl.p, 'productionRate', 1) * (1 + 0.75 * (b.tag - 1)) * dt);
      if (pl.bot) {
        // walk to the fullest station (or the cheapest affordable upgrade)
        const best = mine.filter((b) => b.tag > 0).sort((p, q) => q.hp * STATION_VALUE[q.t] - p.hp * STATION_VALUE[p.t])[0];
        const up = mine.find((b) => (pl.data.money ?? 0) >= upCost(pl, b) * 1.3);
        botInput(st, pl, a, (up ?? best) as Ent);
        pl.input.a2 = !!up && dist(a, up) < 1.6;
        pl.input.a1 = false;
      }
      steer(a, pl.input, a.speed, dt);
      move(st, a, dt);
      const near = mine.find((b) => dist(a, b) < 1.6);
      if (near && near.tag > 0 && near.hp >= 1) {
        const units = Math.floor(near.hp);
        near.hp -= units;
        const v = units * STATION_VALUE[near.t] * n(pl.p, 'salePrice', 1);
        pl.data.money = (pl.data.money ?? 0) + v;
        pl.data.earned = (pl.data.earned ?? 0) + v;
        st.events.push({ type: 'dmg', id: near.id, amount: -Math.round(v), crit: false }, { type: 'fx', tier: 'small', sound: 'coin', x: near.x, y: near.y, color: '#ffd166' });
      }
      if (pressedA2(pl) && near) {
        const cost = upCost(pl, near);
        if ((pl.data.money ?? 0) >= cost) {
          pl.data.money -= cost;
          near.tag++;
          near.scale = 1 + near.tag * 0.12;
          st.events.push({ type: 'fx', tier: 'medium', sound: near.tag === 1 ? 'levelup' : 'build', x: near.x, y: near.y }, { type: 'anim', id: a.id, anim: 'use' });
        }
      }
      pl.score = Math.floor(pl.data.earned ?? 0); // revenue, so investing never lowers your score
    }
    separate(st);
    const top = [...st.players].sort((p, q) => q.score - p.score)[0];
    if (top.score >= st.data.target || st.t >= st.timeLimit) st.result = { won: top.bot ? [] : [top.id], text: `${top.name} builds the richest empire (${top.score}).` };
  },
  buttons: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    const a = pl && avatarOf(st, pl);
    const near = a && st.ents.find((e) => e.kind === 'building' && e.owner === id && dist(a, e) < 1.6);
    return [{ id: 'a2', label: near ? `${near.tag === 0 ? '🔓 Unlock' : '⬆ Upgrade'} ${upCost(pl!, near)}` : '⬆ (stand at a station)', enabled: !!near && (pl!.data.money ?? 0) >= upCost(pl!, near) }];
  },
  hud: (st, id) => {
    const board = [...st.players].sort((p, q) => q.score - p.score).map((p, i) => `${i + 1}.${p.id === id ? '★' : ''}${p.name.slice(0, 8)} ${p.score}`);
    const me = st.players.find((p) => p.id === id);
    return [`💰 ${Math.floor(me?.data.money ?? 0)} cash · revenue goal ${st.data.target} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, board.join('  ')];
  },
};
const upCost = (pl: Player, b: Ent) => Math.round(STATION_COST[b.t] * n(pl.p, 'upgradeCost', 1) * Math.pow(1.7, b.tag));

function mkShop(st: RtState, pl: Player, i: number): void {
  const cx = i % 2 === 0 ? 4.5 : 13.5;
  const cy = i < 2 ? 4.5 : 13.5;
  heroAvatar(st, pl, i, { x: cx, y: cy }, 100, (n(pl.p, 'workerSpeed', 1.2) || 1.2) * 2.6, 0);
  pl.data.money = n(pl.p, 'startCapital', 40);
  [[-2, -2], [2, -2], [-2, 2], [2, 2]].forEach(([dx, dy], k) =>
    spawn(st, { kind: 'building', look: 'building', name: `Station ${k + 1}`, owner: pl.id, team: i, x: cx + dx, y: cy + dy, hp: 0, maxHp: 1, r: 0.6, t: k, tag: k === 0 ? 1 : 0, scale: k === 0 ? 1.12 : 1 }),
  );
}

// ================================================================ Simulation — co-op colony
const JOBS = ['🌾 Food', '⚡ Energy', '🎵 Morale', '🏗 Build'];
export const simulationSim: RtSim = {
  genre: 'simulation', camera: 'topdown', maxHumans: 4, seats: 4, usesJoystick: true,
  create(spec, seed, humans) {
    const st = newState('simulation', seed, fieldMap(18, 18), Math.max(120, spec.objective.timeLimitSec));
    st.arr.need = [70, 70, 70];
    st.arr.jobs = [3, 2, 0, 1];
    st.data.pop = 6;
    st.data.idle = 0;
    st.data.build = 0;
    st.data.decay = spec.tuning.decay ?? 1.6;
    [[5, 5], [13, 5], [5, 13], [13, 13]].forEach(([x, y], k) => spawn(st, { kind: 'building', look: 'building', name: JOBS[k], x, y, hp: 1, r: 0.9, t: k, scale: 1.3 }));
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => heroAvatar(st, pl, i, freeSpot(st, { x: 9, y: 9 }), 100, 3.4, 0));
    syncColonists(st);
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => heroAvatar(st, pl, st.players.length - 1, freeSpot(st, { x: 9, y: 9 }), 100, 3.4, 0), this.seats);
  },
  command(st, _id, cmd, arg) {
    const j = arg ?? 0;
    if (!Number.isInteger(j) || j < 0 || j > 3) return;
    if (cmd === 'plus' && st.data.idle > 0) (st.arr.jobs[j]++, st.data.idle--);
    if (cmd === 'minus' && st.arr.jobs[j] > 0) (st.arr.jobs[j]--, st.data.idle++);
    syncColonists(st);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    const p0 = st.players.find((p) => !p.bot)?.p ?? {};
    if (!st.players.some((p) => !p.bot)) {
      st.data.mgr = (st.data.mgr ?? 0) + dt;
      if (st.data.mgr > 2) {
        st.data.mgr = 0;
        const low = [0, 1, 2].sort((a, b) => st.arr.need[a] - st.arr.need[b])[0];
        if (st.data.idle > 0) this.command!(st, '', 'plus', st.arr.need[low] < 50 ? low : 3);
        else if (st.arr.need[low] > 80 && st.arr.jobs[low] > 1) (this.command!(st, '', 'minus', low), this.command!(st, '', 'plus', 3));
      }
    }
    const eff = n(p0, 'workerEfficiency', 1.2);
    const decay = st.data.decay * (1 - n(p0, 'decayResistance', 0.2)) * (0.4 + st.data.pop * 0.12);
    const cap = n(p0, 'storage', 150);
    for (let i = 0; i < 3; i++) st.arr.need[i] = Math.max(0, Math.min(cap, st.arr.need[i] + (st.arr.jobs[i] * 1.2 * eff - decay * (i === 2 ? 0.6 : 1)) * dt));
    // players standing at a building "rally" it: +50 % output there (co-op presence matters)
    for (const pl of st.players) {
      const a = avatarOf(st, pl)!;
      if (pl.bot) {
        const low = st.arr.need.indexOf(Math.min(...st.arr.need));
        botInput(st, pl, a, st.ents.find((e) => e.kind === 'building' && e.t === low));
        pl.input.a1 = false;
      }
      steer(a, pl.input, a.speed, dt);
      move(st, a, dt);
      const b = st.ents.find((e) => e.kind === 'building' && dist(e, a) < 1.8);
      if (b) {
        if (b.t < 3) st.arr.need[b.t] = Math.min(cap, st.arr.need[b.t] + 0.6 * eff * dt);
        else st.data.build += 0.25 * dt;
        pl.score += dt;
      }
    }
    st.data.build += st.arr.jobs[3] * 0.22 * n(p0, 'buildSpeed', 1.2) * dt;
    if (st.arr.need.every((v) => v > cap * 0.4)) {
      st.data.growth = (st.data.growth ?? 0) + 0.12 * n(p0, 'growthRate', 1) * dt;
      if (st.data.growth >= 1) ((st.data.growth = 0), st.data.pop++, st.data.idle++, syncColonists(st), say(st, '+1 colonist', '#80ed99'));
    }
    if (st.arr.need[0] <= 0 || st.arr.need[1] <= 0) {
      st.data.starve = (st.data.starve ?? 0) + dt;
      if (st.data.starve > 3) {
        st.data.starve = 0;
        st.data.pop--;
        if (st.data.idle > 0) st.data.idle--;
        else for (let j = 3; j >= 0; j--) if (st.arr.jobs[j] > 0) { st.arr.jobs[j]--; break; }
        syncColonists(st);
        say(st, '−1 colonist', '#ff6b6b');
      }
    }
    // colonists walk between their building and the plaza
    for (const c of st.ents) {
      if (c.kind !== 'unit' || c.dead) continue;
      const b = st.ents.find((e) => e.kind === 'building' && e.t === c.tag)!;
      const goal = c.t > 0 ? b : ({ x: 9, y: 9 } as Ent);
      const d = dist(c, goal);
      if (d < 0.8) c.t = c.t > 0 ? 0 : 1;
      else ((c.vx = ((goal.x - c.x) / d) * c.speed), (c.vy = ((goal.y - c.y) / d) * c.speed));
      move(st, c, dt);
    }
    separate(st);
    if (st.data.build >= 100) st.result = { won: st.players.filter((p) => !p.bot).map((p) => p.id), text: 'The colony completes its great work!' };
    else if (st.data.pop <= 0 || st.t >= st.timeLimit) st.result = { won: [], text: st.data.pop <= 0 ? 'The colony has perished.' : 'Time ran out.' };
  },
  buttons: (st) => JOBS.flatMap((j, k) => [
    { id: `minus:${k}`, label: `− ${j.split(' ')[0]}`, enabled: st.arr.jobs[k] > 0 },
    { id: `plus:${k}`, label: `+ ${j} ${st.arr.jobs[k]}`, enabled: st.data.idle > 0 },
  ]),
  hud: (st) => [
    `👥 ${st.data.pop} (idle ${st.data.idle}) · 🏗 ${Math.floor(st.data.build)}% · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`,
    `🌾 ${Math.floor(st.arr.need[0])}  ⚡ ${Math.floor(st.arr.need[1])}  🎵 ${Math.floor(st.arr.need[2])}  · stand at a building to rally it`,
  ],
};

function syncColonists(st: RtState): void {
  const want: number[] = [...st.arr.jobs];
  const cols = st.ents.filter((e) => e.kind === 'unit' && !e.dead);
  for (const c of cols) {
    if (want[c.tag] > 0) want[c.tag]--;
    else c.dead = true;
  }
  st.ents = st.ents.filter((e) => !(e.kind === 'unit' && e.dead));
  want.forEach((k, job) => {
    for (let i = 0; i < k; i++) spawn(st, { kind: 'unit', look: (['cleric', 'fighter', 'rogue', 'wizard'] as const)[job], name: 'colonist', x: 9 + (rand(st) - 0.5) * 2, y: 9 + (rand(st) - 0.5) * 2, speed: 1.8, r: 0.25, tag: job, t: 1, scale: 0.7 });
  });
}

// ================================================================ Sandbox — co-op blueprint build
export const sandboxSim: RtSim = {
  genre: 'sandbox', camera: 'topdown', maxHumans: 4, seats: 4, usesJoystick: true,
  create(spec, seed, humans) {
    const st = newState('sandbox', seed, fieldMap(16, 16), Math.max(90, spec.objective.timeLimitSec + 20));
    const W = 16;
    st.arr.cells = new Array(W * W).fill(-1);
    st.arr.bp = new Array(W * W).fill(-1);
    // a symmetric blueprint "building" in the middle of the plot
    let placed = 0;
    const need = (spec.tuning.blueprint ?? 12) + 8;
    while (placed < need) {
      const x = 5 + Math.floor(rand(st) * 3);
      const y = 5 + Math.floor(rand(st) * 6);
      const t = y > 8 ? 0 : y > 6 ? 1 : Math.floor(rand(st) * 3);
      for (const xx of [x, 15 - x]) if (st.arr.bp[y * W + xx] < 0 && placed < need) (st.arr.bp[y * W + xx] = t), placed++;
    }
    st.data.need = placed;
    // resource nodes
    for (let k = 0; k < 6; k++) {
      const s = freeSpot(st);
      spawn(st, { kind: 'prop', look: k % 2 ? 'barrel' : 'crate', x: k % 2 ? 2.5 : 13.5, y: 2.5 + (k >> 1) * 5.5 + (s.x > 0 ? 0 : 0), r: 0.45, tag: k % 2, hp: 20, maxHp: 20 });
    }
    for (const h of humans) this.join(st, h);
    botPlayers(st, this.seats, (pl, i) => mkBuilder(st, pl, i));
    return st;
  },
  join(st, p) {
    joinHuman(st, p, (pl) => mkBuilder(st, pl, st.players.length - 1), this.seats);
  },
  tick(st, dt) {
    if (st.result) return;
    st.t += dt;
    const W = 16;
    for (const pl of st.players) {
      const a = avatarOf(st, pl)!;
      if (pl.bot) {
        // gather when empty, else walk to the nearest unfinished blueprint cell
        const mat = (pl.data.m0 ?? 0) + (pl.data.m1 ?? 0);
        const todo = st.arr.bp.map((t, i) => ({ t, i })).filter((c) => c.t >= 0 && st.arr.cells[c.i] !== c.t).sort((p, q) => Math.hypot((p.i % W) + 0.5 - a.x, Math.floor(p.i / W) + 0.5 - a.y) - Math.hypot((q.i % W) + 0.5 - a.x, Math.floor(q.i / W) + 0.5 - a.y))[0];
        if (mat < 3 || !todo) botInput(st, pl, a, nearestEnt(st, a, (e) => e.kind === 'prop' && e.hp >= 1));
        else {
          pl.data.sel = todo.t;
          pl.data.goal = todo.i;
          botInput(st, pl, a, { x: (todo.i % W) + 0.5, y: Math.floor(todo.i / W) + 0.5 } as Ent);
          pl.input.a1 = false;
        }
        pl.input.a2 = false;
      }
      steer(a, pl.input, a.speed, dt);
      move(st, a, dt);
      if (pressedA2(pl)) pl.data.sel = ((pl.data.sel ?? 0) + 1) % 3;
      pl.data.cool = Math.max(0, (pl.data.cool ?? 0) - dt);
      // gather from nodes by touching them
      const node = st.ents.find((e) => e.kind === 'prop' && dist(e, a) < a.r + e.r + 0.25 && e.hp >= 1);
      if (node && pl.data.cool <= 0) {
        const amt = n(pl.p, 'gatherPerTap', 2) * (rand(st) < n(pl.p, 'bonusChance', 0.1) ? 2 : 1);
        node.hp -= amt;
        pl.data[`m${node.tag}`] = (pl.data[`m${node.tag}`] ?? 0) + amt;
        pl.data.cool = 0.45;
        st.events.push({ type: 'anim', id: a.id, anim: 'attack' }, { type: 'fx', tier: 'small', sound: 'pickup', x: node.x, y: node.y });
      }
      for (const nd of st.ents) if (nd.kind === 'prop') nd.hp = Math.min(nd.maxHp, nd.hp + n(pl.p, 'regenRate', 0.6) * dt * 0.25);
      // a1: place the selected block in the cell you face (bots: their target cell when adjacent)
      const botCell = pl.bot ? pl.data.goal ?? -1 : -1;
      const botNear = botCell >= 0 && Math.hypot((botCell % W) + 0.5 - a.x, Math.floor(botCell / W) + 0.5 - a.y) < 1.5;
      if ((pl.input.a1 || botNear) && pl.data.cool <= 0) {
        const fx = botNear ? botCell % W : Math.floor(a.x + Math.sin(a.yaw) * 0.9);
        const fy = botNear ? Math.floor(botCell / W) : Math.floor(a.y + Math.cos(a.yaw) * 0.9);
        const i = fy * W + fx;
        const t = pl.data.sel ?? 0;
        const matKey = `m${t % 2}`;
        const cost = Math.max(1, Math.round([2, 3, 5][t] * n(pl.p, 'blockCost', 1)));
        if (fx > 0 && fy > 0 && fx < W - 1 && fy < W - 1 && st.arr.cells[i] < 0 && (pl.data[matKey] ?? 0) >= cost) {
          pl.data[matKey] -= cost;
          st.arr.cells[i] = t;
          st.map.solid[i] = 1;
          pl.data.cool = 0.3;
          if (st.arr.bp[i] === t) pl.score++;
          st.events.push({ type: 'anim', id: a.id, anim: 'use' }, { type: 'fx', tier: st.arr.bp[i] === t ? 'medium' : 'small', sound: st.arr.bp[i] === t ? 'match' : 'build', x: fx + 0.5, y: fy + 0.5 });
        }
      }
    }
    separate(st);
    const done = st.arr.bp.filter((t, i) => t >= 0 && st.arr.cells[i] === t).length;
    st.data.done = done;
    if (done >= st.data.need) st.result = { won: st.players.filter((p) => !p.bot).map((p) => p.id), text: 'Blueprint complete — what a build!' };
    else if (st.t >= st.timeLimit) st.result = { won: [], text: `Built ${done}/${st.data.need}.` };
  },
  buttons: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    const s = pl?.data.sel ?? 0;
    return [{ id: 'a1', label: `🧱 Place ${['Stone', 'Wood', 'Banner'][s]}`, enabled: true }, { id: 'a2', label: '🔄 Block', enabled: true }];
  },
  hud: (st, id) => {
    const pl = st.players.find((p) => p.id === id);
    return [`Blueprint ${st.data.done ?? 0}/${st.data.need} · ⏱ ${Math.max(0, st.timeLimit - st.t).toFixed(0)}s`, `🪨 ${Math.floor(pl?.data.m0 ?? 0)}  🪵 ${Math.floor(pl?.data.m1 ?? 0)} · touch crates/barrels to gather`];
  },
};

function mkBuilder(st: RtState, pl: Player, i: number): void {
  heroAvatar(st, pl, i, freeSpot(st, { x: 8, y: 13 }), 100, 3.4, 0);
  pl.data.m0 = n(pl.p, 'startInventory', 8);
  pl.data.m1 = n(pl.p, 'startInventory', 8);
}
void sweep;

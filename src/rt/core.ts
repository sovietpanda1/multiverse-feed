// ============================================================================
// Real-time multiplayer core shared by the action genres.
//   • pure, deterministic, serializable state (rng state lives in the state)
//   • continuous movement: analog input, circle-vs-grid collision with wall sliding,
//     yaw follows the actual velocity (characters face exactly where they move)
//   • the same code runs authoritative on the server and locally offline
// Units: 1 cell = 1 unit (rendered as 4 m); speeds in cells/second.
// ============================================================================
import type { GenreId } from '../genres/params';
import type { GameSpec } from '../z/schema';

export type Look =
  | 'fighter' | 'rogue' | 'wizard' | 'cleric'
  | 'skel_minion' | 'skel_warrior' | 'skel_rogue' | 'skel_mage'
  | 'bolt' | 'arrow' | 'potion' | 'crate' | 'chest' | 'ball' | 'barrel' | 'column' | 'block' | 'building' | 'gem';

export interface Ent {
  id: number;
  kind: 'avatar' | 'mob' | 'proj' | 'pickup' | 'prop' | 'unit' | 'building' | 'ball';
  look: Look;
  name: string;
  team: number;
  owner: string; // player id for avatars / projectiles
  /** Genesis archetype index (generated games) — what this entity IS in the game's rules */
  arch?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  yaw: number;
  r: number;
  hp: number;
  maxHp: number;
  speed: number;
  dmg: number;
  cd: number; // attack cooldown timer
  t: number; // generic timer (lifetime, respawn…)
  scale: number;
  tag: number; // sim-specific small int (tier, type, carried…)
  dead: boolean;
}

export interface PlayerInput {
  mx: number; // movement vector (screen/world space, |m| ≤ 1)
  my: number;
  a1: boolean; // primary action held
  a2: boolean; // secondary action (edge-triggered by the sim)
  /** look/aim yaw (first/third-person: the camera direction; strafing keeps it) */
  aim?: number;
}

/** untrusted input (network) → a clean PlayerInput on that player */
export function applyInput(st: RtState, playerId: string, raw: unknown): void {
  const pl = st.players.find((p) => p.id === playerId);
  if (!pl || pl.bot || typeof raw !== 'object' || !raw) return;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  let mx = Math.max(-1, Math.min(1, num(r.mx)));
  let my = Math.max(-1, Math.min(1, num(r.my)));
  const l = Math.hypot(mx, my);
  if (l > 1) (mx /= l), (my /= l);
  const aim = typeof r.aim === 'number' && Number.isFinite(r.aim) ? ((r.aim % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) : undefined;
  pl.input = { mx, my, a1: r.a1 === true, a2: r.a2 === true, ...(aim === undefined ? {} : { aim }) };
}

export interface Player {
  id: string;
  name: string;
  bot: boolean;
  connected: boolean;
  ent: number; // avatar entity id (-1 for commanders)
  team: number;
  score: number;
  input: PlayerInput;
  prevA2: boolean;
  p: Record<string, number>; // projected local params (X→Y)
  data: Record<string, number>;
}

export interface RtMap {
  w: number;
  h: number;
  solid: number[]; // 1 = wall
  kind: 'dungeon' | 'arena' | 'field' | 'board';
}

export type RtEvent =
  | { type: 'anim'; id: number; anim: 'attack' | 'cast' | 'hit' | 'death' | 'cheer' | 'use' | 'dodge' | 'block' | 'awake' }
  | { type: 'fx'; tier: 'small' | 'medium' | 'large'; sound: string; x: number; y: number; color?: string }
  | { type: 'dmg'; id: number; amount: number; crit: boolean }
  | { type: 'log'; text: string; color: string }
  | { type: 'banner'; text: string };

export interface RtState {
  v: 2;
  genre: GenreId;
  seed: number;
  rs: number;
  t: number;
  timeLimit: number;
  map: RtMap;
  ents: Ent[];
  players: Player[];
  nextId: number;
  result: null | { won: string[]; text: string };
  data: Record<string, number>;
  arr: Record<string, number[]>; // sim-specific arrays (boards, meters…)
  events: RtEvent[];
}

export interface PlayerInit {
  id: string;
  name: string;
  bot: boolean;
  p: Record<string, number>;
}

export interface Button {
  id: string;
  label: string;
  enabled: boolean;
}

export type CameraMode = 'topdown' | 'third' | 'first' | 'overview' | 'board';

export interface RtSim {
  genre: GenreId;
  camera: CameraMode;
  maxHumans: number;
  /** total seats (humans + bots) */
  seats: number;
  usesJoystick: boolean;
  /** client-side prediction of your avatar (default true) */
  predict?: boolean;
  /** release native resources of a state that will never be ticked again (WASM VM games) */
  dispose?(st: RtState): void;
  create(spec: GameSpec, seed: number, humans: PlayerInit[]): RtState;
  join(st: RtState, p: PlayerInit): void;
  tick(st: RtState, dt: number): void;
  command?(st: RtState, playerId: string, cmd: string, arg?: number): void;
  buttons(st: RtState, playerId: string): Button[];
  hud(st: RtState, playerId: string): string[];
}

// ---------------------------------------------------------------- rng
export function rand(st: RtState): number {
  let t = (st.rs = (st.rs + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------- state helpers
export function newState(genre: GenreId, seed: number, map: RtMap, timeLimit: number): RtState {
  return { v: 2, genre, seed, rs: seed >>> 0, t: 0, timeLimit, map, ents: [], players: [], nextId: 1, result: null, data: {}, arr: {}, events: [] };
}

export function spawn(st: RtState, e: Partial<Ent> & Pick<Ent, 'kind' | 'look' | 'x' | 'y'>): Ent {
  const ent: Ent = {
    id: st.nextId++, name: '', team: 0, owner: '', vx: 0, vy: 0, yaw: 0, r: 0.32, hp: 1, maxHp: 1, speed: 3, dmg: 0, cd: 0, t: 0,
    scale: 1, tag: 0, dead: false, ...e,
  } as Ent;
  if (e.maxHp === undefined) ent.maxHp = ent.hp;
  st.ents.push(ent);
  return ent;
}

export const ent = (st: RtState, id: number) => st.ents.find((e) => e.id === id);
export const avatarOf = (st: RtState, p: Player) => (p.ent >= 0 ? ent(st, p.ent) : undefined);
export const say = (st: RtState, text: string, color = '#fff'): void => void st.events.push({ type: 'log', text, color });
export const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** remove dead short-lived entities (projectiles, consumed pickups) */
export function sweep(st: RtState): void {
  st.ents = st.ents.filter((e) => !(e.dead && (e.kind === 'proj' || e.kind === 'pickup') ));
}

// ---------------------------------------------------------------- maps
export const solidAt = (m: RtMap, x: number, y: number) => {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  return cx < 0 || cy < 0 || cx >= m.w || cy >= m.h || m.solid[cy * m.w + cx] === 1;
};

export function arenaMap(w: number, h: number, r: () => number, obstacles: number, kind: RtMap['kind'] = 'arena'): RtMap {
  const solid = new Array<number>(w * h).fill(0);
  for (let x = 0; x < w; x++) (solid[x] = 1), (solid[(h - 1) * w + x] = 1);
  for (let y = 0; y < h; y++) (solid[y * w] = 1), (solid[y * w + w - 1] = 1);
  for (let i = 0; i < obstacles; i++) {
    const x = 2 + Math.floor(r() * (w - 4));
    const y = 2 + Math.floor(r() * (h - 4));
    if (Math.abs(x - w / 2) < 2 && Math.abs(y - h / 2) < 2) continue; // keep the centre open
    solid[y * w + x] = 1;
    if (r() < 0.4 && x + 1 < w - 1) solid[y * w + x + 1] = 1;
  }
  return { w, h, solid, kind };
}

export function freeSpot(st: RtState, near?: { x: number; y: number }, minFromOthers = 0): { x: number; y: number } {
  for (let i = 0; i < 200; i++) {
    const x = near ? near.x + (rand(st) - 0.5) * Math.min(8, 2 + i * 0.1) : 1.5 + rand(st) * (st.map.w - 3);
    const y = near ? near.y + (rand(st) - 0.5) * Math.min(8, 2 + i * 0.1) : 1.5 + rand(st) * (st.map.h - 3);
    if (solidAt(st.map, x, y) || solidAt(st.map, x + 0.35, y) || solidAt(st.map, x - 0.35, y) || solidAt(st.map, x, y + 0.35) || solidAt(st.map, x, y - 0.35)) continue;
    if (minFromOthers && st.ents.some((e) => (e.kind === 'avatar' || e.kind === 'mob') && !e.dead && dist(e, { x, y }) < minFromOthers)) continue;
    return { x, y };
  }
  return { x: st.map.w / 2, y: st.map.h / 2 };
}

// ---------------------------------------------------------------- movement (continuous, wall sliding)
const overlaps = (m: RtMap, x: number, y: number, r: number) =>
  solidAt(m, x - r, y - r) || solidAt(m, x + r, y - r) || solidAt(m, x - r, y + r) || solidAt(m, x + r, y + r);

export function move(st: RtState, e: Ent, dt: number): void {
  const m = st.map;
  const r = e.r;
  const blocked = (x: number, y: number) => overlaps(m, x, y, r);
  if (blocked(e.x, e.y)) {
    // already overlapping a wall (pushed by a crowd, or a block placed on us): ease toward the open cell centre
    const cx = Math.floor(e.x) + 0.5;
    const cy = Math.floor(e.y) + 0.5;
    if (!solidAt(m, e.x, e.y)) {
      e.x += (cx - e.x) * Math.min(1, dt * 8);
      e.y += (cy - e.y) * Math.min(1, dt * 8);
    }
  }
  const nx = e.x + e.vx * dt;
  if (!blocked(nx, e.y)) e.x = nx;
  else e.vx = 0;
  const ny = e.y + e.vy * dt;
  if (!blocked(e.x, ny)) e.y = ny;
  else e.vy = 0;
  const sp = Math.hypot(e.vx, e.vy);
  if (sp > 0.05) e.yaw = Math.atan2(e.vx, e.vy); // face exactly where you go
}

/** player input → velocity, with a radial deadzone and a short acceleration ramp */
export function steer(e: Ent, inp: PlayerInput, speed: number, dt: number): void {
  let mx = inp.mx;
  let my = inp.my;
  const len = Math.hypot(mx, my);
  if (len < 0.12) mx = my = 0;
  else if (len > 1) (mx /= len), (my /= len);
  const k = Math.min(1, dt * 14);
  e.vx += (mx * speed - e.vx) * k;
  e.vy += (my * speed - e.vy) * k;
}

/** bodies push apart (no stacking) */
export function separate(st: RtState): void {
  const bodies = st.ents.filter((e) => !e.dead && (e.kind === 'avatar' || e.kind === 'mob' || e.kind === 'unit'));
  for (let i = 0; i < bodies.length; i++)
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i];
      const b = bodies[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      const min = a.r + b.r;
      if (d >= min || d < 1e-4) continue;
      const push = (min - d) / 2;
      // never push a body into a wall
      const ax = a.x - (dx / d) * push;
      const ay = a.y - (dy / d) * push;
      const bx = b.x + (dx / d) * push;
      const by = b.y + (dy / d) * push;
      if (!overlaps(st.map, ax, ay, a.r)) (a.x = ax), (a.y = ay);
      if (!overlaps(st.map, bx, by, b.r)) (b.x = bx), (b.y = by);
    }
}

/** grid line of sight (bullets, aggro) */
export function los(m: RtMap, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const steps = Math.ceil(dist(a, b) * 3);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (solidAt(m, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
  }
  return true;
}

export function nearestEnt(st: RtState, from: Ent, pred: (e: Ent) => boolean, range = 99): Ent | undefined {
  let best: Ent | undefined;
  let bd = range;
  for (const e of st.ents) {
    if (e === from || e.dead || !pred(e)) continue;
    const d = dist(e, from);
    if (d < bd) (bd = d), (best = e);
  }
  return best;
}

export function fire(st: RtState, from: Ent, tx: number, ty: number, speed: number, dmg: number, look: Look = 'bolt'): Ent {
  const dx = tx - from.x;
  const dy = ty - from.y;
  const d = Math.hypot(dx, dy) || 1;
  from.yaw = Math.atan2(dx, dy);
  return spawn(st, { kind: 'proj', look, x: from.x + (dx / d) * 0.4, y: from.y + (dy / d) * 0.4, vx: (dx / d) * speed, vy: (dy / d) * speed, r: 0.12, dmg, team: from.team, owner: from.owner || String(from.id), t: 1.6 });
}

/** projectiles: travel, stop on walls, hit the first enemy body */
export function projectiles(st: RtState, dt: number, onHit: (target: Ent, p: Ent) => void): void {
  for (const p of st.ents) {
    if (p.kind !== 'proj' || p.dead) continue;
    p.t -= dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.t <= 0 || solidAt(st.map, p.x, p.y)) {
      p.dead = true;
      continue;
    }
    for (const e of st.ents) {
      if (e.dead || e.team === p.team || (e.kind !== 'avatar' && e.kind !== 'mob' && e.kind !== 'unit' && e.kind !== 'building')) continue;
      if (dist(e, p) > e.r + p.r) continue;
      p.dead = true;
      onHit(e, p);
      break;
    }
  }
}

export function damage(st: RtState, target: Ent, amount: number, crit = false): boolean {
  if (target.dead) return false;
  target.hp -= amount;
  st.events.push({ type: 'dmg', id: target.id, amount: Math.round(amount), crit });
  if (target.hp <= 0) {
    target.hp = 0;
    target.dead = true;
    target.vx = target.vy = 0;
    st.events.push({ type: 'anim', id: target.id, anim: 'death' });
    return true;
  }
  st.events.push({ type: 'anim', id: target.id, anim: 'hit' });
  return false;
}

/** class look for an avatar from its strongest projected stat (shared across genres) */
export function lookFor(p: Record<string, number>, i: number): Look {
  const keys = Object.keys(p);
  const pick = (k: string) => p[k] ?? 0;
  const dmg = pick('damage') + pick('attackDamage') + pick('unitDamage') + pick('attack');
  const spd = pick('moveSpeed') + pick('dex');
  void keys;
  return (['fighter', 'rogue', 'wizard', 'cleric'] as Look[])[(Math.floor(dmg + spd) + i) % 4];
}

/** add a human; replaces a bot (keeping its avatar) when the room is full */
export function joinHuman(st: RtState, p: PlayerInit, makeAvatar: (pl: Player) => void, seats: number): Player {
  const bot = st.players.find((x) => x.bot);
  if (bot && st.players.length >= seats) {
    Object.assign(bot, { id: p.id, name: p.name, bot: false, connected: true, p: p.p });
    const a = avatarOf(st, bot);
    if (a) (a.name = p.name), (a.owner = p.id);
    say(st, `${p.name} joined.`, '#80ed99');
    return bot;
  }
  const pl: Player = { id: p.id, name: p.name, bot: p.bot, connected: true, ent: -1, team: 0, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: p.p, data: {} };
  st.players.push(pl);
  makeAvatar(pl);
  if (!p.bot) say(st, `${p.name} joined.`, '#80ed99');
  return pl;
}

export function leaveHuman(st: RtState, id: string): void {
  const pl = st.players.find((x) => x.id === id);
  if (!pl) return;
  pl.bot = true;
  pl.connected = false;
  pl.name = `${pl.name} (bot)`;
}

export function snapshotRt(st: RtState): Omit<RtState, 'events'> {
  const { events: _e, ...rest } = st;
  void _e;
  return rest;
}

/** edge-trigger for the secondary action */
export function pressedA2(pl: Player): boolean {
  const now = pl.input.a2 && !pl.prevA2;
  pl.prevA2 = pl.input.a2;
  return now;
}

// ---------------------------------------------------------------- pathfinding (game-ai skill: path on the coarsest grid)
/**
 * Next waypoint from `from` toward `to` along a 4-way BFS over open cells (maps are ≤ 24×24,
 * so a fresh BFS per call is cheap). Returns the centre of the next cell, or `to` when already
 * in the same cell / unreachable.
 */
export function pathStep(m: RtMap, from: { x: number; y: number }, to: { x: number; y: number }): { x: number; y: number } {
  const fx = Math.floor(from.x);
  const fy = Math.floor(from.y);
  const tx = Math.max(0, Math.min(m.w - 1, Math.floor(to.x)));
  const ty = Math.max(0, Math.min(m.h - 1, Math.floor(to.y)));
  if (fx === tx && fy === ty) return to;
  const W = m.w;
  const dist = new Int16Array(W * m.h).fill(-1);
  const q = [ty * W + tx];
  dist[q[0]] = 0;
  for (let h = 0; h < q.length; h++) {
    const i = q[h];
    const x = i % W;
    const y = (i - x) / W;
    if (x === fx && y === fy) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= m.h) continue;
      const j = ny * W + nx;
      if (dist[j] >= 0 || (m.solid[j] === 1 && !(nx === fx && ny === fy))) continue;
      dist[j] = dist[i] + 1;
      q.push(j);
    }
  }
  let best = -1;
  let bd = dist[fy * W + fx] < 0 ? 1e9 : dist[fy * W + fx];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = fx + dx;
    const ny = fy + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= m.h) continue;
    const v = dist[ny * W + nx];
    if (v >= 0 && v < bd) (bd = v), (best = ny * W + nx);
  }
  if (best < 0) return to;
  return { x: (best % W) + 0.5, y: Math.floor(best / W) + 0.5 };
}

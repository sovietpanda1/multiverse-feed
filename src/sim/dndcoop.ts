// ============================================================================
// D&D co-op simulation — pure, deterministic, serializable.
// The SAME code runs authoritative on the game server (multiplayer rooms) and locally in the
// client (offline / solo). Players send Intents; the sim emits GameEvents (dice, damage,
// animation cues) that clients render. Empty seats are filled by bots, so a party is always 4
// — which is also what 5e encounters are designed for (no solo adaptation needed).
// Rules: SRD 5.1 (CC-BY-4.0) via genres/dnd5e.ts. Threat: BrowserQuest-style hate list.
// ============================================================================
import {
  CLASSES, MINIONS, MONSTERS, SOLDIERS, BOSSES, attackRoll, cantripDice, check, d20, deathSave, maxHp, mod,
  passivePerception, profBonus, roll, sneakDice, spellSlots, weaponMod, attacksPerAction, shortRestHeal,
  type Adv, type ClassId, type DeathState, type Scores,
} from '../genres/dnd5e';
import { DIRS, distances, generateDungeon, isWall, roomAt, stepToward, type Dungeon } from '../genres/dungeon';
import type { RoomDef } from '../z/schema';

// ---------------------------------------------------------------- state
export interface HeroState {
  id: string;
  name: string;
  bot: boolean;
  cls: ClassId;
  sc: Scores;
  level: number;
  prof: number;
  hp: number;
  maxHp: number;
  ac: number;
  x: number;
  y: number;
  dir: number;
  slots: number[];
  uses: Record<string, number>;
  potions: number;
  insp: number;
  hidden: boolean;
  dodging: boolean;
  down: boolean;
  dead: boolean;
  death: DeathState;
  steps: number;
  bonusUsed: boolean;
  guided: number;
  magic: number;
  connected: boolean;
}

export type Tier = 'minion' | 'soldier' | 'elite' | 'boss';
export interface MonState {
  id: number;
  key: string;
  tier: Tier;
  name: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  dir: number;
  hp: number;
  maxHp: number;
  room: number;
  awake: boolean;
  asleep: boolean;
  engaged: boolean;
  surprised: boolean;
  calm: boolean;
  turned: number;
  hate: Record<string, number>;
}

export interface ChestState {
  id: number;
  x: number;
  y: number;
  room: number;
  opened: boolean;
  trapped: boolean;
  found: boolean;
}

export type Ref = { k: 'h'; id: string } | { k: 'm'; id: number };
export type Anim = 'attack' | 'cast' | 'hit' | 'death' | 'block' | 'cheer' | 'use' | 'dodge' | 'awake' | 'heal';
export type GameEvent =
  | { type: 'dice'; who: Ref; nat: number; text: string; ok: boolean }
  | { type: 'dmg'; target: Ref; amount: number; crit: boolean }
  | { type: 'heal'; target: Ref; amount: number }
  | { type: 'anim'; who: Ref; anim: Anim; face?: Ref }
  | { type: 'log'; text: string; color: string }
  | { type: 'fx'; tier: 'small' | 'medium' | 'large'; sound: string; at?: Ref; color?: string }
  | { type: 'banner'; text: string };

export interface CoopState {
  v: 1;
  seed: number;
  rs: number; // rng state (deterministic replay)
  dungeonSeed: number;
  rooms: RoomDef[];
  bossName: string;
  foeNames: [string, string, string];
  partyLevel: number;
  heroes: HeroState[];
  monsters: MonState[];
  chests: ChestState[];
  mode: 'explore' | 'combat';
  order: Ref[];
  turn: number;
  wait: number;
  turnTime: number;
  visited: number[];
  prompt: number; // room awaiting a talk/fight decision, -1 none
  t: number;
  timeLimit: number;
  result: null | 'won' | 'lost';
  gold: number;
  /** per-room clocks (bots follow / aggro scan) */
  clk: { follow: number; aggro: number };
  events: GameEvent[];
}

export interface HeroInit {
  id: string;
  name: string;
  bot: boolean;
  sc: Scores;
  level: number;
  potions: number;
  insp: number;
  cls?: ClassId;
}

export type Intent =
  | { t: 'move'; dir: number }
  | { t: 'act'; id: string; target?: number }
  | { t: 'interact' }
  | { t: 'talk'; yes: boolean }
  | { t: 'end' };

/** Party-of-4 encounter plans (5e assumes ~4 PCs). Keys resolved per spec (minion/soldier variants). */
export const PARTY_PLANS: Record<number, string[][]> = {
  1: [['minion', 'minion', 'minion'], ['soldier', 'minion'], ['minion', 'minion', 'minion', 'minion'], ['bugbear', 'minion', 'minion']],
  2: [['minion', 'minion', 'minion', 'minion'], ['soldier', 'soldier'], ['soldier', 'minion', 'minion'], ['ogre', 'minion']],
  3: [['soldier', 'soldier', 'minion'], ['bugbear', 'minion', 'minion'], ['soldier', 'soldier', 'soldier'], ['ogre', 'soldier', 'minion']],
  4: [['soldier', 'soldier', 'soldier'], ['bugbear', 'bugbear'], ['soldier', 'soldier', 'bugbear'], ['$boss', 'minion', 'minion']],
  5: [['bugbear', 'soldier', 'soldier'], ['bugbear', 'bugbear', 'minion'], ['soldier', 'soldier', 'soldier', 'soldier'], ['$boss', 'bugbear']],
};

export const HUMAN_TURN_SECONDS = 25;
const CLASS_ORDER: ClassId[] = ['fighter', 'cleric', 'wizard', 'rogue'];

// ---------------------------------------------------------------- rng (state lives IN the state)
function rand(st: CoopState): number {
  let t = (st.rs = (st.rs + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const R = (st: CoopState) => () => rand(st);

const dungeonCache = new Map<number, Dungeon>();
export function dungeonOf(st: CoopState): Dungeon {
  let d = dungeonCache.get(st.dungeonSeed);
  if (!d) {
    d = generateDungeon(st.dungeonSeed);
    if (dungeonCache.size > 32) dungeonCache.clear();
    dungeonCache.set(st.dungeonSeed, d);
  }
  return d;
}

// ---------------------------------------------------------------- creation
export function makeHero(init: HeroInit, x: number, y: number, dir: number, cls: ClassId): HeroState {
  const c = CLASSES[cls];
  const level = Math.max(1, Math.min(5, init.level));
  const hp = maxHp(c, level, init.sc);
  return {
    id: init.id, name: init.name, bot: init.bot, cls, sc: init.sc, level, prof: profBonus(level), hp, maxHp: hp,
    ac: c.ac(init.sc), x, y, dir, slots: cls === 'wizard' || cls === 'cleric' ? spellSlots(level) : [], uses: {},
    potions: init.potions, insp: init.insp, hidden: false, dodging: false, down: false, dead: false,
    death: { successes: 0, failures: 0 }, steps: 0, bonusUsed: false, guided: -1, magic: 0, connected: true,
  };
}

/** Bot ability scores: a sensible array for the class at the party's level. */
export function botInit(i: number, cls: ClassId, level: number): HeroInit {
  const base: Record<ClassId, Scores> = {
    fighter: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
    rogue: { str: 10, dex: 16, con: 12, int: 12, wis: 12, cha: 10 },
    wizard: { str: 8, dex: 14, con: 12, int: 16, wis: 12, cha: 10 },
    cleric: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
  };
  const names: Record<ClassId, string> = { fighter: 'Bram', rogue: 'Vex', wizard: 'Iliana', cleric: 'Tomas' };
  return { id: `bot-${i}`, name: `${names[cls]} (bot)`, bot: true, sc: base[cls], level, potions: 1, insp: 0, cls };
}

export function createCoop(opts: {
  seed: number;
  dungeonSeed: number;
  rooms: RoomDef[];
  bossName: string;
  foeNames: [string, string, string];
  tuning: Record<string, number>;
  timeLimit: number;
  heroes: HeroInit[];
}): CoopState {
  const st: CoopState = {
    v: 1, seed: opts.seed, rs: opts.seed >>> 0, dungeonSeed: opts.dungeonSeed, rooms: opts.rooms, bossName: opts.bossName,
    foeNames: opts.foeNames, partyLevel: 1, heroes: [], monsters: [], chests: [], mode: 'explore', order: [], turn: 0, wait: 0,
    turnTime: 0, visited: [0], prompt: -1, t: 0, timeLimit: opts.timeLimit, result: null, gold: 0, clk: { follow: 0, aggro: 0 }, events: [],
  };
  for (const h of opts.heroes) addHero(st, h);
  fillBots(st);
  populate(st, opts.tuning);
  return st;
}

function freeCellNear(st: CoopState, x: number, y: number): [number, number] {
  const d = dungeonOf(st);
  const dist = distances(d, x, y);
  let best: [number, number] = [x, y];
  let bd = 1e9;
  for (let yy = 0; yy < d.h; yy++)
    for (let xx = 0; xx < d.w; xx++) {
      const v = dist[yy * d.w + xx];
      if (v < 0 || v >= bd) continue;
      if (st.heroes.some((h) => h.x === xx && h.y === yy) || st.monsters.some((m) => m.hp > 0 && m.x === xx && m.y === yy)) continue;
      bd = v;
      best = [xx, yy];
    }
  return best;
}

/** Add a human (replaces a bot of the same class if the party is full). */
export function addHero(st: CoopState, init: HeroInit): HeroState {
  const d = dungeonOf(st);
  const taken = new Set(st.heroes.filter((h) => !h.bot).map((h) => h.cls));
  const cls = init.cls ?? (classForScores(init.sc, taken));
  const botIdx = st.heroes.findIndex((h) => h.bot && h.cls === cls) ?? -1;
  const anyBot = st.heroes.findIndex((h) => h.bot);
  const replace = botIdx >= 0 ? botIdx : st.heroes.length >= 4 ? anyBot : -1;
  let x: number;
  let y: number;
  if (replace >= 0) [x, y] = [st.heroes[replace].x, st.heroes[replace].y];
  else [x, y] = freeCellNear(st, d.start.x, d.start.y);
  const h = makeHero(init, x, y, d.start.dir, cls);
  if (replace >= 0) {
    const old = st.heroes[replace];
    st.heroes[replace] = h;
    st.order = st.order.map((o) => (o.k === 'h' && o.id === old.id ? { k: 'h', id: h.id } : o));
  } else st.heroes.push(h);
  st.partyLevel = Math.max(1, Math.round(st.heroes.filter((x2) => !x2.bot).reduce((s, x2) => s + x2.level, 0) / Math.max(1, st.heroes.filter((x2) => !x2.bot).length)));
  st.events.push({ type: 'log', text: `${h.name} the ${CLASSES[cls].name} joins the party.`, color: '#80ed99' });
  return h;
}

function classForScores(sc: Scores, taken: Set<ClassId>): ClassId {
  const ranked = ([['fighter', sc.str], ['rogue', sc.dex], ['wizard', sc.int], ['cleric', sc.wis]] as [ClassId, number][]).sort((a, b) => b[1] - a[1]);
  return ranked.find(([c]) => !taken.has(c))?.[0] ?? ranked[0][0];
}

export function fillBots(st: CoopState): void {
  let i = 0;
  while (st.heroes.length < 4) {
    const used = new Set(st.heroes.map((h) => h.cls));
    const cls = CLASS_ORDER.find((c) => !used.has(c)) ?? 'fighter';
    const d = dungeonOf(st);
    const [x, y] = freeCellNear(st, d.start.x, d.start.y);
    st.heroes.push(makeHero(botInit(i++, cls, st.partyLevel), x, y, d.start.dir, cls));
  }
}

/** A human left: their hero is taken over by a bot (the party never shrinks mid-delve). */
export function removeHuman(st: CoopState, id: string): void {
  const h = st.heroes.find((x) => x.id === id);
  if (!h) return;
  h.bot = true;
  h.name = `${h.name} (bot)`;
  h.connected = false;
}

function populate(st: CoopState, t: Record<string, number>): void {
  const d = dungeonOf(st);
  const r = R(st);
  const minion = MINIONS[(t.minion ?? 0) % MINIONS.length];
  const soldier = SOLDIERS[(t.soldier ?? 0) % SOLDIERS.length];
  const plan = PARTY_PLANS[st.partyLevel] ?? PARTY_PLANS[1];
  const resolve = (k: string) => (k === 'minion' ? minion : k === 'soldier' ? soldier : k === '$boss' ? BOSSES[1 + ((t.boss ?? 0) % (BOSSES.length - 1))] : k);
  const tierOf = (key: string, boss: boolean): Tier => (boss ? 'boss' : MINIONS.includes(key) ? 'minion' : key === 'bugbear' ? 'elite' : 'soldier');
  let id = 1;
  for (let i = 1; i < d.rooms.length; i++) {
    const room = d.rooms[i];
    const last = i === d.rooms.length - 1;
    const fav = st.rooms[Math.min(i, st.rooms.length - 1)]?.favours ?? 'fight';
    const cells: [number, number][] = [];
    for (let y = room.y; y < room.y + room.h; y++) for (let x = room.x; x < room.x + room.w; x++) if (!(x === room.cx && y === room.cy) || last) cells.push([x, y]);
    const place = (): [number, number] => cells.splice(Math.floor(r() * cells.length), 1)[0] ?? [room.cx, room.cy];
    if (fav === 'search' && !last) {
      st.chests.push({ id: id++, x: room.cx, y: room.cy, room: i, opened: false, trapped: true, found: false });
      continue;
    }
    const group = plan[last ? plan.length - 1 : Math.min(i - 1, plan.length - 2)].map(resolve);
    group.forEach((key, gi) => {
      const boss = last && gi === 0;
      const [x, y] = boss ? [room.cx, room.cy] : place();
      if (boss) cells.splice(cells.findIndex(([cx, cy]) => cx === x && cy === y), 1);
      const tier = tierOf(key, boss);
      const hp = roll(MONSTERS[key].hp, r);
      st.monsters.push({
        id: id++, key, tier, name: boss ? st.bossName : st.foeNames[tier === 'minion' ? 0 : tier === 'soldier' ? 1 : 2],
        x, y, sx: x, sy: y, dir: 2, hp, maxHp: hp, room: i, awake: false, asleep: fav === 'sneak', engaged: false,
        surprised: false, calm: false, turned: 0, hate: {},
      });
    });
    if (fav === 'fight' && r() < 0.5) st.chests.push({ id: id++, x: room.x, y: room.y, room: i, opened: false, trapped: false, found: false });
  }
}

// ---------------------------------------------------------------- queries
export const heroById = (st: CoopState, id: string) => st.heroes.find((h) => h.id === id);
const monById = (st: CoopState, id: number) => st.monsters.find((m) => m.id === id);
const monAt = (st: CoopState, x: number, y: number) => st.monsters.find((m) => m.hp > 0 && m.x === x && m.y === y);
const heroAt = (st: CoopState, x: number, y: number) => st.heroes.find((h) => !h.dead && h.x === x && h.y === y);
const dist1 = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const engaged = (st: CoopState) => st.monsters.filter((m) => m.hp > 0 && m.engaged);
const alive = (st: CoopState) => st.heroes.filter((h) => !h.dead);
export const current = (st: CoopState): Ref | undefined => st.order[st.turn % Math.max(1, st.order.length)];
export const isTurnOf = (st: CoopState, id: string) => {
  const c = current(st);
  return st.mode === 'combat' && c?.k === 'h' && c.id === id && st.wait <= 0;
};
const say = (st: CoopState, text: string, color = '#fff'): void => void st.events.push({ type: 'log', text, color });

// ---------------------------------------------------------------- combat flow
function startCombat(st: CoopState, group: MonState[]): void {
  const r = R(st);
  st.prompt = -1;
  const fresh = group.filter((m) => !m.engaged);
  for (const m of fresh) {
    m.engaged = m.awake = true;
    m.asleep = false;
    st.events.push({ type: 'anim', who: { k: 'm', id: m.id }, anim: 'awake' });
  }
  if (st.mode === 'combat') {
    for (const m of fresh) st.order.push({ k: 'm', id: m.id });
    return;
  }
  const rolls: { ref: Ref; v: number }[] = [];
  for (const h of alive(st)) rolls.push({ ref: { k: 'h', id: h.id }, v: d20(r).nat + mod(h.sc.dex) + 0.5 });
  for (const m of fresh) rolls.push({ ref: { k: 'm', id: m.id }, v: d20(r).nat + mod(MONSTERS[m.key].dex) });
  rolls.sort((a, b) => b.v - a.v);
  st.order = rolls.map((x) => x.ref);
  st.turn = 0;
  st.mode = 'combat';
  st.wait = 0.8;
  const surprised = fresh.filter((m) => m.surprised).length;
  say(st, `Roll initiative!${surprised ? ` ${surprised} foe(s) are surprised.` : ''}`, '#ffd166');
  st.events.push({ type: 'fx', tier: 'medium', sound: 'dice' });
  beginTurn(st);
}

function beginTurn(st: CoopState): void {
  const c = current(st);
  st.turnTime = 0;
  if (!c) return;
  if (c.k === 'h') {
    const h = heroById(st, c.id);
    if (!h || h.dead) return endTurn(st);
    h.dodging = false;
    h.steps = 0;
    h.bonusUsed = false;
    st.wait = h.down ? 0.6 : h.bot ? 0.45 : 0;
  } else st.wait = 0.45;
}

export function endTurn(st: CoopState): void {
  st.order = st.order.filter((o) => (o.k === 'h' ? !heroById(st, o.id)?.dead : (monById(st, o.id)?.hp ?? 0) > 0));
  if (!engaged(st).length) {
    st.mode = 'explore';
    st.order = [];
    for (const h of alive(st)) {
      if (h.down) continue;
      const heal = Math.min(h.maxHp - h.hp, shortRestHeal(CLASSES[h.cls], h.level, h.sc));
      h.hp += heal;
      delete h.uses['second-wind'];
      delete h.uses['surge'];
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'cheer' });
    }
    say(st, 'Victory! The party catches its breath (short rest).', '#80ed99');
    st.events.push({ type: 'fx', tier: 'medium', sound: 'win' });
    return;
  }
  st.turn = (st.turn + 1) % Math.max(1, st.order.length);
  beginTurn(st);
}

function damageMonster(st: CoopState, h: HeroState, m: MonState, dmg: number, crit: boolean, label: string): void {
  const r = R(st);
  m.hp -= dmg;
  m.awake = true;
  m.hate[h.id] = (m.hate[h.id] ?? 0) + dmg; // threat (hate list)
  st.events.push({ type: 'dmg', target: { k: 'm', id: m.id }, amount: dmg, crit });
  st.events.push({ type: 'fx', tier: crit ? 'large' : 'medium', sound: crit ? 'explosion' : 'hit', at: { k: 'm', id: m.id } });
  say(st, `${h.name}: ${label} → ${m.name} −${dmg}${m.hp <= 0 ? ' — defeated!' : ''}`, crit ? '#ffd166' : '#fff');
  if (m.hp <= 0) {
    st.events.push({ type: 'anim', who: { k: 'm', id: m.id }, anim: 'death' });
    st.events.push({ type: 'fx', tier: m.tier === 'boss' ? 'large' : 'medium', sound: 'kill', at: { k: 'm', id: m.id } });
    const roll100 = r() * 100;
    if (roll100 < 30) (h.potions++, say(st, `${h.name} loots a healing potion 🧪`, '#80ed99'));
    else if (roll100 < 70) st.gold += 5 + Math.floor(r() * 20);
    if (m.tier === 'boss') st.result = 'won';
  } else st.events.push({ type: 'anim', who: { k: 'm', id: m.id }, anim: 'hit' });
}

const advVs = (h: HeroState, m: MonState): Adv => (h.hidden || m.surprised || h.guided === m.id ? 'adv' : 'none');

function weaponAttack(st: CoopState, h: HeroState, m: MonState, dice?: string): void {
  const r = R(st);
  const c = CLASSES[h.cls];
  const adv = advVs(h, m);
  // Rogue Sneak Attack also triggers when an ally is adjacent to the target (SRD)
  const allyAdjacent = alive(st).some((o) => o.id !== h.id && !o.down && dist1(o, m) === 1);
  const bonus = weaponMod(c, h.sc) + h.prof + h.magic;
  const a = attackRoll(bonus, MONSTERS[m.key].ac, r, adv);
  h.hidden = false;
  if (h.guided === m.id) h.guided = -1;
  st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'attack', face: { k: 'm', id: m.id } });
  st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: a.nat, text: `${a.nat}+${bonus} = ${a.total} vs AC ${MONSTERS[m.key].ac}${adv === 'adv' ? ' (adv)' : ''}`, ok: a.hit });
  if (!a.hit) {
    say(st, `${h.name} misses ${m.name}.`, '#aaa');
    st.events.push({ type: 'anim', who: { k: 'm', id: m.id }, anim: 'block' });
    return;
  }
  let dmg = roll(dice ?? c.weapon.dice, r, a.crit) + weaponMod(c, h.sc) + h.magic;
  if (h.cls === 'fighter') dmg += 2; // Dueling
  const sneak = h.cls === 'rogue' && (adv === 'adv' || allyAdjacent);
  if (sneak) dmg += roll(sneakDice(h.level), r, a.crit);
  damageMonster(st, h, m, Math.max(1, dmg), a.crit, sneak ? 'Sneak Attack' : c.weapon.name);
}

/** returns true when the action was performed (consumes the turn unless it was a bonus action) */
function heroAct(st: CoopState, h: HeroState, id: string, targetId?: number): boolean {
  const r = R(st);
  const c = CLASSES[h.cls];
  const pick = (): MonState | undefined => {
    const t = targetId !== undefined ? monById(st, targetId) : undefined;
    if (t && t.hp > 0) return t;
    return engaged(st).sort((a, b) => dist1(a, h) - dist1(b, h))[0];
  };
  const m = pick();
  const a = c.actions.find((x) => x.id === id);
  const can = (x = a) => !!x && h.level >= (x.minLevel ?? 1) && (x.uses === undefined || (h.uses[x.id] ?? x.uses) > 0) && (!x.slot || h.slots.some((n, i) => i + 1 >= x.slot! && n > 0));
  const spend = (lvl: number) => {
    for (let i = lvl - 1; i < h.slots.length; i++) if (h.slots[i] > 0) return void h.slots[i]--;
  };
  const use = () => a?.uses !== undefined && (h.uses[a.id] = (h.uses[a.id] ?? a.uses) - 1);
  const smod = mod(h.sc[c.primary]);
  const dc = 8 + h.prof + smod;
  let bonus = false;
  if (id === 'potion') {
    if (h.potions <= 0) return false;
    h.potions--;
    const v = roll('2d4+2', r);
    h.hp = Math.min(h.maxHp, h.hp + v);
    st.events.push({ type: 'heal', target: { k: 'h', id: h.id }, amount: v }, { type: 'anim', who: { k: 'h', id: h.id }, anim: 'use' });
    say(st, `${h.name} drinks a potion (+${v}).`, '#80ed99');
    return true;
  }
  if (!can()) return false;
  switch (id) {
    case 'attack':
    case 'dagger': {
      if (!m || (id === 'attack' && dist1(m, h) !== 1)) return false;
      weaponAttack(st, h, m, id === 'dagger' ? '1d4' : undefined);
      for (let n = 1; n < attacksPerAction(c, h.level); n++) {
        const t2 = m.hp > 0 ? m : engaged(st).find((x) => dist1(x, h) === 1);
        if (t2) weaponAttack(st, h, t2);
      }
      break;
    }
    case 'surge': {
      if (!m || dist1(m, h) !== 1) return false;
      use();
      say(st, `${h.name} — Action Surge!`, '#ffd166');
      for (let n = 0; n < 2 * attacksPerAction(c, h.level); n++) {
        const t2 = m.hp > 0 ? m : engaged(st).find((x) => dist1(x, h) === 1);
        if (t2) weaponAttack(st, h, t2);
      }
      break;
    }
    case 'second-wind': {
      use();
      const v = roll('1d10', r) + h.level;
      h.hp = Math.min(h.maxHp, h.hp + v);
      st.events.push({ type: 'heal', target: { k: 'h', id: h.id }, amount: v }, { type: 'anim', who: { k: 'h', id: h.id }, anim: 'heal' });
      bonus = true;
      break;
    }
    case 'hide': {
      const best = Math.max(10, ...engaged(st).map((x) => passivePerception(MONSTERS[x.key])));
      const cr = check(mod(h.sc.dex) + h.prof, best, r);
      h.hidden = cr.ok;
      st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: cr.nat, text: `Stealth ${cr.total} vs ${best}`, ok: cr.ok });
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'dodge' });
      bonus = h.level >= 2;
      break;
    }
    case 'dodge':
      h.dodging = true;
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'block' });
      say(st, `${h.name} takes the Dodge action.`, '#8ecae6');
      break;
    case 'fire-bolt':
    case 'guiding-bolt': {
      if (!m) return false;
      if (a!.slot) spend(a!.slot);
      const atk = attackRoll(h.prof + smod, MONSTERS[m.key].ac, r, advVs(h, m));
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'cast', face: { k: 'm', id: m.id } });
      st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: atk.nat, text: `${atk.nat}+${h.prof + smod} = ${atk.total} vs AC ${MONSTERS[m.key].ac}`, ok: atk.hit });
      if (atk.hit) {
        damageMonster(st, h, m, roll(id === 'fire-bolt' ? cantripDice(a!.dice!, h.level) : a!.dice!, r, atk.crit), atk.crit, a!.label.replace(/^\S+\s+/, ''));
        if (id === 'guiding-bolt') h.guided = m.id;
      } else say(st, `${h.name}'s ${a!.label.replace(/^\S+\s+/, '')} misses.`, '#aaa');
      break;
    }
    case 'magic-missile':
      if (!m) return false;
      spend(1);
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'cast', face: { k: 'm', id: m.id } });
      damageMonster(st, h, m, roll('3d4+3', r), false, 'Magic Missile');
      break;
    case 'burning-hands':
    case 'fireball':
    case 'sacred-flame': {
      const targets = a!.area ? engaged(st).filter((x) => id === 'fireball' || dist1(x, h) <= 2) : m ? [m] : [];
      if (!targets.length) return false;
      if (a!.slot) spend(a!.slot);
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'cast', face: { k: 'm', id: targets[0].id } });
      const dice = id === 'sacred-flame' ? cantripDice('1d8', h.level) : a!.dice!;
      let saved = 0;
      for (const t of targets) {
        const sv = check(mod(MONSTERS[t.key].dex), dc, r);
        const v = roll(dice, r);
        const final = sv.ok ? (id === 'sacred-flame' ? 0 : Math.floor(v / 2)) : v;
        if (sv.ok) saved++;
        if (final > 0) damageMonster(st, h, t, final, false, a!.label.replace(/^\S+\s+/, ''));
      }
      st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: dc, text: `DEX save DC ${dc}: ${saved}/${targets.length} saved`, ok: saved < targets.length });
      break;
    }
    case 'cure': {
      // heal the most wounded ally in reach (touch: adjacent or self)
      const ally = alive(st).filter((o) => dist1(o, h) <= 1).sort((p, q) => p.hp / p.maxHp - q.hp / q.maxHp)[0] ?? h;
      spend(1);
      const v = roll('1d8', r) + smod;
      ally.hp = Math.min(ally.maxHp, Math.max(0, ally.hp) + v);
      if (ally.down) ((ally.down = false), (ally.death = { successes: 0, failures: 0 }));
      st.events.push({ type: 'heal', target: { k: 'h', id: ally.id }, amount: v }, { type: 'anim', who: { k: 'h', id: h.id }, anim: 'cast' });
      say(st, `${h.name} heals ${ally.name} (+${v}).`, '#80ed99');
      break;
    }
    case 'turn-undead': {
      use();
      const undead = engaged(st).filter((x) => MONSTERS[x.key].undead);
      if (!undead.length) return false;
      st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'cast' });
      for (const u of undead) {
        const sv = check(mod(MONSTERS[u.key].wis), dc, r);
        if (!sv.ok) u.turned = 3; // ADAPTATION: 3 rounds instead of 1 minute
        say(st, `${u.name} ${sv.ok ? 'resists' : 'is TURNED!'}`, sv.ok ? '#aaa' : '#ffd166');
      }
      break;
    }
    default:
      return false;
  }
  if (bonus && !h.bonusUsed) {
    h.bonusUsed = true;
    return true;
  }
  st.wait = 0.45;
  endTurn(st);
  return true;
}

function monsterTurn(st: CoopState, m: MonState): void {
  const r = R(st);
  const d = dungeonOf(st);
  const tpl = MONSTERS[m.key];
  if (m.turned > 0) {
    m.turned--;
    return say(st, `${m.name} cowers.`, '#aaa');
  }
  if (m.surprised) {
    m.surprised = false;
    return say(st, `${m.name} is surprised!`, '#80ed99');
  }
  // target: most hated reachable hero, else nearest (BrowserQuest hate list)
  const targets = alive(st).filter((h) => !h.down || dist1(h, m) === 1);
  if (!targets.length) return;
  const hated = targets.sort((a, b) => (m.hate[b.id] ?? 0) - (m.hate[a.id] ?? 0) || dist1(a, m) - dist1(b, m));
  let t = hated.find((h) => dist1(h, m) === 1 && (m.hate[h.id] ?? 0) >= (m.hate[hated[0].id] ?? 0)) ?? hated[0];
  for (let s = 0; s < 2 && dist1(t, m) !== 1; s++) {
    const step = stepToward(d, m.x, m.y, t.x, t.y, (x, y) => !!monAt(st, x, y));
    if (!step) break;
    const blocker = heroAt(st, step[0], step[1]);
    if (blocker) {
      t = blocker; // someone stands in the way: hit them instead
      break;
    }
    m.dir = DIRS.findIndex(([dx, dy]) => dx === step[0] - m.x && dy === step[1] - m.y);
    [m.x, m.y] = step;
  }
  if (dist1(t, m) !== 1) {
    const adj = alive(st).find((h) => dist1(h, m) === 1);
    if (!adj) return;
    t = adj;
  }
  m.dir = DIRS.findIndex(([dx, dy]) => dx === t.x - m.x && dy === t.y - m.y);
  for (const atk of [tpl.attack, ...(tpl.multi ? [tpl.multi] : [])]) {
    st.events.push({ type: 'anim', who: { k: 'm', id: m.id }, anim: 'attack', face: { k: 'h', id: t.id } });
    if (t.down) {
      t.death.failures += 2; // melee hit on an unconscious creature = crit = 2 failures
      say(st, `${m.name} strikes the fallen ${t.name}!`, '#ff6b6b');
      if (t.death.failures >= 3) killHero(st, t);
      continue;
    }
    const a = attackRoll(atk.bonus, t.ac, r, t.dodging ? 'dis' : 'none');
    if (!a.hit) {
      st.events.push({ type: 'anim', who: { k: 'h', id: t.id }, anim: 'block' });
      say(st, `${m.name}'s ${atk.name} misses ${t.name}.`, '#8ecae6');
      continue;
    }
    const v = roll(atk.dice, r, a.crit);
    t.hp -= v;
    st.events.push({ type: 'dmg', target: { k: 'h', id: t.id }, amount: v, crit: a.crit });
    st.events.push({ type: 'fx', tier: a.crit ? 'large' : 'medium', sound: 'hurt', at: { k: 'h', id: t.id }, color: '#ff6b6b' });
    say(st, `${m.name} hits ${t.name} with ${atk.name} −${v}${a.crit ? ' CRIT' : ''}`, '#ff6b6b');
    if (t.hp <= 0) {
      t.hp = 0;
      t.down = true;
      t.death = { successes: 0, failures: 0 };
      st.events.push({ type: 'anim', who: { k: 'h', id: t.id }, anim: 'death' });
      say(st, `${t.name} falls unconscious!`, '#ff6b6b');
      break;
    }
    st.events.push({ type: 'anim', who: { k: 'h', id: t.id }, anim: 'hit' });
  }
}

function killHero(st: CoopState, h: HeroState): void {
  h.dead = true;
  h.down = false;
  say(st, `${h.name} has died.`, '#ff6b6b');
  if (!alive(st).length) st.result = 'lost';
}

function heroDeathTurn(st: CoopState, h: HeroState): void {
  const r = R(st);
  const out = deathSave(h.death, r);
  h.death = out.s;
  st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: out.nat, text: `${h.name} death save ✔${h.death.successes} ✖${h.death.failures}`, ok: out.nat >= 10 });
  if (out.outcome === 'dead') killHero(st, h);
  else if (out.outcome === 'revive') ((h.down = false), (h.hp = 1), say(st, `${h.name} rises with a natural 20!`, '#80ed99'));
  else if (out.outcome === 'stable') say(st, `${h.name} is stable (unconscious until healed).`, '#80ed99');
}

// ---------------------------------------------------------------- exploration
function enterRoom(st: CoopState, h: HeroState, i: number): void {
  if (i < 0 || st.visited.includes(i)) return;
  st.visited.push(i);
  const r = R(st);
  const room = st.rooms[Math.min(i, st.rooms.length - 1)];
  if (room) st.events.push({ type: 'banner', text: `${room.title} — ${room.text}` });
  const here = st.monsters.filter((m) => m.room === i && m.hp > 0 && !m.calm);
  if (!here.length || st.mode === 'combat') return;
  const last = i === dungeonOf(st).rooms.length - 1;
  if (room?.favours === 'persuade' && !last) {
    st.prompt = i;
    return say(st, `They watch ${h.name} warily. Talk or fight?`, '#ffd166');
  }
  // the entering hero's Stealth vs each monster's passive Perception
  const smod = mod(h.sc.dex) + (CLASSES[h.cls].stealthProf ? h.prof : 0);
  const roll1 = d20(r, room?.favours === 'sneak' ? 'adv' : 'none');
  const total = roll1.nat + smod;
  let unseen = 0;
  for (const m of here) if ((m.surprised = total >= passivePerception(MONSTERS[m.key]))) unseen++;
  st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: roll1.nat, text: `${h.name} Stealth ${total}`, ok: unseen === here.length });
  if (room?.favours === 'sneak' && unseen === here.length) return say(st, 'They sleep on… for now.', '#80ed99');
  startCombat(st, here);
}

function interact(st: CoopState, h: HeroState): void {
  const r = R(st);
  const [ax, ay] = [h.x + DIRS[h.dir][0], h.y + DIRS[h.dir][1]];
  const m = monAt(st, ax, ay);
  if (m && !m.calm) return startCombat(st, st.monsters.filter((o) => o.hp > 0 && !o.calm && o.room === m.room));
  const ch = st.chests.find((c) => !c.opened && ((c.x === ax && c.y === ay) || (c.x === h.x && c.y === h.y)));
  if (!ch) return;
  const dc = 12;
  st.events.push({ type: 'anim', who: { k: 'h', id: h.id }, anim: 'use' });
  if (ch.trapped && !ch.found) {
    const best = Math.max(mod(h.sc.int), mod(h.sc.wis)) + (h.cls === 'rogue' ? h.prof : 0);
    const c1 = check(best, dc, r);
    st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: c1.nat, text: `Search ${c1.total} vs DC ${dc}`, ok: c1.ok });
    if (c1.ok) return void ((ch.found = true), say(st, `${h.name} spots a trap on the chest.`, '#80ed99'));
    const sv = check(mod(h.sc.dex) + (CLASSES[h.cls].saves.includes('dex') ? h.prof : 0), dc, r);
    const v = roll('2d6', r);
    const taken = sv.ok ? Math.floor(v / 2) : v;
    h.hp = Math.max(1, h.hp - taken);
    ch.trapped = false;
    st.events.push({ type: 'dmg', target: { k: 'h', id: h.id }, amount: taken, crit: false }, { type: 'anim', who: { k: 'h', id: h.id }, anim: 'hit' });
    return say(st, `A trap! ${h.name} takes ${taken}.`, '#ff6b6b');
  }
  if (ch.trapped && ch.found) {
    const c2 = check(mod(h.sc.dex) + (h.cls === 'rogue' ? h.prof : 0), dc, r);
    st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: c2.nat, text: `Disarm ${c2.total} vs DC ${dc}`, ok: c2.ok });
    if (!c2.ok) return void ((ch.found = false), say(st, 'The mechanism slips…', '#ffb3b3'));
    ch.trapped = false;
  }
  ch.opened = true;
  const roll100 = r() * 100;
  if (roll100 < 45) (h.potions++, say(st, `${h.name} finds a healing potion 🧪`, '#80ed99'));
  else if (roll100 < 75) (h.magic = 1, say(st, `${h.name} finds a +1 weapon ✨`, '#ffd166'));
  else (h.insp++, say(st, `${h.name} finds a lucky charm (+1 inspiration)`, '#ffd166'));
  st.gold += 10 + Math.floor(r() * 30);
  st.events.push({ type: 'fx', tier: 'medium', sound: 'coin', at: { k: 'h', id: h.id }, color: '#ffd166' });
}

// ---------------------------------------------------------------- intents
export function applyIntent(st: CoopState, heroId: string, it: Intent): void {
  const h = heroById(st, heroId);
  if (!h || h.dead || st.result) return;
  const d = dungeonOf(st);
  if (it.t === 'talk') {
    if (st.prompt < 0) return;
    const here = st.monsters.filter((m) => m.room === st.prompt && m.hp > 0);
    const r = R(st);
    if (!it.yes) return startCombat(st, here);
    const dc = st.rooms[Math.min(st.prompt, st.rooms.length - 1)]?.dc ?? 12;
    const c = check(mod(h.sc.cha) + (h.cls === 'cleric' ? h.prof : 0), dc, r);
    st.events.push({ type: 'dice', who: { k: 'h', id: h.id }, nat: c.nat, text: `Persuasion ${c.total} vs DC ${dc}`, ok: c.ok });
    st.prompt = -1;
    if (c.ok) {
      for (const m of here) m.calm = true;
      say(st, 'They step aside.', '#80ed99');
    } else startCombat(st, here);
    return;
  }
  if (st.mode === 'combat') {
    if (!isTurnOf(st, heroId) || h.down) return;
    if (it.t === 'end') return void ((st.wait = 0.3), endTurn(st));
    if (it.t === 'act') return void heroAct(st, h, it.id, it.target);
    if (it.t === 'move') {
      h.dir = it.dir;
      if (h.steps >= 3) return; // ADAPTATION: 15 ft per turn on the grid
      const nx = h.x + DIRS[it.dir][0];
      const ny = h.y + DIRS[it.dir][1];
      if (isWall(d, nx, ny) || monAt(st, nx, ny) || heroAt(st, nx, ny)) return;
      h.x = nx;
      h.y = ny;
      h.steps++;
    }
    return;
  }
  // explore
  if (it.t === 'interact') return interact(st, h);
  if (it.t === 'move') {
    h.dir = it.dir;
    const nx = h.x + DIRS[it.dir][0];
    const ny = h.y + DIRS[it.dir][1];
    if (isWall(d, nx, ny)) return;
    const m = monAt(st, nx, ny);
    if (m) {
      if (!m.calm) startCombat(st, st.monsters.filter((o) => o.hp > 0 && !o.calm && o.room === m.room));
      return;
    }
    // exploring: walking into an ally swaps places (5e: a friendly creature's space is passable)
    const ally = heroAt(st, nx, ny);
    if (ally) [ally.x, ally.y] = [h.x, h.y];
    h.x = nx;
    h.y = ny;
    enterRoom(st, h, roomAt(d, nx, ny));
  }
}

/** Move a hero one step toward (tx,ty). Allies don't block: the two swap places (5e lets you move through a friendly space). */
function heroStep(st: CoopState, h: HeroState, tx: number, ty: number): boolean {
  const d = dungeonOf(st);
  const step = stepToward(d, h.x, h.y, tx, ty, (x, y) => !!monAt(st, x, y));
  if (!step) return false;
  const ally = heroAt(st, step[0], step[1]);
  if (ally) [ally.x, ally.y] = [h.x, h.y];
  h.dir = DIRS.findIndex(([dx, dy]) => dx === step[0] - h.x && dy === step[1] - h.y);
  [h.x, h.y] = step;
  return true;
}

// ---------------------------------------------------------------- bots (utility-style, game-ai skill)
function botCombat(st: CoopState, h: HeroState): void {
  const foes = engaged(st);
  if (!foes.length) return endTurn(st);
  const near = foes.sort((a, b) => dist1(a, h) - dist1(b, h))[0];
  if (h.hp < h.maxHp * 0.35 && h.potions > 0 && heroAct(st, h, 'potion')) return;
  if (h.cls === 'cleric') {
    const hurt = alive(st).filter((o) => dist1(o, h) <= 1 && (o.down || o.hp < o.maxHp * 0.45))[0];
    if (hurt && heroAct(st, h, 'cure')) return;
    if (foes.some((f) => MONSTERS[f.key].undead) && heroAct(st, h, 'turn-undead')) return;
  }
  if (h.cls === 'fighter' && h.hp < h.maxHp * 0.5 && !h.bonusUsed) heroAct(st, h, 'second-wind');
  if (h.cls === 'wizard') {
    if (foes.filter((f) => dist1(f, h) <= 2).length >= 2 && heroAct(st, h, 'burning-hands')) return;
    if (h.level >= 5 && foes.length >= 3 && heroAct(st, h, 'fireball')) return;
    if (heroAct(st, h, 'fire-bolt', near.id)) return;
  }
  if (h.cls === 'cleric' && dist1(near, h) > 1 && heroAct(st, h, 'sacred-flame', near.id)) return;
  if (h.cls === 'rogue' && h.level >= 2 && !h.hidden && !h.bonusUsed) heroAct(st, h, 'hide');
  // close in (through allies), then strike
  for (let s = 0; s < 3 && dist1(near, h) > 1; s++) if (!heroStep(st, h, near.x, near.y)) break;
  if (dist1(near, h) === 1) {
    h.dir = DIRS.findIndex(([dx, dy]) => dx === near.x - h.x && dy === near.y - h.y);
    if (h.cls === 'fighter' && heroAct(st, h, 'surge', near.id)) return;
    if (heroAct(st, h, 'attack', near.id)) return;
  }
  if (h.cls === 'rogue' && heroAct(st, h, 'dagger', near.id)) return;
  heroAct(st, h, 'dodge');
}

/** Explore-mode bots follow the nearest human (or the party leader) a step behind. */
function botFollow(st: CoopState, h: HeroState): void {
  const d = dungeonOf(st);
  const humans = st.heroes.filter((o) => !o.bot && !o.dead);
  const firstBot = st.heroes.find((o) => !o.dead && !o.down);
  if (!humans.length && firstBot === h) {
    // all-bot party: the first bot explores toward the nearest unvisited room
    const dist = distances(d, h.x, h.y);
    const goal = d.rooms
      .map((r, i) => ({ r, i, s: dist[r.cy * d.w + r.cx] }))
      .filter((o) => !st.visited.includes(o.i) && o.s >= 0)
      .sort((p, q) => p.s - q.s)[0];
    if (!goal) return;
    const next = stepToward(d, h.x, h.y, goal.r.cx, goal.r.cy, () => false);
    const m = next && monAt(st, next[0], next[1]);
    if (m && !m.calm) return startCombat(st, st.monsters.filter((o) => o.hp > 0 && !o.calm && o.room === m.room));
    if (!heroStep(st, h, goal.r.cx, goal.r.cy)) return;
    return enterRoom(st, h, roomAt(d, h.x, h.y));
  }
  const leader = humans[0] ?? firstBot;
  if (!leader || leader === h || dist1(leader, h) <= 2) return;
  if (heroStep(st, h, leader.x, leader.y)) enterRoom(st, h, roomAt(d, h.x, h.y));
}

// ---------------------------------------------------------------- tick
export function tick(st: CoopState, dt: number): void {
  if (st.result) return;
  st.t += dt;
  if (st.t >= st.timeLimit) {
    st.result = 'lost';
    return say(st, 'The torches gutter out…', '#ff6b6b');
  }
  if (st.mode === 'explore') {
    if (st.prompt >= 0 && !st.heroes.some((o) => !o.bot && !o.dead)) {
      const talker = alive(st).sort((p, q) => q.sc.cha - p.sc.cha)[0];
      if (talker) applyIntent(st, talker.id, { t: 'talk', yes: true });
    }
    st.clk.follow += dt;
    if (st.clk.follow > 0.35) {
      st.clk.follow = 0;
      for (const h of st.heroes) if (h.bot && !h.dead && !h.down) botFollow(st, h);
    }
    st.clk.aggro += dt;
    if (st.clk.aggro > 0.5) {
      st.clk.aggro = 0;
      // aggro radius: an awake (not sleeping, not calm) monster engages heroes within range
      const d = dungeonOf(st);
      for (const h of alive(st)) {
        const dist = distances(d, h.x, h.y);
        const m = st.monsters.find((x) => x.hp > 0 && !x.calm && !x.engaged && !x.asleep && (() => {
          const s = dist[x.y * d.w + x.x];
          return s >= 0 && s <= MONSTERS[x.key].aggro && (x.room === roomAt(d, h.x, h.y) || s <= 2);
        })());
        if (m) {
          startCombat(st, st.monsters.filter((o) => o.hp > 0 && !o.calm && o.room === m.room));
          break;
        }
      }
    }
    return;
  }
  // combat pacing
  if (st.wait > 0) return void (st.wait -= dt);
  const c = current(st);
  if (!c) return;
  if (c.k === 'm') {
    const m = monById(st, c.id);
    if (m && m.hp > 0) monsterTurn(st, m);
    st.wait = 0.5;
    if (!st.result) endTurn(st);
    return;
  }
  const h = heroById(st, c.id);
  if (!h || h.dead) return endTurn(st);
  if (h.down) {
    heroDeathTurn(st, h);
    st.wait = 0.9;
    return endTurn(st);
  }
  if (h.bot) return botCombat(st, h);
  st.turnTime += dt;
  if (st.turnTime > HUMAN_TURN_SECONDS) {
    say(st, `${h.name} hesitates (turn timer).`, '#aaa');
    heroAct(st, h, 'dodge');
  }
}

/** For the network: what clients need (events are delivered separately and then cleared). */
export function snapshot(st: CoopState): Omit<CoopState, 'events'> {
  const { events: _e, ...rest } = st;
  void _e;
  return rest;
}

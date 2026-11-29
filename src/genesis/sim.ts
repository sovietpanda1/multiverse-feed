// ============================================================================
// Genesis → RtSim adapter. The Rust VM is the simulation; this file only
//   • starts a VM game from spec.genome (+ each human's X multipliers),
//   • forwards analog input, ticks the VM,
//   • mirrors the VM frame into a plain RtState (so the existing 3D view, HUD,
//     WebSocket rooms and client prediction work unchanged),
//   • names archetypes from the Z cast (topics) and turns VM events into RtEvents.
// No game rules live here.
// ============================================================================
import { paramsFor } from '../genres/params';
import type { Button, Ent, Look, Player, PlayerInit, RtEvent, RtSim, RtState } from '../rt/core';
import type { GameSpec } from '../z/schema';
import { seatMul } from './channels';
import { ENT_STRIDE, KINDS, LOOKS, PLAYER_STRIDE, decodeGenome, genesisSync, type Genesis, type GenesisGame, type GenomeView } from './engine';

const ANIMS = ['attack', 'cast', 'hit', 'death', 'cheer', 'use', 'dodge'] as const;
const SOUNDS = ['hit', 'shoot', 'pickup', 'explosion', 'build', 'heal', 'goal', 'coin'];
const TIERS = ['small', 'medium', 'large'] as const;
const ICON: Record<string, string> = { shoot: '🏹', melee: '⚔️', nova: '💥', dash: '💨', heal: '💚', build: '🏗️', kick: '⚽', summon: '📯', harvest: '⛏️', undo: '↩️' };
const BOT_NAMES = ['Bram', 'Vex', 'Iliana', 'Tomas', 'Kara', 'Ulf', 'Mira', 'Oren', 'Sela', 'Dax'];

interface Live {
  freed: boolean;
  game: GenesisGame;
  names: string[];
  view: GenomeView;
  mapT: number;
}
const LIVE = new WeakMap<RtState, Live>();

/** archetype names from the Z cast — the topics dress the generated mechanics */
export function archNames(spec: GameSpec, g: GenomeView): string[] {
  const c = spec.cast;
  const count: Record<string, number> = {};
  const nth = <T extends { name: string }>(xs: T[] | undefined, k: number): string | undefined => (xs?.length ? xs[k % xs.length].name : undefined);
  return g.archs.map((a, idx) => {
    const k = (count[a.role] = (count[a.role] ?? -1) + 1);
    switch (a.role) {
      case 'foe': return nth(c.enemies, k) ?? ['Raider', 'Stalker', 'Brute'][k % 3];
      case 'boss': return c.boss?.name ?? 'Overlord';
      case 'pickup': return nth(c.loot, k) ?? nth(c.stations, k) ?? 'Treasure';
      case 'resource': return c.resource?.name ?? nth(c.loot, k) ?? 'Ore';
      case 'structure': return nth(c.stations, k) ?? 'Outpost';
      case 'ally': return nth(c.allies, k) ?? 'Recruit';
      case 'hazard': return nth(c.enemies, k + 1) ?? 'Trap';
      case 'ball': return nth(c.loot, 0) ?? 'Ball';
      case 'goal':
        // named by what the rules do with it: a capture point, or a goal the ball goes into
        if (g.rules.some((r) => r.then === 'claim' && r.a === idx)) return 'Control Point';
        if (g.rules.some((r) => r.when === 'hold' && r.a === idx)) return 'Capture Point';
        if (g.rules.some((r) => r.when === 'deliver' && r.a === idx)) return g.mode === 'coop' ? 'Drop Zone' : a.place === 'near' ? 'Blue base' : 'Red base';
        return a.place === 'near' ? 'Blue goal' : 'Red goal';
      case 'lair': return `${c.boss?.name ?? 'Enemy'} Base`;
      case 'crate': return nth(c.loot, k) ?? 'Crate';
      case 'target': return 'Target';
      default: return a.role;
    }
  });
}

export function objectiveText(g: GenomeView, names: string[]): string {
  const n = names[g.winA] ?? '';
  switch (g.win) {
    case 'score': return `Reach ${g.winN} points`;
    case 'kill': return `Defeat ${g.winN} × ${n}`;
    case 'survive': return `Survive ${Math.round(g.winN)}s`;
    case 'resource': return `Bank ${g.winN}`;
    case 'destroy': return `Destroy the ${n}`;
    case 'last_standing': return 'Be the last one standing';
    case 'build': return `Build ${g.winN} × ${names[g.archs.findIndex((a) => a.role === 'structure')] ?? 'structures'}`;
    case 'solve': return `Push every ${names[g.archs.findIndex((a) => a.role === 'crate')] ?? 'crate'} onto a target`;
  }
}

export function genesisSimFor(spec: GameSpec, engine: Genesis | null = genesisSync()): RtSim {
  if (!spec.genome || !engine) throw new Error('genesis: spec has no genome or engine not loaded');
  const view = decodeGenome(spec.genome);
  const defs = paramsFor(spec.genre);
  const camera = view.camera === 'overview' ? 'overview' : view.camera;

  function sync(st: RtState, lv: Live): void {
    const f = lv.game.frame(0);
    const h = f.hud;
    st.t = h[0];
    st.timeLimit = h[1];
    st.data.progress = h[4];
    st.data.score = h[5];
    st.data.res0 = h[6];
    st.data.kills = h[9];
    st.data.built = h[10];
    st.data.zone = h[11];
    st.data.target = view.winN;
    // players
    const np = Math.round(h[12]);
    for (let i = 0; i < np && i < st.players.length; i++) {
      const o = i * PLAYER_STRIDE;
      const pl = st.players[i];
      pl.ent = f.players[o];
      pl.team = f.players[o + 1];
      pl.score = Math.round(f.players[o + 4]);
      pl.data.bank = f.players[o + 2];
      pl.data.out = f.players[o + 5];
      pl.data.bankScore = f.players[o + 7];
      pl.data.res = f.players[o + 8];
      pl.data.cd0 = f.players[o + 10];
      pl.data.cd1 = f.players[o + 11];
      pl.data.carry = f.players[o + 12];
      pl.data.chain = f.players[o + 13];
    }
    // entities
    const ents: Ent[] = [];
    for (let i = 0; i < f.n; i++) {
      const o = i * ENT_STRIDE;
      const e = f.ents;
      const kind = KINDS[e[o + 1]] ?? 'prop';
      const arch = e[o + 13];
      const owner = e[o + 4];
      const yaw = e[o + 7];
      const sp = e[o + 15];
      const isAvatar = kind === 'avatar';
      const pIdx = isAvatar ? st.players.findIndex((p) => p.ent === e[o]) : -1;
      ents.push({
        id: e[o], kind, look: (LOOKS[e[o + 2]] ?? 'crate') as Look,
        name: isAvatar ? st.players[pIdx]?.name ?? 'Hero' : arch >= 0 ? lv.names[arch] ?? '' : '',
        team: e[o + 3], owner: owner >= 0 ? st.players[owner]?.id ?? '' : '',
        x: e[o + 5], y: e[o + 6], vx: Math.sin(yaw) * sp, vy: Math.cos(yaw) * sp, yaw, r: e[o + 8],
        hp: e[o + 9], maxHp: Math.max(1, e[o + 10]), speed: isAvatar ? view.speed : sp, dmg: 0, cd: 0, t: 0,
        scale: e[o + 11], tag: LOOKS[e[o + 2]] === 'gem' ? Math.max(0, arch) % 3 : Math.round(e[o + 12]), dead: e[o + 14] === 0,
        ...(arch >= 0 ? { arch } : {}),
      });
    }
    st.ents = ents;
    // events
    const nev = f.events.length / 5;
    for (let i = 0; i < nev; i++) {
      const ev = toRtEvent(st, lv, f.events[i * 5], f.events[i * 5 + 1], f.events[i * 5 + 2], f.events[i * 5 + 3], f.events[i * 5 + 4]);
      if (ev) st.events.push(ev);
    }
    // the map only changes when something is built / destroyed
    lv.mapT -= 1;
    if (lv.mapT <= 0) {
      lv.mapT = 15;
      const m = lv.game.map();
      for (let i = 0; i < st.map.solid.length; i++) st.map.solid[i] = m[i] === 1 ? 1 : 0;
    }
    if (h[2] === 1 && !st.result) {
      const winner = h[3];
      const won = st.players.filter((p) => p.data.bank === winner).map((p) => p.id);
      const human = st.players.find((p) => !p.bot);
      const iWon = human ? won.includes(human.id) : won.length > 0;
      st.result = { won, text: winner < 0 ? (view.mode === 'coop' ? spec.narrative.lose : 'Draw!') : iWon ? spec.narrative.win : spec.narrative.lose };
    }
  }

  function toRtEvent(st: RtState, lv: Live, k: number, a: number, b: number, c: number, d: number): RtEvent | null {
    switch (k) {
      case 0: return { type: 'anim', id: a, anim: ANIMS[b] ?? 'attack' };
      case 1: return { type: 'fx', tier: TIERS[a] ?? 'small', sound: SOUNDS[d] ?? 'hit', x: b, y: c };
      case 2: return { type: 'dmg', id: a, amount: b, crit: c === 1 };
      case 3:
        switch (a) {
          case 0: return { type: 'banner', text: `Wave ${b}` };
          case 1: return { type: 'banner', text: `GOAL! ${view.mode === 'teams' ? (b === 0 ? 'Blue' : 'Red') : ''}`.trim() };
          case 2: return { type: 'banner', text: `${lv.names[b] ?? 'The boss'} appears!` };
          case 5: return { type: 'banner', text: 'The zone is closing!' };
          default: return null; // win / lose → st.result
        }
      case 4:
        switch (a) {
          case 0: return { type: 'log', text: `${st.players[b]?.name ?? 'A hero'} has fallen!`, color: '#ff6b6b' };
          case 1: return st.players[b] && !st.players[b].bot ? { type: 'log', text: `Built ${lv.names[c] ?? 'a structure'}`, color: '#80ed99' } : null;
          case 3: return st.players[c] && !st.players[c].bot ? { type: 'log', text: `+ ${lv.names[b] ?? 'item'}`, color: '#ffd166' } : null;
          case 4: return { type: 'log', text: `${lv.names[b] ?? 'The boss'} is slain!`, color: '#ffd166' };
          case 5: return { type: 'log', text: `${st.players[c]?.name ?? 'Someone'} claimed ${lv.names[b] ?? 'a point'}`, color: st.players[c]?.bot ? '#ff9aa8' : '#80ed99' };
          case 6: return st.players[c] && !st.players[c].bot ? { type: 'log', text: `Carrying ${lv.names[b] ?? 'it'} — bring it home!`, color: '#ffd166' } : null;
          case 7: return { type: 'banner', text: `${st.players[c]?.bot ? st.players[c].name : 'You'} delivered ${lv.names[b] ?? ''}!`.trim() };
          default: return null;
        }
    }
    return null;
  }

  const sim: RtSim = {
    genre: spec.genre,
    camera,
    maxHumans: Math.min(4, view.seats),
    seats: view.seats,
    usesJoystick: true,
    // grid moves are discrete and authoritative locally — continuous prediction would draw you between cells
    predict: !view.grid,

    create(sp, seed, humans) {
      const game = engine.newGame(sp.genome!, seed, humans.map((h) => seatMul(defs, h.p)));
      const kind = view.layout === 'rooms' ? 'dungeon' : view.layout === 'field' || view.layout === 'lanes' ? 'field' : 'arena';
      const m = game.map();
      const st: RtState = {
        v: 2, genre: sp.genre, seed, rs: seed >>> 0, t: 0, timeLimit: view.time,
        map: { w: view.w, h: view.h, solid: Array.from(m, (c) => (c === 1 ? 1 : 0)), kind },
        ents: [], players: [], nextId: 1, result: null, data: { genesis: view.id }, arr: {}, events: [],
      };
      for (let i = 0; i < view.seats; i++) {
        const h = humans[i];
        const pl: Player = {
          id: h?.id ?? `bot-${i}`, name: h?.name ?? `${BOT_NAMES[i % BOT_NAMES.length]} (bot)`, bot: !h, connected: true,
          ent: -1, team: 0, score: 0, input: { mx: 0, my: 0, a1: false, a2: false }, prevA2: false, p: h?.p ?? {}, data: {},
        };
        st.players.push(pl);
      }
      const lv: Live = { freed: false, game, names: archNames(sp, view), view, mapT: 0 };
      LIVE.set(st, lv);
      sync(st, lv);
      return st;
    },

    join(st, p: PlayerInit) {
      const lv = LIVE.get(st);
      if (!lv) return;
      const i = lv.game.join(seatMul(defs, p.p));
      if (i < 0) return;
      Object.assign(st.players[i], { id: p.id, name: p.name, bot: false, connected: true, p: p.p });
      st.events.push({ type: 'log', text: `${p.name} joined.`, color: '#80ed99' });
    },

    tick(st, dt) {
      const lv = LIVE.get(st);
      if (!lv || lv.freed || st.result) return;
      st.players.forEach((pl, i) => {
        if (pl.bot) return;
        const inp = pl.input;
        // participation (AFK protection): seconds this human actually played
        if (Math.abs(inp.mx) + Math.abs(inp.my) > 0.1 || inp.a1 || inp.a2) pl.data.active = (pl.data.active ?? 0) + dt;
        else pl.data.active ??= 0;
        lv.game.input(i, inp.mx, inp.my, inp.a1, inp.a2, camera === 'first' || camera === 'third' ? inp.aim : undefined);
      });
      lv.game.tick(dt);
      sync(st, lv);
      if (st.result) sim.dispose!(st);
    },

    dispose(st) {
      const lv = LIVE.get(st);
      if (!lv || lv.freed) return;
      lv.freed = true;
      lv.game.free();
    },

    buttons(st, playerId): Button[] {
      const pl = st.players.find((p) => p.id === playerId);
      return view.abilities
        .map((a, k) => ({ a, k }))
        .filter(({ a }) => a.trig !== 'auto')
        .sort((x, y) => (x.a.trig === 'a1' ? -1 : 1) - (y.a.trig === 'a1' ? -1 : 1))
        .map(({ a, k }) => {
          const cd = k === 0 ? pl?.data.cd0 ?? 0 : k === 1 ? pl?.data.cd1 ?? 0 : 0;
          const afford = !a.cost || (pl?.data.res ?? 0) >= a.cost;
          return { id: a.trig, label: `${ICON[a.kind] ?? '●'} ${a.kind}${a.cost ? ` ${a.cost}` : ''}`, enabled: cd <= 0.05 && afford };
        });
    },

    hud(st, playerId) {
      const lv = LIVE.get(st);
      const names = lv?.names ?? archNames(spec, view);
      const pl = st.players.find((p) => p.id === playerId);
      const left = Math.max(0, Math.ceil(st.timeLimit - st.t));
      const prog = Math.round((st.data.progress ?? 0) * 100);
      const res = view.nRes > 0 ? ` · ${spec.cast.resource?.glyph ?? '💰'} ${Math.floor(pl?.data.res ?? st.data.res0 ?? 0)}` : '';
      const pts = view.win === 'score' || view.rules.some((r) => r.then === 'score') ? ` · ★ ${Math.round(pl?.data.bankScore ?? st.data.score ?? 0)}` : '';
      if (view.grid) {
        const nT = view.archs.find((a) => a.role === 'crate')?.init ?? 1;
        return [`${objectiveText(view, names)} · ${prog}%`, `⏱ ${left}s · 📦 ${Math.round((st.data.progress ?? 0) * nT)}/${nT} on target · ↩️ undo · 🧬 generated`];
      }
      const carrying = (pl?.data.carry ?? -1) >= 0 ? ` · 🎒 ${names[pl!.data.carry] ?? 'item'}` : '';
      const combo = (pl?.data.chain ?? 0) >= 2 ? ` · 🔥 combo ×${pl!.data.chain}` : '';
      return [`${objectiveText(view, names)} · ${prog}%`, `⏱ ${left}s${pts}${res}${carrying}${combo} · 🧬 generated`];
    },
  };
  return sim;
}

/** a human left: the VM's bot takes the seat over (no frozen avatar) */
export function genesisLeave(st: RtState, playerId: string): void {
  const lv = LIVE.get(st);
  const i = st.players.findIndex((p) => p.id === playerId);
  if (!lv || i < 0) return;
  lv.game.leave(i);
  st.players[i].bot = true;
  st.players[i].connected = false;
  st.players[i].name = `${st.players[i].name} (bot)`;
}

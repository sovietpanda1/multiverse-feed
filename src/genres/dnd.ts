// ============================================================================
// Y: D&D — co-op dungeon crawl in 3D (three.js + KayKit CC0 characters), played by D&D 5e
// SRD rules with a party of 4: real players in a live room (server-authoritative), empty
// seats filled by bots; offline the same sim runs locally.
//
//   this file = input → intents, sim events → animations/juice, and the 2D HUD overlay
//   rules/turns = sim/dndcoop.ts · 3D = three/coopView.ts · transport = net/coopSession.ts
// ============================================================================
import { DND_PARAMS } from './params';
import { CLASSES } from './dnd5e';
import { G, PLAY_TOP, VIEW_W, bar, button, inRect, type GameContext, type GameResult, type GenreRuntime } from './runtime';
import { current, dungeonOf, isTurnOf, HUMAN_TURN_SECONDS, type CoopState, type GameEvent, type HeroInit, type HeroState, type Ref } from '../sim/dndcoop';
import { DIRS, isWall } from './dungeon';
import { openCoopSession, playerName, type CoopSession } from '../net/coopSession';
import { loadDndAssets, progress, type DndAssets } from '../three/assets';
import { CoopView } from '../three/coopView';
import { glSize, hideGlCanvas, showGlCanvas } from '../three/glCanvas';

const CLASS_GLYPH: Record<string, string> = { fighter: '🛡️', rogue: '🗡️', wizard: '🧙', cleric: '✨' };
const PAD_Y = 606;
const JOY_R = 50;
const USE_BTN = { x: 330, y: PAD_Y, w: 106, h: 84 };
const ACT = (i: number) => ({ x: 12 + (i % 3) * 144, y: PAD_Y + Math.floor(i / 3) * 48, w: 136, h: 42 });

export function createDnd(): GenreRuntime {
  let session: CoopSession | null = null;
  let view: CoopView | null = null;
  let assets: DndAssets | null = null;
  let lastDt = 1 / 60;
  const ui = {
    dice: null as null | { nat: number; text: string; ok: boolean; t: number },
    log: [] as { text: string; color: string }[],
    banner: '',
    bannerT: 0,
    target: -1,
    joyT: 0,
    moved: false,
    seenResult: false,
    walk: null as null | { x: number; y: number; yaw: number; pend: number; lag: number },
  };

  /**
   * Exploration = free analog walking. Your hero moves continuously (wall collision, facing exactly
   * where the stick points); the authoritative sim follows cell by cell (one 'move' intent per cell
   * crossed). If the sim refuses a step (a door, a prompt, a fight starting) the hero eases back.
   */
  function freeWalk(s: CoopState, h: HeroState, mx: number, my: number, dt: number): void {
    const d = dungeonOf(s);
    if (!ui.walk || Math.hypot(ui.walk.x - h.x, ui.walk.y - h.y) > 1.6) ui.walk = { x: h.x, y: h.y, yaw: Math.atan2(DIRS[h.dir][0], DIRS[h.dir][1]), pend: 0, lag: 0 };
    const w = ui.walk;
    const R = 0.24;
    let bump = -1;
    const blocked = (x: number, y: number) => {
      for (const [ox, oy] of [[-R, -R], [R, -R], [-R, R], [R, R]]) {
        const cx = Math.round(x + ox);
        const cy = Math.round(y + oy);
        if (isWall(d, cx, cy)) return true;
        const m = s.monsters.find((q) => q.hp > 0 && q.x === cx && q.y === cy);
        if (m) return ((bump = m.id), true);
      }
      return false;
    };
    const SPEED = 2.0; // cells per second
    if (mx || my) {
      const nx = w.x + mx * SPEED * dt;
      if (!blocked(nx, w.y)) w.x = nx;
      const ny = w.y + my * SPEED * dt;
      if (!blocked(w.x, ny)) w.y = ny;
      w.yaw = Math.atan2(mx, my);
    }
    // the sim follows: one step per cell crossed (diagonals go through the open neighbour)
    const cx = Math.round(w.x);
    const cy = Math.round(w.y);
    w.pend -= dt;
    const dirOf = (dx: number, dy: number) => DIRS.findIndex(([a, b]) => a === dx && b === dy);
    if (w.pend <= 0) {
      const ddx = Math.sign(cx - h.x);
      const ddy = Math.sign(cy - h.y);
      if (ddx || ddy) {
        const dir = ddx && ddy ? (isWall(d, h.x + ddx, h.y) ? dirOf(0, ddy) : dirOf(ddx, 0)) : dirOf(ddx, ddy);
        session!.send({ t: 'move', dir });
        w.pend = 0.1;
      } else if (bump >= 0) {
        // pushing into a monster: step at it (the sim starts the fight)
        const m = s.monsters.find((q) => q.id === bump)!;
        const dir = dirOf(Math.sign(m.x - h.x), 0) >= 0 && m.y === h.y ? dirOf(Math.sign(m.x - h.x), 0) : m.x === h.x ? dirOf(0, Math.sign(m.y - h.y)) : -1;
        if (dir >= 0 && Math.abs(m.x - h.x) + Math.abs(m.y - h.y) === 1) (session!.send({ t: 'move', dir }), (w.pend = 0.3));
      }
    }
    // the sim lags behind for too long → it refused: ease back to the authoritative cell
    if (cx !== h.x || cy !== h.y) {
      w.lag += dt;
      if (w.lag > 0.7) {
        w.x += (h.x - w.x) * Math.min(1, dt * 8);
        w.y += (h.y - w.y) * Math.min(1, dt * 8);
      }
    } else w.lag = 0;
  }

  const say = (text: string, color = '#fff') => {
    ui.log.unshift({ text, color });
    ui.log.length = Math.min(ui.log.length, 3);
  };
  const st = (): CoopState | null => session?.state ?? null;
  const me = () => st()?.heroes.find((h) => h.id === session?.heroId);

  function screenOf(ref: Ref, h = 2.6) {
    return view?.projectActor(ref, h) ?? null;
  }

  function onEvent(ctx: GameContext, e: GameEvent): void {
    const s = st();
    switch (e.type) {
      case 'log':
        say(e.text, e.color);
        break;
      case 'banner':
        ui.banner = e.text;
        ui.bannerT = 4.5;
        break;
      case 'dice':
        ui.dice = { nat: e.nat, text: e.text, ok: e.ok, t: 2.4 };
        ctx.fx.sound('dice');
        break;
      case 'anim': {
        let face: { x: number; z: number } | undefined;
        if (e.face && s) {
          const f = e.face.k === 'h' ? s.heroes.find((h) => h.id === e.face!.id) : s.monsters.find((m) => m.id === (e.face as { id: number }).id);
          if (f) face = { x: f.x * 4, z: f.y * 4 };
        }
        view?.play(e.who, e.anim, face);
        break;
      }
      case 'dmg': {
        const p = screenOf(e.target);
        if (p) ctx.floatText(p.x, p.y - 6, `${e.crit ? 'CRIT ' : ''}-${e.amount}`, e.target.k === 'h' ? '#ff6b6b' : e.crit ? '#ffd166' : '#fff');
        if (e.target.k === 'h' && e.target.id === session?.heroId) ctx.fx.screenFlash(e.crit ? 0.35 : 0.18, '#ff2030');
        break;
      }
      case 'heal': {
        const p = screenOf(e.target);
        if (p) ctx.floatText(p.x, p.y - 6, `+${e.amount}`, '#80ed99');
        ctx.fx.sound('heal');
        break;
      }
      case 'fx': {
        const p = e.at ? screenOf(e.at, 1.4) : null;
        ctx.fx.feedback(e.tier, p?.x ?? VIEW_W / 2, p?.y ?? 400, { sound: e.sound as never, color: e.color });
        break;
      }
    }
  }

  function nearestMonsterAt(x: number, y: number): number {
    const s = st();
    if (!s || !view) return -1;
    let best = -1;
    let bd = 60;
    for (const m of s.monsters) {
      if (m.hp <= 0) continue;
      const p = view.projectActor({ k: 'm', id: m.id }, 1.4);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) (bd = d), (best = m.id);
    }
    return best;
  }

  function actions() {
    const h = me();
    if (!h) return [];
    return [...CLASSES[h.cls].actions.map((a) => ({ id: a.id, label: a.label, a })), { id: 'potion', label: `🧪 Potion ×${h.potions}`, a: null }, { id: 'end', label: '⏭ End turn', a: null }];
  }

  function usable(id: string): boolean {
    const h = me();
    const s = st();
    if (!h || !s || !isTurnOf(s, h.id) || h.down) return false;
    if (id === 'end') return true;
    if (id === 'potion') return h.potions > 0;
    const a = CLASSES[h.cls].actions.find((x) => x.id === id);
    if (!a) return false;
    if (h.level < (a.minLevel ?? 1)) return false;
    if (a.uses !== undefined && (h.uses[a.id] ?? a.uses) <= 0) return false;
    if (a.slot && !h.slots.some((n, i) => i + 1 >= a.slot! && n > 0)) return false;
    return true;
  }

  const rt: GenreRuntime = {
    defs: DND_PARAMS,
    usesDrag: true,
    renders3d: true,

    enter(ctx) {
      rt.exit?.();
      Object.assign(ui, { dice: null, log: [], banner: '', bannerT: 0, target: -1, joyT: 0, moved: false, seenResult: false, walk: null });
      const p = ctx.p;
      const playerId = (typeof localStorage !== 'undefined' && localStorage.getItem('mvrs.player.v1')) || 'player-local-0001';
      const meInit: HeroInit = {
        id: playerId, name: typeof localStorage !== 'undefined' ? playerName() : 'You', bot: false,
        sc: { str: p.str, dex: p.dex, con: p.con, int: p.int, wis: p.wis, cha: p.cha }, level: p.level, potions: p.potions, insp: p.inspiration,
      };
      session = openCoopSession(ctx.spec, meInit, typeof WebSocket === 'undefined' ? 0 : 2500);
      // dev-only e2e hook (inspect / drive the session from Playwright)
      if (import.meta.env?.DEV) Object.assign(globalThis, { __coop: () => session, __dndWalk: () => ui.walk });
      const canvas = showGlCanvas();
      if (canvas) {
        void loadDndAssets().then((a) => {
          assets = a;
          if (!session) return;
          view?.dispose();
          view = new CoopView(canvas, a);
          view.me = session.heroId;
          const r = canvas.parentElement!.getBoundingClientRect();
          view.resize(r.width, r.height);
        });
        if (assets && !view) {
          view = new CoopView(canvas, assets);
          view.me = session.heroId;
        }
      }
    },

    exit() {
      session?.close();
      session = null;
      view?.dispose();
      view = null;
      hideGlCanvas();
    },

    update(ctx, dt): GameResult | null {
      lastDt = dt;
      if (!session) return null;
      session.update(dt);
      for (const e of session.drain()) onEvent(ctx, e);
      if (ui.dice) ui.dice.t -= dt;
      if (ui.bannerT > 0) ui.bannerT -= dt;
      const s = st();
      if (!s) return null;
      if (view) view.me = session.heroId;
      const h = me();
      const myTurn = !!h && isTurnOf(s, h.id);
      const inp = ctx.input;

      // ---- taps: prompt, actions, use, targeting
      for (const c of inp.clicks) {
        if (s.prompt >= 0) {
          if (inRect(c, 30, 470, 180, 52)) session.send({ t: 'talk', yes: true });
          else if (inRect(c, 240, 470, 180, 52)) session.send({ t: 'talk', yes: false });
          continue;
        }
        if (s.mode === 'combat') {
          let hit = false;
          actions().forEach((a, i) => {
            const b = ACT(i);
            if (!inRect(c, b.x, b.y, b.w, b.h)) return;
            hit = true;
            if (!usable(a.id)) return void ctx.fx.sound('error');
            session!.send(a.id === 'end' ? { t: 'end' } : { t: 'act', id: a.id, target: ui.target >= 0 ? ui.target : undefined });
          });
          if (hit) continue;
          const m = nearestMonsterAt(c.x, c.y);
          if (m >= 0) {
            ui.target = m;
            ctx.fx.sound('click');
          }
          continue;
        }
        if (inRect(c, USE_BTN.x, USE_BTN.y, USE_BTN.w, USE_BTN.h)) session.send({ t: 'interact' });
        else {
          const m = nearestMonsterAt(c.x, c.y);
          if (m >= 0) session.send({ t: 'interact' });
        }
      }
      // ---- analog stick (floating: thumb down anywhere above the action bar) + WASD
      const kb = inp.keys;
      let mx = 0;
      let my = 0;
      if (inp.down && inp.oy < PAD_Y - 10 && inp.oy > PLAY_TOP) {
        const dx = inp.px - inp.ox;
        const dy = inp.py - inp.oy;
        const len = Math.hypot(dx, dy);
        const k = Math.min(1, len / JOY_R);
        if (k > 0.15) {
          const curve = Math.min(1, (k - 0.15) / 0.85) ** 1.2;
          mx = (dx / len) * curve;
          my = (dy / len) * curve;
        }
      }
      const kx = (kb.has('KeyD') || kb.has('ArrowRight') ? 1 : 0) - (kb.has('KeyA') || kb.has('ArrowLeft') ? 1 : 0);
      const ky = (kb.has('KeyS') ? 1 : 0) - (kb.has('KeyW') || kb.has('ArrowUp') ? 1 : 0);
      if (kx || ky) ((mx = kx / Math.hypot(kx, ky)), (my = ky / Math.hypot(kx, ky)));
      ui.joyT -= dt;
      if (s.mode === 'explore' && h && !h.down && !h.dead && s.prompt < 0) freeWalk(s, h, mx, my, dt);
      else {
        ui.walk = null;
        // combat: tactical 4-way grid steps (SRD movement), repeating while the stick is held
        if (myTurn && (mx || my) && ui.joyT <= 0) {
          session.send({ t: 'move', dir: Math.abs(mx) > Math.abs(my) ? (mx > 0 ? 1 : 3) : my > 0 ? 2 : 0 });
          ui.joyT = 0.3;
        }
      }
      if (view) view.walk = ui.walk;
      if (kb.has('KeyE')) (kb.delete('KeyE'), session.send({ t: 'interact' }));
      if (kb.has('Enter') && myTurn) (kb.delete('Enter'), session.send({ t: 'end' }));
      actions().forEach((a, i) => {
        const k = `Digit${i + 1}`;
        if (kb.has(k)) (kb.delete(k), usable(a.id) && session!.send(a.id === 'end' ? { t: 'end' } : { t: 'act', id: a.id, target: ui.target >= 0 ? ui.target : undefined }));
      });
      if (ui.target >= 0 && !(s.monsters.find((m) => m.id === ui.target)?.hp ?? 0)) ui.target = -1;

      ctx.fx.intensity = Math.max(ctx.fx.intensity * 0.98, s.mode === 'combat' ? 0.6 : 0.15);
      if (s.result && !ui.seenResult) {
        ui.seenResult = true;
        const won = s.result === 'won';
        return { won, perf: won ? 1 : Math.min(0.9, (s.visited.length - 1) / 4), summary: won ? `${ctx.spec.narrative.win} (+${s.gold} gold)` : 'The party has fallen…' };
      }
      return null;
    },

    progress() {
      const s = st();
      return s ? Math.min(1, (s.visited.length - 1) / 4) : 0;
    },

    draw(ctx, g) {
      const s = st();
      if (view && s && assets) {
        const cvs = view.canvas;
        const r = glSize();
        if (Math.abs(cvs.clientWidth - r.w) > 1 || cvs.width === 300) view.resize(r.w, r.h);
        view.sync(s, dungeonOf(s), lastDt);
        view.render(lastDt, ctx.fx.offX, ctx.fx.offY);
      } else {
        g.fillStyle = '#07060a';
        g.fillRect(0, 0, VIEW_W, 800);
        g.fillStyle = '#fff';
        g.font = 'bold 16px system-ui';
        g.textAlign = 'center';
        g.fillText(session?.mode === 'connecting' ? 'Finding a party…' : 'Loading the dungeon…', VIEW_W / 2, 390);
        bar(g, 125, 410, 200, 8, typeof document === 'undefined' ? 1 : progress(), ctx.spec.theme.accent);
        g.textAlign = 'left';
        if (!s) return;
      }
      if (!s) return;
      const h = me();
      const cur = current(s);

      // ---- nameplates (MMO convention): name + HP; threat colour; current-turn marker
      g.textAlign = 'center';
      for (const m of s.monsters) {
        if (m.hp <= 0) continue;
        const p = screenOf({ k: 'm', id: m.id }, m.tier === 'boss' ? 2.4 : 2.7);
        if (!p?.visible) continue;
        const col = m.calm ? '#80ed99' : m.engaged ? '#ff6b6b' : m.asleep ? '#8ecae6' : '#ffd166';
        g.font = `bold ${m.tier === 'boss' ? 13 : 11}px system-ui`;
        g.fillStyle = col;
        g.fillText(`${m.name}${m.tier === 'boss' ? ' 👑' : ''}${m.asleep && !m.awake ? ' 💤' : ''}`, p.x, p.y - 8);
        bar(g, p.x - 30, p.y - 4, 60, 5, m.hp / m.maxHp, col);
        if (m.id === ui.target) {
          g.strokeStyle = '#ffd166';
          g.lineWidth = 2;
          g.beginPath();
          g.arc(p.x, p.y + 50, 22, 0, Math.PI * 2);
          g.stroke();
        }
        if (cur?.k === 'm' && cur.id === m.id) (g.fillStyle = '#ffd166'), g.fillText('▼', p.x, p.y - 22);
      }
      for (const o of s.heroes) {
        if (o.dead) continue;
        const p = screenOf({ k: 'h', id: o.id }, 2.9);
        if (!p?.visible) continue;
        g.font = `bold 11px system-ui`;
        g.fillStyle = o.id === session?.heroId ? '#ffd166' : o.bot ? '#cfd8dc' : '#80ed99';
        g.fillText(o.down ? `${o.name} 💀` : o.name, p.x, p.y - 8);
        bar(g, p.x - 26, p.y - 4, 52, 4, o.hp / o.maxHp, '#80ed99');
        if (cur?.k === 'h' && cur.id === o.id) (g.fillStyle = '#ffd166'), g.fillText('▼', p.x, p.y - 22);
      }
      g.textAlign = 'left';

      // ---- party frames
      s.heroes.forEach((o, i) => {
        const y = 86 + i * 24;
        g.fillStyle = cur?.k === 'h' && cur.id === o.id && s.mode === 'combat' ? '#ffd16633' : '#0008';
        g.fillRect(8, y, 180, 21);
        g.font = '13px serif';
        g.fillStyle = '#fff';
        g.fillText(CLASS_GLYPH[o.cls], 12, y + 15);
        g.font = `bold 11px system-ui`;
        g.fillStyle = o.dead ? '#777' : o.id === session?.heroId ? '#ffd166' : o.bot ? '#cfd8dc' : '#80ed99';
        g.fillText(`${o.name.slice(0, 13)} L${o.level}`, 32, y + 11);
        bar(g, 32, y + 14, 100, 4, o.hp / o.maxHp, o.down ? '#ff6b6b' : '#80ed99');
        g.fillStyle = '#ffffffaa';
        g.font = '10px system-ui';
        g.fillText(`${Math.max(0, o.hp)}/${o.maxHp} AC${o.ac}`, 136, y + 18);
      });
      // ---- connection badge
      g.font = 'bold 11px system-ui';
      g.textAlign = 'right';
      g.fillStyle = session?.mode === 'online' ? '#80ed99' : '#cfd8dc';
      g.fillText(
        session?.mode === 'online' ? `🟢 Online · ${session.humans.length} player${session.humans.length === 1 ? '' : 's'} + ${4 - session.humans.length} bots` : session?.mode === 'offline' ? '⚪ Offline · bot party' : '…',
        VIEW_W - 10, 98,
      );
      g.textAlign = 'left';

      // ---- dice
      if (ui.dice && ui.dice.t > 0) {
        g.globalAlpha = Math.min(1, ui.dice.t * 2);
        g.fillStyle = '#000c';
        g.beginPath();
        g.roundRect(VIEW_W / 2 - 130, 196, 260, 44, 10);
        g.fill();
        g.fillStyle = ui.dice.nat === 20 ? '#ffd166' : ui.dice.nat === 1 ? '#ff6b6b' : ui.dice.ok ? '#80ed99' : '#ff9f9f';
        g.beginPath();
        for (let k = 0; k < 6; k++) g.lineTo(VIEW_W / 2 - 104 + Math.cos((k / 6) * 6.283) * 17, 218 + Math.sin((k / 6) * 6.283) * 17);
        g.fill();
        g.fillStyle = '#111';
        g.font = 'bold 15px system-ui';
        g.textAlign = 'center';
        g.fillText(String(ui.dice.nat), VIEW_W / 2 - 104, 223);
        g.textAlign = 'left';
        g.fillStyle = '#fff';
        g.font = 'bold 12px system-ui';
        g.fillText(ui.dice.text.slice(0, 32), VIEW_W / 2 - 80, 222);
        g.globalAlpha = 1;
      }
      // ---- banner + log
      if (ui.bannerT > 0) {
        g.globalAlpha = Math.min(1, ui.bannerT);
        g.fillStyle = '#000c';
        g.fillRect(0, 520, VIEW_W, 34);
        g.fillStyle = '#f4f1ea';
        g.font = '12px system-ui';
        g.textAlign = 'center';
        g.fillText(ui.banner.slice(0, 70), VIEW_W / 2, 541);
        g.textAlign = 'left';
        g.globalAlpha = 1;
      }
      ui.log.slice(0, 2).forEach((l, i) => {
        g.font = `${i ? '' : 'bold '}12px system-ui`;
        g.fillStyle = l.color;
        g.globalAlpha = i ? 0.6 : 1;
        g.fillText(l.text.slice(0, 64), 12, 572 - i * 16);
      });
      g.globalAlpha = 1;

      // ---- controls
      if (s.prompt >= 0) {
        button(g, 30, 470, 180, 52, '💬 Talk (CHA)', true, '#80ed99');
        button(g, 240, 470, 180, 52, '⚔ Fight', true, '#ff9f9f');
      }
      if (s.mode === 'combat') {
        const mine = !!h && isTurnOf(s, h.id);
        actions().forEach((a, i) => {
          const b = ACT(i);
          button(g, b.x, b.y, b.w, b.h, a.label, usable(a.id), a.id === 'end' ? '#cfd8dc' : ctx.spec.theme.accent);
        });
        if (!mine) {
          const who = cur?.k === 'h' ? s.heroes.find((o) => o.id === cur.id) : s.monsters.find((m) => cur && m.id === (cur as { id: number }).id);
          g.fillStyle = '#000b';
          g.fillRect(0, PAD_Y - 22, VIEW_W, 20);
          g.fillStyle = '#ffd166';
          g.font = 'bold 12px system-ui';
          g.fillText(h?.down ? '💀 You are down — death saves…' : `Waiting for ${who?.name ?? '…'}`, 12, PAD_Y - 8);
          if (cur?.k === 'h' && !s.heroes.find((o) => o.id === cur.id)?.bot) bar(g, 260, PAD_Y - 16, 180, 6, 1 - s.turnTime / HUMAN_TURN_SECONDS, '#ffd166');
        } else {
          g.fillStyle = '#ffd166';
          g.font = 'bold 12px system-ui';
          g.fillText(`Your turn · drag to step (${3 - (h?.steps ?? 0)} left) · tap a foe to target`, 12, PAD_Y - 8);
        }
      } else {
        g.fillStyle = '#ffffff55';
        g.beginPath();
        g.arc(80, 650, 40, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#fff';
        g.font = '12px system-ui';
        g.fillText('drag anywhere to walk', 130, 655);
        button(g, USE_BTN.x, USE_BTN.y, USE_BTN.w, USE_BTN.h, '✋ Use', true, '#ffd166');
      }
      const inp = ctx.input;
      if (inp.down && inp.oy < PAD_Y - 10 && inp.oy > PLAY_TOP) {
        // analog stick: ring + knob clamped to the rim
        g.strokeStyle = '#ffffff70';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(inp.ox, inp.oy, JOY_R, 0, Math.PI * 2);
        g.stroke();
        const dx = inp.px - inp.ox;
        const dy = inp.py - inp.oy;
        const l = Math.hypot(dx, dy);
        const k = l > JOY_R ? JOY_R / l : 1;
        g.fillStyle = '#ffffffa0';
        g.beginPath();
        g.arc(inp.ox + dx * k, inp.oy + dy * k, 20, 0, Math.PI * 2);
        g.fill();
      }
      void G;
    },

    status(ctx) {
      const s = st();
      if (!s) return 'connecting…';
      const left = Math.max(0, s.timeLimit - s.t).toFixed(0);
      return `${s.mode === 'combat' ? '⚔ combat' : '🧭 exploring'} · rooms ${Math.max(0, s.visited.length - 1)}/4 · ⏱ ${left}s${ctx.spec ? '' : ''}`;
    },
  };
  return rt;
}

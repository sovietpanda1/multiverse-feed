// ============================================================================
// Y: the live genres — one runtime template for all 12 real-time genres (D&D has its own).
//   sim (rules)      rt/sims/*        — authoritative on the server, or local with bots offline
//   transport        net/liveSession  — WebSocket rooms, analog input + commands
//   3D               three/rtView     — KayKit characters, per-genre maps and cameras
//   this file        phone controls → input, events → juice, the 2D HUD overlay
//
// Controls (input-systems skill): a FLOATING analog joystick — put a thumb down anywhere that
// isn't a button and drag; the vector is analog (speed ∝ tilt) with a radial deadzone, the base
// follows the thumb past its radius, and movement is camera-relative. Buttons work while the
// joystick is held (multi-touch). First/third person: the right half of the screen is a look pad.
// Your own avatar is predicted locally (same steer/move code as the sim) and reconciled with the
// authoritative state, so walking responds instantly even online.
// ============================================================================
import { COLS, ROWS, BOMB, EMPTY } from './match3';
import { paramsFor, type GenreId } from './params';
import { G, VIEW_H, VIEW_W, PLAY_TOP, bar, glyph, inRect, type GameContext, type GameResult, type GenreRuntime } from './runtime';
import { RT_SIMS } from '../rt/registry';
import { avatarOf, move, steer, type Button, type Ent, type PlayerInput, type RtEvent, type RtState } from '../rt/core';
import { openLiveSession, type LiveSession } from '../net/liveSession';
import { playerName } from '../net/coopSession';
import { loadDndAssets, progress as assetProgress, type DndAssets } from '../three/assets';
import { RtView } from '../three/rtView';
import { FlatView } from '../render/flatView';
import { loadTheme, themeFor, type LoadedTheme } from '../three/themes';
import { genesisSync } from '../genesis/engine';
import { genesisSimFor } from '../genesis/sim';
import { liveOutcome } from '../genesis/replay';
import { guideTarget, howToPlay, type HowTo } from '../genesis/howto';
import { decodeGenome, type GenomeView } from '../genesis/engine';
import { archNames } from '../genesis/sim';
import type { RtSim } from '../rt/core';

/** ?legacy=1 → the old hand-written sims (rt/sims/*) instead of Genesis-generated games */
export const LEGACY = typeof location !== 'undefined' && new URLSearchParams(location.search).get('legacy') === '1';
import { glSize, hideGlCanvas, showGlCanvas } from '../three/glCanvas';

const JOY_R = 52;
/** topdown camera distance per genre: open fields show more of the map */
const ZOOM: Partial<Record<GenreId, number>> = { battlegrounds: 1.1, sport: 1.3, tycoon: 1.45, simulation: 1.45, sandbox: 1.35 };
const BTN_BIG = 74;

let sharedView: RtView | null = null;
/** 2D fallback when WebGL is unavailable or the 3D assets fail (remembered for the whole visit) */
let sharedFlat: FlatView | null = null;
let webglBroken = false;
let sharedAssets: DndAssets | null = null;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  round?: boolean;
}

export function createLive(genre: GenreId): GenreRuntime {
  // the rules come from the spec: a Genesis genome (Rust/WASM VM) unless legacy mode
  let sim: RtSim = RT_SIMS[genre] ?? (RT_SIMS.roguelike as RtSim);
  let simSpecId = '';
  let session: LiveSession | null = null;
  let view: RtView | FlatView | null = null;
  /** bumps on every enter/exit: a world that finishes loading after the player left must not start a game */
  let epoch = 0;
  let lastDt = 1 / 60;
  let pred: Ent | null = null;
  let lastStateRef: RtState | null = null;
  // generated onboarding: the card before play, and the genome it was made from
  let gview: GenomeView | null = null;
  let howto: HowTo | null = null;
  let introT = -1;
  const ui = {
    log: [] as { text: string; color: string; t: number }[],
    banner: '',
    bannerT: 0,
    joy: -1,
    joyX: 0,
    joyY: 0,
    look: -1,
    lookLastX: 0,
    held: new Map<number, string>(),
    pulseA2: 0,
    pulseA1: 0,
    lookYaw: 0,
    lookInit: false,
    endT: -1,
    sel: -1,
    prevScores: [] as number[],
    hint: 4,
  };

  const st = (): RtState | null => session?.state ?? null;
  const meP = () => st()?.players.find((p) => p.id === session?.playerId);
  const meEnt = (): Ent | undefined => {
    const s = st();
    const p = meP();
    return s && p ? avatarOf(s, p) : undefined;
  };
  const say = (text: string, color = '#fff') => {
    ui.log.unshift({ text, color, t: 6 });
    ui.log.length = Math.min(ui.log.length, 4);
  };

  // ---------------------------------------------------------------- button layout
  function layout(buttons: Button[]): (Rect & { b: Button })[] {
    if (!buttons.length) return [];
    if (sim.usesJoystick && buttons.length <= 2) {
      // big round thumb buttons, bottom right (primary lowest, nearest the thumb)
      return buttons.map((b, i) => ({ b, x: VIEW_W - 18 - BTN_BIG - (i === 1 ? 64 : 0), y: VIEW_H - 112 - BTN_BIG - (i === 1 ? 70 : 0), w: BTN_BIG, h: BTN_BIG, round: true }));
    }
    const cols = buttons.length > 4 ? 4 : buttons.length;
    const rows = Math.ceil(buttons.length / cols);
    const w = (VIEW_W - 16 - (cols - 1) * 6) / cols;
    const h = 46;
    const top = VIEW_H - 100 - rows * (h + 6);
    return buttons.map((b, i) => ({ b, x: 8 + (i % cols) * (w + 6), y: top + Math.floor(i / cols) * (h + 6), w, h }));
  }

  const hitBtn = (rects: (Rect & { b: Button })[], x: number, y: number) =>
    rects.find((r) => (r.round ? Math.hypot(x - (r.x + r.w / 2), y - (r.y + r.h / 2)) < r.w / 2 + 8 : inRect({ x, y }, r.x, r.y, r.w, r.h)));

  function pressButton(ctx: GameContext, b: Button): void {
    if (!session) return;
    if (!b.enabled) return void ctx.fx.sound('error');
    if (b.id === 'a1') ui.pulseA1 = 0.12;
    else if (b.id === 'a2') ui.pulseA2 = 0.12;
    else {
      const [cmd, arg] = b.id.split(':');
      session.command(cmd, arg === undefined ? undefined : Number(arg));
    }
    ctx.fx.sound('click');
    ctx.fx.haptic(8);
  }

  // ---------------------------------------------------------------- events → juice
  function onEvent(ctx: GameContext, e: RtEvent): void {
    view?.event(e);
    const s = st();
    switch (e.type) {
      case 'log':
        say(e.text, e.color);
        break;
      case 'banner':
        ui.banner = e.text;
        ui.bannerT = 3;
        ctx.fx.sound('levelup');
        break;
      case 'dmg': {
        const p = view?.projectEnt(e.id, 2.3);
        const me = meEnt();
        if (p?.visible) ctx.floatText(p.x, p.y, e.amount < 0 ? `+${-e.amount}` : `${e.crit ? 'CRIT ' : ''}-${e.amount}`, e.amount < 0 ? '#ffd166' : me && e.id === me.id ? '#ff6b6b' : e.crit ? '#ffd166' : '#fff');
        if (me && e.id === me.id && e.amount > 0) {
          ctx.fx.screenFlash(0.16, '#ff2030');
          ctx.fx.haptic(25);
        }
        break;
      }
      case 'fx': {
        // only juice what's near you (a royale with 10 players would otherwise shake forever)
        const me = meEnt();
        const near = !me || Math.hypot(e.x - me.x, e.y - me.y) < 9 || sim.camera === 'overview' || sim.camera === 'board';
        if (!near) break;
        const p = view?.projectCell(e.x, e.y, 1) ?? { x: VIEW_W / 2, y: 420, visible: true };
        ctx.fx.feedback(e.tier, p.x, p.y, { sound: e.sound as never, color: e.color });
        break;
      }
      default:
        void s;
    }
  }

  // ---------------------------------------------------------------- controls
  function readControls(ctx: GameContext, dt: number): PlayerInput {
    const s = st()!;
    const inp = ctx.input;
    const rects = layout(sim.buttons(s, session!.playerId));
    const fp = sim.camera === 'first' || sim.camera === 'third';
    // forget fingers that lifted
    const alive = new Set(inp.touches.map((t) => t.id));
    for (const id of [...ui.held.keys()]) if (!alive.has(id)) ui.held.delete(id);
    if (!alive.has(ui.joy)) ui.joy = -1;
    if (!alive.has(ui.look)) ui.look = -1;
    // assign new fingers: button > look pad > joystick
    for (const t of inp.touches) {
      if (t.id === ui.joy || t.id === ui.look || ui.held.has(t.id)) continue;
      if (t.oy < PLAY_TOP) continue;
      const hb = hitBtn(rects, t.ox, t.oy);
      if (hb) {
        ui.held.set(t.id, hb.b.id);
        if (hb.b.id === 'a1' || hb.b.id === 'a2') ctx.fx.haptic(8);
        continue;
      }
      if (fp && t.ox > VIEW_W * 0.5 && ui.look < 0) {
        ui.look = t.id;
        ui.lookLastX = t.x;
        continue;
      }
      if (sim.usesJoystick && ui.joy < 0) ui.joy = t.id;
    }
    // taps on buttons (commands fire on tap; a1/a2 also pulse so a quick tap is never lost)
    for (const c of inp.clicks) {
      const hb = hitBtn(rects, c.x, c.y);
      if (hb) pressButton(ctx, hb.b);
    }
    // joystick vector (floating base that follows the thumb)
    let mx = 0;
    let my = 0;
    const jt = inp.touches.find((t) => t.id === ui.joy);
    if (jt) {
      let dx = jt.x - jt.ox;
      let dy = jt.y - jt.oy;
      const l = Math.hypot(dx, dy);
      if (l > JOY_R) {
        jt.ox += (dx / l) * (l - JOY_R);
        jt.oy += (dy / l) * (l - JOY_R);
        dx = jt.x - jt.ox;
        dy = jt.y - jt.oy;
      }
      ui.joyX = jt.ox;
      ui.joyY = jt.oy;
      const k = Math.hypot(dx, dy) / JOY_R;
      // response curve: precise near the centre, full speed at the rim
      const curve = k < 0.15 ? 0 : Math.min(1, (k - 0.15) / 0.85) ** 1.3;
      const len = Math.hypot(dx, dy) || 1;
      mx = (dx / len) * curve;
      my = (dy / len) * curve;
    }
    // keyboard (desktop testing)
    const kb = inp.keys;
    const kx = (kb.has('KeyD') || kb.has('ArrowRight') ? 1 : 0) - (kb.has('KeyA') || kb.has('ArrowLeft') ? 1 : 0);
    const ky = (kb.has('KeyS') || kb.has('ArrowDown') ? 1 : 0) - (kb.has('KeyW') || kb.has('ArrowUp') ? 1 : 0);
    if (kx || ky) {
      const l = Math.hypot(kx, ky);
      mx = kx / l;
      my = ky / l;
    }
    // look pad (first / third person)
    const lt = inp.touches.find((t) => t.id === ui.look);
    if (lt) {
      ui.lookYaw -= (lt.x - ui.lookLastX) * 0.0095;
      ui.lookLastX = lt.x;
    }
    if (kb.has('KeyQ')) ui.lookYaw += dt * 2.6;
    if (kb.has('KeyE')) ui.lookYaw -= dt * 2.6;
    // camera-relative movement
    if (fp) {
      const L = ui.lookYaw;
      const fx = Math.sin(L);
      const fy = Math.cos(L);
      const wx = fx * -my + -fy * mx;
      const wy = fy * -my + fx * mx;
      mx = wx;
      my = wy;
    }
    const heldIds = new Set(ui.held.values());
    ui.pulseA1 -= dt;
    ui.pulseA2 -= dt;
    return {
      mx, my,
      a1: heldIds.has('a1') || ui.pulseA1 > 0 || kb.has('Space'),
      a2: heldIds.has('a2') || ui.pulseA2 > 0 || kb.has('ShiftLeft') || kb.has('KeyF'),
      ...(fp ? { aim: ((ui.lookYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) } : {}),
    };
  }

  /** client-side prediction of your own avatar (same steer + move as the sim), softly reconciled */
  function predict(s: RtState, input: PlayerInput, dt: number): void {
    const me = meEnt();
    if (!me || me.dead || !sim.usesJoystick || sim.predict === false) {
      pred = null;
      return;
    }
    if (!pred || Math.hypot(pred.x - me.x, pred.y - me.y) > 1.6) pred = { ...me };
    if (s !== lastStateRef) {
      // new authoritative data: pull toward it (server state is ~1 RTT behind our input)
      pred.x += (me.x - pred.x) * 0.25;
      pred.y += (me.y - pred.y) * 0.25;
      pred.speed = me.speed;
      lastStateRef = s;
    }
    steer(pred, input, pred.speed, dt);
    move(s, pred, dt);
    if (input.aim !== undefined) pred.yaw = input.aim;
  }

  // ---------------------------------------------------------------- puzzle (board camera) helpers
  const PZ = { cell: 50, ox: (VIEW_W - COLS * 50) / 2, oy: 296 };
  function puzzleInput(ctx: GameContext): void {
    const s = st()!;
    const me = meP();
    if (!me) return;
    const cellAt = (x: number, y: number) => {
      const c = Math.floor((x - PZ.ox) / PZ.cell);
      const r = Math.floor((y - PZ.oy) / PZ.cell);
      return c >= 0 && r >= 0 && c < COLS && r < ROWS ? r * COLS + c : -1;
    };
    for (const f of ctx.input.flicks) {
      const a = cellAt(f.x0, f.y0);
      const dx = f.x1 - f.x0;
      const dy = f.y1 - f.y0;
      if (a < 0 || Math.hypot(dx, dy) < 18) continue;
      const b = Math.abs(dx) > Math.abs(dy) ? a + Math.sign(dx) : a + Math.sign(dy) * COLS;
      if (b < 0 || b >= COLS * ROWS || (Math.abs(dx) > Math.abs(dy) && Math.floor(b / COLS) !== Math.floor(a / COLS))) continue;
      session!.command('swap', a * 64 + b);
      ctx.fx.sound('swap');
      ui.sel = -1;
      ui.hint = 0;
    }
    for (const c of ctx.input.clicks) {
      const i = cellAt(c.x, c.y);
      if (i < 0) continue;
      if (ui.sel >= 0 && i !== ui.sel) {
        session!.command('swap', ui.sel * 64 + i);
        ctx.fx.sound('swap');
        ui.sel = -1;
      } else ui.sel = i === ui.sel ? -1 : i;
    }
    void s;
  }

  /** the puzzle has no avatars: give each racer a character on a little stage above the boards */
  function puzzleStage(s: RtState): RtState {
    const ents: Ent[] = s.players.map((p, i) => ({
      id: 9000 + i, kind: 'avatar', look: (['fighter', 'rogue', 'wizard', 'cleric'] as const)[i % 4], name: p.name, team: i, owner: p.id,
      x: 1.6 + i * 1.25, y: 1.2, vx: 0, vy: 0, yaw: 0, r: 0.35, hp: 1, maxHp: 1, speed: 0, dmg: 0, cd: 0, t: 0, scale: 1, tag: 0, dead: false,
    }));
    return { ...s, ents, map: { w: 7, h: 3, solid: new Array(21).fill(0), kind: 'arena' } };
  }

  function drawPuzzle(ctx: GameContext, g: CanvasRenderingContext2D, s: RtState): void {
    const me = meP();
    if (!me) return;
    const idx = me.data.idx;
    const grid = s.arr[`g${idx}`];
    const sp = s.arr[`s${idx}`];
    const { cell, ox, oy } = PZ;
    g.fillStyle = '#0b0d18e6';
    g.beginPath();
    g.roundRect(ox - 8, oy - 8, COLS * cell + 16, ROWS * cell + 16, 14);
    g.fill();
    for (let i = 0; i < COLS * ROWS; i++) {
      const x = ox + (i % COLS) * cell;
      const y = oy + Math.floor(i / COLS) * cell;
      g.fillStyle = (Math.floor(i / COLS) + (i % COLS)) % 2 ? '#ffffff10' : '#ffffff06';
      g.fillRect(x, y, cell, cell);
      if (i === ui.sel) {
        g.strokeStyle = ctx.spec.theme.accent;
        g.lineWidth = 3;
        g.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
      }
      const v = grid[i];
      if (v === EMPTY) continue;
      glyph(g, v === BOMB ? '💣' : ctx.glyphs[G.LOOT + v], x + cell / 2, y + cell / 2 + 2, cell * 0.7);
      if (sp[i]) {
        g.strokeStyle = '#fff';
        g.lineWidth = 3;
        g.beginPath();
        if (sp[i] === 1) (g.moveTo(x + 6, y + cell - 7), g.lineTo(x + cell - 6, y + cell - 7));
        else (g.moveTo(x + cell - 7, y + 6), g.lineTo(x + cell - 7, y + cell - 6));
        g.stroke();
      }
    }
    // nameplates + live scores over each racer
    s.players.forEach((p, i) => {
      const pp = view?.projectEnt(9000 + i, 2.25);
      const x = pp?.visible ? pp.x : 60 + i * 110;
      const y = pp?.visible ? pp.y : 240;
      g.textAlign = 'center';
      g.font = 'bold 13px system-ui';
      g.fillStyle = p.id === me.id ? '#ffd166' : '#fff';
      g.fillText(`${p.name.slice(0, 9)}`, x, y - 16);
      g.font = 'bold 15px system-ui';
      g.fillText(`${p.score}`, x, y);
      bar(g, x - 30, y + 5, 60, 5, p.score / Math.max(1, s.data.target), p.id === me.id ? '#ffd166' : '#8ecae6');
      g.textAlign = 'left';
    });
  }

  // ---------------------------------------------------------------- runtime
  const rt: GenreRuntime = {
    defs: paramsFor(genre),
    usesDrag: true,
    renders3d: true,
    multiTouch: true,

    enter(ctx) {
      rt.exit?.();
      Object.assign(ui, { log: [], banner: '', bannerT: 0, joy: -1, look: -1, held: new Map(), pulseA1: 0, pulseA2: 0, lookInit: false, endT: -1, sel: -1, prevScores: [], hint: 4 });
      gview = ctx.spec.genome && !LEGACY ? decodeGenome(ctx.spec.genome) : null;
      howto = gview ? howToPlay(gview, archNames(ctx.spec, gview)) : null;
      introT = howto ? 3.5 : -1;
      pred = null;
      lastStateRef = null;
      sim = !LEGACY && ctx.spec.genome && genesisSync() ? genesisSimFor(ctx.spec) : RT_SIMS[genre] ?? (RT_SIMS.roguelike as RtSim);
      simSpecId = ctx.spec.id;
      const hasDom = typeof localStorage !== 'undefined';
      const id = (hasDom && localStorage.getItem('mvrs.player.v1')) || 'player-local-0001';
      const my = ++epoch;
      // the game (and its clock) starts only once the player can SEE the world
      const start = () => {
        if (my !== epoch || session) return;
        session = openLiveSession(sim, ctx.spec, { id, name: hasDom ? playerName() : 'You', bot: false, p: { ...ctx.p } }, typeof WebSocket === 'undefined' ? 0 : 2500);
      };
      if (import.meta.env?.DEV) (globalThis as unknown as { __live: () => LiveSession | null }).__live = () => session;
      const flat = () => {
        hideGlCanvas();
        sharedFlat ??= new FlatView();
        sharedFlat.setTheme(themeFor(ctx.spec));
        view = sharedFlat;
        view.mode = sim.camera;
        start();
      };
      const canvas = webglBroken ? null : showGlCanvas();
      if (typeof document === 'undefined') start(); // headless (tests, server-side tools)
      else if (!canvas) flat();
      else {
        // the game's world (from its topics) loads alongside the characters; a world that fails
        // to load falls back to the original dungeon look instead of blocking the game
        const world = loadTheme(themeFor(ctx.spec)).catch(() => null);
        Promise.all([loadDndAssets(), world])
          .then(([a, theme]) => {
            sharedAssets = a;
            if (my !== epoch) return;
            if (!sharedView) sharedView = new RtView(canvas, a); // throws without WebGL
            view = sharedView;
            view.theme = theme as LoadedTheme | null;
            view.mode = sim.camera;
            const r = glSize();
            view.resize(r.w, r.h);
            start();
          })
          .catch((err) => {
            console.warn('[live] 3D view unavailable → 2D view', err);
            webglBroken = true;
            if (my === epoch) flat();
          });
      }
    },

    exit() {
      epoch++;
      session?.close();
      session = null;
      view?.clear(); // keep the renderer (one WebGL context for the whole feed)
      view = null;
      hideGlCanvas();
    },

    update(ctx, dt): GameResult | null {
      lastDt = dt;
      if (!session) return null;
      // the how-to card: a fresh, generated game is explained before it starts (offline it is
      // paused; a tap or 3.5 s starts it). Taps used to dismiss it never reach the controls.
      if (introT > 0 && session.state) {
        introT -= dt;
        // a room someone else is already playing cannot wait — keep the card short there
        if (ctx.input.clicks.length || (session.mode === 'online' && session.state.t > 0.5 && introT < 2)) introT = 0;
        ctx.input.clicks.length = 0;
        if (introT <= 0) session.ready?.();
        if (session.mode === 'online') session.update(dt);
        return null;
      }
      session.update(dt);
      // online, the room runs ITS generated game (not the one this feed slot generated):
      // controls, HUD and camera must follow the room's genome
      if (session.mode === 'online' && session.spec?.genome && session.spec.id !== simSpecId && genesisSync()) {
        sim = genesisSimFor(session.spec);
        simSpecId = session.spec.id;
        if (view) view.mode = sim.camera;
        ctx.showSpec?.(session.spec);
        gview = decodeGenome(session.spec.genome);
        howto = howToPlay(gview, archNames(session.spec, gview));
        // joined a room running another game: dress it in that game's world
        const roomSpec = session.spec;
        void loadTheme(themeFor(roomSpec)).then((t) => {
          if (view instanceof RtView && session?.spec?.id === roomSpec.id) view.theme = t;
        }).catch(() => undefined);
      }
      for (const e of session.drain()) onEvent(ctx, e);
      for (const l of ui.log) l.t -= dt;
      if (ui.bannerT > 0) ui.bannerT -= dt;
      ui.hint -= dt * (ui.hint > 0 ? 0.25 : 0);
      const s = st();
      if (!s) return null;
      const me = meEnt();
      if (!ui.lookInit && me) {
        ui.lookYaw = Math.atan2(s.map.w / 2 - me.x, s.map.h / 2 - me.y);
        ui.lookInit = true;
      }
      if (sim.camera === 'board') puzzleInput(ctx);
      const input = readControls(ctx, dt);
      session.input(input);
      predict(s, input, dt);
      // cheer when a racer's score jumps (puzzle) — the stage reacts to combos
      if (sim.camera === 'board' && view) {
        s.players.forEach((p, i) => {
          if (p.score - (ui.prevScores[i] ?? 0) >= 60) view!.event({ type: 'anim', id: 9000 + i, anim: 'cheer' });
          ui.prevScores[i] = p.score;
        });
      }
      if (s.result) {
        if (ui.endT < 0) {
          ui.endT = 2.2;
          ui.banner = liveOutcome(s, session.playerId).afk ? 'Your team won — you were away' : s.result.text;
          ui.bannerT = 3;
          const meAv = meEnt();
          if (view && meAv && !meAv.dead) view.event({ type: 'anim', id: meAv.id, anim: s.result.won.includes(session.playerId) ? 'cheer' : 'hit' });
        }
        ui.endT -= dt;
        if (ui.endT <= 0) {
          // one formula with the server's replay verifier (genesis/replay.ts)
          const { won, perf, afk } = liveOutcome(s, session.playerId);
          const online = session.mode === 'online' && session.spec ? { online: true, spec: session.spec } : {};
          return { won, perf, summary: afk ? 'You were away — your team carried this one (no XP).' : s.result.text, ...online };
        }
      }
      return null;
    },

    inputLog() {
      return session?.inputLog?.() ?? null;
    },

    onlineSpec() {
      return session?.mode === 'online' ? session.spec : null;
    },

    progress() {
      const s = st();
      return s ? Math.min(1, s.t / s.timeLimit) : 0;
    },

    draw(ctx, g) {
      const s = st();
      const me = meP();
      if (view && s && (sharedAssets || view instanceof FlatView)) {
        if (view instanceof FlatView) view.target = g;
        else {
          const r = glSize();
          if (Math.abs(view.canvas.clientWidth - r.w) > 1 || view.canvas.width === 300) view.resize(r.w, r.h);
        }
        view.mode = sim.camera;
        view.zoom = ZOOM[genre] ?? 1;
        view.lookYaw = ui.lookYaw;
        const shown = sim.camera === 'board' ? puzzleStage(s) : s;
        const myEnt = sim.camera === 'board' ? 9000 + (me?.data.idx ?? 0) : me?.ent ?? -1;
        const p = pred && !pred.dead ? { x: pred.x, y: pred.y, yaw: Math.hypot(pred.vx, pred.vy) > 0.05 || ui.look >= 0 || sim.camera !== 'topdown' ? pred.yaw : meEnt()?.yaw ?? pred.yaw } : null;
        view.sync(shown, { ent: myEnt, team: me?.team ?? 0, pred: sim.camera === 'board' ? null : p }, lastDt, session?.mode === 'online' ? Math.min(0.12, session.age) : 0);
        view.render(lastDt, shown, ctx.fx.offX, ctx.fx.offY);
      } else {
        g.fillStyle = '#0b0d18';
        g.fillRect(0, 0, VIEW_W, VIEW_H);
        g.fillStyle = '#fff';
        g.font = 'bold 16px system-ui';
        g.textAlign = 'center';
        g.fillText(session?.mode === 'connecting' ? 'Finding players…' : 'Loading the world…', VIEW_W / 2, 390);
        bar(g, 125, 410, 200, 8, typeof document === 'undefined' ? 1 : assetProgress(), ctx.spec.theme.accent);
        g.textAlign = 'left';
        if (!s) return;
      }
      if (sim.camera === 'board') drawPuzzle(ctx, g, s);
      else drawWorldHud(g, s);
      if (introT <= 0) drawGuide(g, s);
      drawHud(ctx, g, s);
      if (introT > 0 && howto) drawHowTo(ctx, g, howto);
    },

    status(ctx) {
      const s = st();
      if (!s || !session) return 'connecting…';
      return `${session.mode === 'online' ? `🌐 ${session.humans.length} online` : '🤖 vs bots'} · ${sim.hud(s, session.playerId)[0] ?? ''}`.slice(0, 80) + (ctx ? '' : '');
    },
  };

  /** where to go: a bouncing marker over the target, or an arrow at the screen edge toward it */
  function drawGuide(g: CanvasRenderingContext2D, s: RtState): void {
    if (!view || !gview || !session || s.result) return;
    const t = guideTarget(gview, s, session.playerId);
    const meE = meEnt();
    if (!t || !meE) return;
    const tp = view.projectEnt(t.id, t.kind === 'building' ? 3 : 2.6) ?? view.projectCell(t.x, t.y, 1.5);
    const mp = view.projectEnt(meE.id, 1.2) ?? { x: VIEW_W / 2, y: 520, visible: true };
    const top = PLAY_TOP + 80;
    const bottom = VIEW_H - 120;
    const onScreen = tp.visible && tp.x > 16 && tp.x < VIEW_W - 16 && tp.y > top && tp.y < bottom;
    const pulse = Math.sin(performance.now() / 160);
    g.save();
    if (onScreen) {
      // bouncing chevron above the target
      const y = tp.y - 14 + pulse * 4;
      g.fillStyle = '#ffd166';
      g.strokeStyle = '#000000aa';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(tp.x - 9, y - 10);
      g.lineTo(tp.x + 9, y - 10);
      g.lineTo(tp.x, y);
      g.closePath();
      g.fill();
      g.stroke();
    } else {
      // an arrow on the screen edge, pointing from you toward the target
      const ang = Math.atan2(tp.y - mp.y, tp.x - mp.x);
      const cx = VIEW_W / 2;
      const cy = (top + bottom) / 2;
      const rx = VIEW_W / 2 - 26;
      const ry = (bottom - top) / 2 - 10;
      const k = Math.min(rx / Math.abs(Math.cos(ang) || 1e-6), ry / Math.abs(Math.sin(ang) || 1e-6));
      const x = cx + Math.cos(ang) * k;
      const y = cy + Math.sin(ang) * k;
      g.translate(x, y);
      g.rotate(ang);
      g.globalAlpha = 0.75 + 0.25 * pulse;
      g.fillStyle = '#ffd166';
      g.strokeStyle = '#000000aa';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(14, 0);
      g.lineTo(-8, -11);
      g.lineTo(-3, 0);
      g.lineTo(-8, 11);
      g.closePath();
      g.fill();
      g.stroke();
    }
    g.restore();
  }

  /** the generated "how to play" card */
  function drawHowTo(ctx: GameContext, g: CanvasRenderingContext2D, h: HowTo): void {
    const x = 22;
    const w = VIEW_W - 44;
    const lines = h.rules.length + h.controls.length;
    const hgt = 128 + lines * 22;
    const y = Math.max(PLAY_TOP + 60, (VIEW_H - hgt) / 2 - 20);
    g.save();
    g.fillStyle = '#000000b8';
    g.fillRect(0, PLAY_TOP, VIEW_W, VIEW_H - PLAY_TOP);
    g.fillStyle = '#12151dee';
    g.strokeStyle = ctx.spec.theme.accent;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(x, y, w, hgt, 16);
    g.fill();
    g.stroke();
    g.textAlign = 'center';
    g.fillStyle = ctx.spec.theme.accent;
    g.font = 'bold 12px system-ui';
    g.fillText('HOW TO PLAY · a brand-new generated game', VIEW_W / 2, y + 24);
    g.fillStyle = '#fff';
    g.font = 'bold 19px system-ui';
    g.fillText(h.goal, VIEW_W / 2, y + 52, w - 24);
    g.textAlign = 'left';
    let ly = y + 84;
    g.font = '14px system-ui';
    for (const r of h.rules) {
      g.fillStyle = '#ffe9b0';
      g.fillText(r, x + 18, ly, w - 36);
      ly += 22;
    }
    ly += 6;
    g.font = '13px system-ui';
    for (const c of h.controls) {
      g.fillStyle = '#ffffffb0';
      g.fillText(c, x + 18, ly, w - 36);
      ly += 22;
    }
    // countdown bar + tap hint
    g.fillStyle = '#ffffff22';
    g.fillRect(x + 18, y + hgt - 26, w - 36, 5);
    g.fillStyle = ctx.spec.theme.accent;
    g.fillRect(x + 18, y + hgt - 26, (w - 36) * Math.max(0, introT / 3.5), 5);
    g.textAlign = 'center';
    g.font = 'bold 12px system-ui';
    g.fillStyle = '#ffffffcc';
    g.fillText('tap to start', VIEW_W / 2, y + hgt - 8);
    g.restore();
  }

  /** nameplates + health bars over bodies, stock over tycoon stations */
  function drawWorldHud(g: CanvasRenderingContext2D, s: RtState): void {
    if (!view) return;
    const me = meP();
    g.textAlign = 'center';
    for (const e of s.ents) {
      if (e.dead) continue;
      const body = e.kind === 'avatar' || e.kind === 'mob' || (e.kind === 'unit' && s.genre === 'rts') || (e.kind === 'building' && e.maxHp > 1);
      const station = e.kind === 'building' && s.genre === 'tycoon';
      if (!body && !station) continue;
      const p = view.projectEnt(e.id, e.kind === 'building' ? 2.6 : 2.3);
      if (!p?.visible || p.y < PLAY_TOP + 40 || p.y > VIEW_H - 40) continue;
      if (station) {
        if (e.owner !== me?.id) continue;
        g.font = 'bold 12px system-ui';
        g.fillStyle = e.tag === 0 ? '#ffffffaa' : '#ffd166';
        g.fillText(e.tag === 0 ? '🔒 locked' : `Lv${e.tag} · 📦 ${Math.floor(e.hp)}`, p.x, p.y);
        continue;
      }
      const mine = me && e.id === me.ent;
      const w = e.kind === 'mob' && e.scale > 1.4 ? 70 : e.kind === 'unit' ? 26 : 40;
      if (e.hp < e.maxHp || e.kind === 'avatar' || e.kind === 'building') bar(g, p.x - w / 2, p.y, w, 4, e.hp / e.maxHp, mine ? '#80ed99' : e.kind === 'mob' || (me && e.team !== me.team) ? '#ef476f' : '#4fc3f7');
      if (e.kind === 'avatar' || (e.kind === 'mob' && e.scale > 1.4) || e.kind === 'building') {
        g.font = mine ? 'bold 12px system-ui' : '11px system-ui';
        g.fillStyle = mine ? '#ffd166' : '#ffffffd0';
        g.fillText(mine ? 'YOU' : e.name.slice(0, 12), p.x, p.y - 5);
      }
      if (s.genre === 'rpg' && e.kind === 'avatar') {
        const pl = s.players.find((q) => q.ent === e.id);
        bar(g, p.x - w / 2, p.y + 6, w, 3, pl?.data.atb ?? 0, (pl?.data.atb ?? 0) >= 1 ? '#ffd166' : '#a0a0a0');
      }
    }
    g.textAlign = 'left';
  }

  function drawHud(ctx: GameContext, g: CanvasRenderingContext2D, s: RtState): void {
    if (!session) return;
    const lines = sim.hud(s, session.playerId);
    // top info pill
    g.fillStyle = '#000000a0';
    g.beginPath();
    g.roundRect(8, PLAY_TOP + 4, VIEW_W - 16, 46, 12);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 14px system-ui';
    g.fillText(lines[0] ?? '', 18, PLAY_TOP + 23, VIEW_W - 36);
    g.font = '12px system-ui';
    g.fillStyle = '#ffffffcc';
    g.fillText(lines[1] ?? '', 18, PLAY_TOP + 41, VIEW_W - 36);
    // connection badge
    g.font = 'bold 11px system-ui';
    const badge = session.mode === 'online' ? `🌐 LIVE · ${session.humans.length} player${session.humans.length === 1 ? '' : 's'}` : session.mode === 'offline' ? '🤖 offline · bots' : '… connecting';
    const bw = g.measureText(badge).width + 14;
    g.fillStyle = session.mode === 'online' ? '#06d6a0cc' : '#ffffff30';
    g.beginPath();
    g.roundRect(VIEW_W - bw - 8, PLAY_TOP + 54, bw, 18, 9);
    g.fill();
    g.fillStyle = '#fff';
    g.fillText(badge, VIEW_W - bw - 1, PLAY_TOP + 67);
    // my health (bottom left, above the joystick zone)
    const me = meEnt();
    if (me && sim.camera !== 'board') {
      bar(g, 12, PLAY_TOP + 58, 150, 9, me.hp / me.maxHp, me.hp / me.maxHp < 0.3 ? '#ef476f' : '#80ed99');
      if (me.dead) {
        g.fillStyle = '#000a';
        g.fillRect(0, 360, VIEW_W, 60);
        g.fillStyle = '#fff';
        g.font = 'bold 18px system-ui';
        g.textAlign = 'center';
        g.fillText('Down! Respawning…', VIEW_W / 2, 396);
        g.textAlign = 'left';
      }
    }
    // log
    g.font = '12px system-ui';
    ui.log.forEach((l, i) => {
      if (l.t <= 0) return;
      g.globalAlpha = Math.min(1, l.t);
      g.fillStyle = l.color;
      g.fillText(l.text.slice(0, 48), 12, PLAY_TOP + 92 + i * 16);
      g.globalAlpha = 1;
    });
    // banner
    if (ui.bannerT > 0 && ui.banner) {
      g.globalAlpha = Math.min(1, ui.bannerT);
      g.fillStyle = '#000000b0';
      g.fillRect(0, 250, VIEW_W, 54);
      g.fillStyle = ctx.spec.theme.accent;
      g.font = 'bold 21px system-ui';
      g.textAlign = 'center';
      g.fillText(ui.banner, VIEW_W / 2, 285, VIEW_W - 20);
      g.textAlign = 'left';
      g.globalAlpha = 1;
    }
    // buttons
    const held = new Set(ui.held.values());
    for (const r of layout(sim.buttons(s, session.playerId))) {
      const on = held.has(r.b.id);
      g.fillStyle = !r.b.enabled ? '#ffffff22' : on ? '#ffffff' : r.round ? `${ctx.spec.theme.accent}dd` : '#ffffffd8';
      g.beginPath();
      if (r.round) g.arc(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, 0, Math.PI * 2);
      else g.roundRect(r.x, r.y, r.w, r.h, 12);
      g.fill();
      g.fillStyle = r.b.enabled ? '#111' : '#ffffff88';
      g.font = `bold ${r.round ? 12 : 13}px system-ui`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const words = r.b.label.split(' ');
      if (r.round && words.length > 1) {
        g.font = '22px system-ui';
        g.fillText(words[0], r.x + r.w / 2, r.y + r.h / 2 - 9);
        g.font = 'bold 11px system-ui';
        g.fillText(words.slice(1).join(' ').slice(0, 12), r.x + r.w / 2, r.y + r.h / 2 + 15);
      } else g.fillText(r.b.label, r.x + r.w / 2, r.y + r.h / 2 + 1, r.w - 8);
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
    }
    // joystick (floating) / hint where to put the thumb
    const jt = ctx.input.touches.find((t) => t.id === ui.joy);
    if (sim.usesJoystick) {
      if (jt) {
        g.strokeStyle = '#ffffff70';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(ui.joyX, ui.joyY, JOY_R, 0, Math.PI * 2);
        g.stroke();
        const dx = jt.x - ui.joyX;
        const dy = jt.y - ui.joyY;
        const l = Math.hypot(dx, dy);
        const k = l > JOY_R ? JOY_R / l : 1;
        g.fillStyle = '#ffffffa0';
        g.beginPath();
        g.arc(ui.joyX + dx * k, ui.joyY + dy * k, 22, 0, Math.PI * 2);
        g.fill();
      } else if (s.t < 8) {
        const rects = layout(sim.buttons(s, session.playerId));
        const hy = Math.min(VIEW_H - 180, ...rects.filter((r) => !r.round).map((r) => r.y - JOY_R - 16));
        g.strokeStyle = '#ffffff40';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(100, hy, JOY_R, 0, Math.PI * 2);
        g.stroke();
        g.fillStyle = '#ffffffb0';
        g.font = '12px system-ui';
        g.textAlign = 'center';
        g.fillText(sim.camera === 'first' || sim.camera === 'third' ? 'left: move · right: look' : 'drag anywhere to walk', 100, hy + 4);
        g.textAlign = 'left';
      }
    }
  }

  return rt;
}

/** the 12 live genres share this template */
export const LIVE_GENRES = Object.keys(RT_SIMS) as GenreId[];

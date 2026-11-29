// ============================================================================
// Genre runtime contract. A genre = systems + config over the ONE shared ECS.
// Runtimes are instantiated once at boot; a swap only re-enters them.
// Designed portrait-first for phones: logical 450 × 800, touch is the primary input.
// ============================================================================
import type { World } from '../ecs/world';
import type { Fx } from '../fx/fx';
import type { GameSpec } from '../z/schema';
import type { LocalParamDef } from './params';

export const VIEW_W = 450;
export const VIEW_H = 800;
/** playable band — the title strip is above, the info card / thumb zone below */
export const PLAY_TOP = 96;
export const PLAY_BOTTOM = 700;

export interface Flick {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dt: number;
}

export interface InputState {
  keys: Set<string>;
  /** pointer in logical (VIEW) coordinates */
  px: number;
  py: number;
  down: boolean;
  /** press origin (virtual joystick / aim anchor) */
  ox: number;
  oy: number;
  /** pointer delta since last frame (relative aim) */
  dx: number;
  dy: number;
  /** taps since last frame */
  clicks: { x: number; y: number }[];
  /** releases with travel (swipes / flicks) since last frame */
  flicks: Flick[];
  /** every finger currently down (multi-touch genres: joystick + buttons at once) */
  touches: Touch[];
}

export interface Touch {
  id: number;
  x: number;
  y: number;
  ox: number;
  oy: number;
  t0: number;
}

export interface GameResult {
  won: boolean;
  perf: number;
  summary: string;
  /** played in a server room: the game that actually ran is the room's spec */
  online?: boolean;
  spec?: GameSpec;
}

export interface GameContext {
  world: World;
  spec: GameSpec;
  /** show another spec in the feed's header (an online room running a different game) */
  showSpec?: (spec: GameSpec) => void;
  /** projected local parameters, by key (filled in place at swap) */
  p: Record<string, number>;
  input: InputState;
  rand: () => number;
  /** glyph table, fixed offsets (G.*) */
  glyphs: string[];
  floatText(x: number, y: number, text: string, color?: string): void;
  texts: { text: string; color: string }[];
  elapsed: number;
  /** juice + sound + haptics (game-feel / audio-design); visual only, never changes the simulation */
  fx: Fx;
}

export interface GenreRuntime {
  readonly defs: LocalParamDef[];
  /** true → in-game drags are gameplay, so the feed only navigates via the rail / 2-finger swipe */
  readonly usesDrag: boolean;
  /** draws a WebGL scene behind the 2D canvas → the 2D layer must stay transparent */
  readonly renders3d?: boolean;
  /** several fingers are gameplay (joystick + buttons); the feed then navigates via the rail only */
  readonly multiTouch?: boolean;
  enter(ctx: GameContext): void;
  /** called when the feed swaps away (close network sessions, hide GPU canvases) */
  exit?(): void;
  update(ctx: GameContext, dt: number): GameResult | null;
  progress(ctx: GameContext): number;
  /** the session's replayable input log (offline Genesis games) — sent as a proof with the ledger commit */
  inputLog?(): number[] | null;
  /** online session → the room's spec (what actually ran), else null */
  onlineSpec?(): GameSpec | null;
  draw(ctx: GameContext, g: CanvasRenderingContext2D): void;
  status(ctx: GameContext): string;
}

export function fillParams(defs: LocalParamDef[], y: Float32Array, into: Record<string, number>): void {
  for (let k = 0; k < defs.length; k++) {
    const v = y[k];
    into[defs[k].key] = defs[k].integer ? Math.round(v) : v;
  }
}

// ---------------------------------------------------------------- glyph table
/** Fixed offsets into ctx.glyphs, identical for every genre. */
export const G = { HERO: 0, ENEMY: 1, BOSS: 5, LOOT: 6, STATION: 12, RESOURCE: 16, ALLY: 17, LEN: 20 } as const;

export function buildGlyphs(spec: GameSpec): string[] {
  const out = new Array<string>(G.LEN).fill('❔');
  const c = spec.cast;
  out[G.HERO] = spec.hero.glyph;
  c.enemies?.slice(0, 4).forEach((e, i) => (out[G.ENEMY + i] = e.glyph));
  if (c.boss) out[G.BOSS] = c.boss.glyph;
  c.loot?.slice(0, 6).forEach((e, i) => (out[G.LOOT + i] = e.glyph));
  c.stations?.slice(0, 4).forEach((e, i) => (out[G.STATION + i] = e.glyph));
  if (c.resource) out[G.RESOURCE] = c.resource.glyph;
  c.allies?.slice(0, 3).forEach((e, i) => (out[G.ALLY + i] = e.glyph));
  return out;
}

// ---------------------------------------------------------------- shared helpers
/**
 * Fire clock (fps-shooter skill, Pattern 1): shots are scheduled on a clock instead of
 * "cooldown = now", so the real fire rate is identical at 30, 60 and 144 FPS.
 * Call every frame; returns how many shots to fire this frame (0..2). `state.t` is the
 * time until the next shot; an idle gap never banks extra shots.
 */
export function fireClock(state: { t: number }, dt: number, interval: number, wantsToFire: boolean): number {
  state.t -= dt;
  if (!wantsToFire) {
    if (state.t < 0) state.t = 0; // idle: ready to fire immediately, but nothing banked
    return 0;
  }
  let n = 0;
  while (state.t <= 0 && n < 3) {
    state.t += interval;
    n++;
  }
  if (state.t < 0) state.t = 0;
  return n;
}

/**
 * Action buffer (input-systems skill, Pattern 3): a discrete press that arrives slightly
 * before it is legal (dash on cooldown, skill recovering) still fires when it becomes legal.
 * Measured in GAME time so it freezes during hit-stop; one press fires one action.
 */
export class ActionBuffer {
  private at = new Map<string, number>();
  constructor(private readonly window = 0.15) {}
  press(action: string, now: number): void {
    this.at.set(action, now);
  }
  consume(action: string, now: number): boolean {
    const t = this.at.get(action);
    if (t === undefined || now - t > this.window) return false;
    this.at.delete(action);
    return true;
  }
  clear(): void {
    this.at.clear();
  }
}

/** @deprecated use ctx.fx.haptic (respects the player's haptics setting) */
export function vibrate(ms: number | number[]): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* not supported */
  }
}

export function inRect(c: { x: number; y: number }, x: number, y: number, w: number, h: number): boolean {
  return c.x >= x && c.x <= x + w && c.y >= y && c.y <= y + h;
}

export function button(
  g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number,
  label: string, enabled: boolean, color: string,
): void {
  g.fillStyle = enabled ? color : '#ffffff18';
  g.beginPath();
  g.roundRect(x, y, w, h, Math.min(14, h / 2));
  g.fill();
  g.fillStyle = enabled ? '#111' : '#ffffff77';
  g.font = 'bold 15px system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, x + w / 2, y + h / 2 + 1);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
}

export function bar(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, frac: number, color: string): void {
  g.fillStyle = '#0009';
  g.fillRect(x, y, w, h);
  g.fillStyle = color;
  g.fillRect(x, y, w * Math.max(0, Math.min(1, frac)), h);
}

export function glyph(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number): void {
  // colour emoji inherit the fill colour's ALPHA in some engines (Firefox) → force opaque
  g.fillStyle = '#fff';
  g.font = `${Math.round(size)}px serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(s, x, y);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
}

export function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, lineH: number): number {
  const words = text.split(' ');
  let line = '';
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width > maxW && line) {
      g.fillText(line, x, y);
      y += lineH;
      line = w;
    } else line = t;
  }
  if (line) g.fillText(line, x, y);
  return y + lineH;
}

/** Normalized joystick vector from a drag (or WASD), written into `out`. */
export function stick(inp: InputState, out: { x: number; y: number }): void {
  let mx = 0;
  let my = 0;
  if (inp.keys.has('KeyA') || inp.keys.has('ArrowLeft')) mx -= 1;
  if (inp.keys.has('KeyD') || inp.keys.has('ArrowRight')) mx += 1;
  if (inp.keys.has('KeyW') || inp.keys.has('ArrowUp')) my -= 1;
  if (inp.keys.has('KeyS')) my += 1;
  if (inp.down) {
    const dx = inp.px - inp.ox;
    const dy = inp.py - inp.oy;
    const len = Math.hypot(dx, dy);
    if (len > 8) {
      mx = dx / Math.max(len, 40);
      my = dy / Math.max(len, 40);
    }
  }
  const l = Math.hypot(mx, my);
  out.x = l > 1 ? mx / l : mx;
  out.y = l > 1 ? my / l : my;
}

export function drawStick(g: CanvasRenderingContext2D, inp: InputState): void {
  if (!inp.down) return;
  g.strokeStyle = '#ffffff44';
  g.lineWidth = 2;
  g.beginPath();
  g.arc(inp.ox, inp.oy, 40, 0, Math.PI * 2);
  g.stroke();
  const dx = inp.px - inp.ox;
  const dy = inp.py - inp.oy;
  const l = Math.hypot(dx, dy);
  const k = l > 40 ? 40 / l : 1;
  g.fillStyle = '#ffffff40';
  g.beginPath();
  g.arc(inp.ox + dx * k, inp.oy + dy * k, 18, 0, Math.PI * 2);
  g.fill();
}

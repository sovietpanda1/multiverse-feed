// ============================================================================
// 2D fallback world view — used when WebGL is unavailable (some embedded browsers, old or
// battery-saving phones) or the 3D assets fail to load. Same contract as three/rtView.ts
// (sync / render / projectEnt / projectCell / event / clear), so the live runtime's HUD,
// health bars, juice and controls work unchanged. Draws onto the 2D game canvas, top-down.
// ============================================================================
import type { CameraMode, Ent, RtEvent, RtState } from '../rt/core';
import { PLAY_TOP, VIEW_H, VIEW_W } from '../genres/runtime';
import { THEMES, type ThemeId } from '../three/themes';

// ---------------------------------------------------------------- sprite atlases (baked from the 3D packs)
interface Atlas {
  img: HTMLImageElement;
  frames: Record<string, [number, number, number, number]>;
  ready: boolean;
}
const atlases = new Map<string, Atlas>();
const BASE = ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL) || '/';
function atlas(name: string): Atlas | null {
  if (typeof Image === 'undefined') return null;
  let a = atlases.get(name);
  if (!a) {
    a = { img: new Image(), frames: {}, ready: false };
    atlases.set(name, a);
    const at = a;
    void fetch(`${BASE}assets/sprites/${name}.json`)
      .then((r) => r.json())
      .then((j: { frames: Atlas['frames'] }) => {
        at.frames = j.frames;
        at.img.onload = () => (at.ready = true);
        at.img.src = `${BASE}assets/sprites/${name}.png`;
      })
      .catch(() => undefined); // missing atlas → emoji fallback
  }
  return a.ready ? a : null;
}
const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
/** darker version of a colour (wall cells, the area around the arena) */
const shade = (c: number, k: number) => (Math.round(((c >> 16) & 255) * k) << 16) | (Math.round(((c >> 8) & 255) * k) << 8) | Math.round((c & 255) * k);
const CHAR_LOOKS = new Set(['fighter', 'rogue', 'wizard', 'cleric', 'skel_minion', 'skel_warrior', 'skel_rogue', 'skel_mage']);
const DUNGEON_LOOKS: Record<string, string> = { crate: 'crates_stacked', chest: 'chest_gold', barrel: 'barrel_large', column: 'column', block: 'crates_stacked' };

export interface FlatMe {
  ent: number;
  team: number;
  pred: { x: number; y: number; yaw: number } | null;
}

const LOOK_GLYPH: Record<string, string> = {
  fighter: '🛡️', rogue: '🗡️', wizard: '🧙', cleric: '✨',
  skel_minion: '💀', skel_warrior: '☠️', skel_rogue: '👺', skel_mage: '🧟',
  potion: '🧪', crate: '📦', chest: '💰', ball: '⚽', barrel: '🛢️', column: '🏛️', block: '🧱', building: '🏠', gem: '💎',
};
const TEAM = ['#4fc3f7', '#ef476f', '#ffd166', '#06d6a0', '#b48cff', '#59d0e8', '#ffa94d', '#e599f7', '#a9e34b', '#e0e0e0'];
const GROUND: Record<string, [string, string, string]> = {
  // floor, floor alt, wall
  dungeon: ['#2a241d', '#2f2820', '#100d0a'],
  arena: ['#2b2c3a', '#2f3040', '#141522'],
  field: ['#4f9a43', '#55a248', '#2f6b2a'],
  board: ['#1d2233', '#212638', '#0d1020'],
};

export class FlatView {
  mode: CameraMode = 'topdown';
  zoom = 1;
  lookYaw = 0;
  /** the 2D context to draw into (set by the runtime each frame) */
  target: CanvasRenderingContext2D | null = null;
  readonly is2d = true;
  private shown = new Map<number, { x: number; y: number }>();
  private flash = new Map<number, number>();
  private cam = { x: 0, y: 0, s: 34 };
  private me: FlatMe = { ent: -1, team: 0, pred: null };
  private theme: ThemeId = 'dungeon';

  /** the game's world: walls, props and pickups are drawn with that world's sprites */
  setTheme(id: ThemeId): void {
    this.theme = id;
    atlas('chars');
    atlas(id);
  }

  /** draw one sprite (bottom-centred on p) — false when the atlas/frame is not available */
  private sprite(g: CanvasRenderingContext2D, atlasName: string, frame: string, x: number, y: number, size: number): boolean {
    const a = atlas(atlasName);
    const f = a?.frames[frame];
    if (!a || !f) return false;
    g.drawImage(a.img, f[0], f[1], f[2], f[3], x - size / 2, y - size * 0.78, size, size);
    return true;
  }

  private themedFrame(look: string, id: number): [string, string] | null {
    if (this.theme === 'dungeon') return DUNGEON_LOOKS[look] ? ['dungeon', DUNGEON_LOOKS[look]] : null;
    const names = THEMES[this.theme].looks[look as keyof (typeof THEMES)['city']['looks']];
    if (names?.length) return [this.theme, names[id % names.length]];
    return DUNGEON_LOOKS[look] ? ['dungeon', DUNGEON_LOOKS[look]] : null;
  }

  resize(): void {
    /* draws in logical coordinates — nothing to do */
  }

  sync(st: RtState, me: FlatMe, dt: number): void {
    this.me = me;
    const k = Math.min(1, dt * 12);
    const alive = new Set<number>();
    for (const e of st.ents) {
      alive.add(e.id);
      const tx = me.pred && e.id === me.ent ? me.pred.x : e.x;
      const ty = me.pred && e.id === me.ent ? me.pred.y : e.y;
      const d = this.shown.get(e.id);
      if (!d || Math.hypot(d.x - tx, d.y - ty) > 3) this.shown.set(e.id, { x: tx, y: ty });
      else (d.x += (tx - d.x) * k), (d.y += (ty - d.y) * k);
    }
    for (const id of this.shown.keys()) if (!alive.has(id)) this.shown.delete(id);
    for (const [id, t] of this.flash) t - dt <= 0 ? this.flash.delete(id) : this.flash.set(id, t - dt);
    // camera: follow you (close), or fit the whole map (overview / board / puzzles)
    const playH = VIEW_H - PLAY_TOP - 110;
    if (this.mode === 'overview' || this.mode === 'board') {
      this.cam.s = Math.min(VIEW_W / st.map.w, playH / st.map.h) * 0.96;
      this.cam.x = st.map.w / 2;
      this.cam.y = st.map.h / 2;
    } else {
      this.cam.s = 34 / Math.max(0.6, this.zoom);
      const m = this.shown.get(me.ent);
      if (m) {
        this.cam.x += (m.x - this.cam.x) * Math.min(1, dt * 6);
        this.cam.y += (m.y - this.cam.y) * Math.min(1, dt * 6);
      } else (this.cam.x = st.map.w / 2), (this.cam.y = st.map.h / 2);
    }
  }

  private toScreen(x: number, y: number): { x: number; y: number } {
    const cy = PLAY_TOP + (VIEW_H - PLAY_TOP - 110) / 2;
    return { x: VIEW_W / 2 + (x - this.cam.x) * this.cam.s, y: cy + (y - this.cam.y) * this.cam.s };
  }

  render(_dt: number, st: RtState | null, sx = 0, sy = 0): void {
    const g = this.target;
    if (!g || !st) return;
    const td = THEMES[this.theme];
    const [floor, alt, wall] =
      this.theme === 'dungeon' ? GROUND[st.map.kind] ?? GROUND.arena : [hex(td.ground[0]), hex(td.ground[1]), hex(shade(td.ground[0], 0.55))];
    const wallNames = this.theme === 'dungeon' ? ['wall'] : td.walls;
    const wallAtlas = this.theme === 'dungeon' ? 'dungeon' : this.theme;
    const s = this.cam.s;
    g.save();
    g.translate(sx, sy);
    g.fillStyle = wall;
    g.fillRect(-20, -20, VIEW_W + 40, VIEW_H + 40);
    // map
    const m = st.map;
    for (let y = 0; y < m.h; y++)
      for (let x = 0; x < m.w; x++) {
        const p = this.toScreen(x, y);
        if (p.x < -s || p.y < -s || p.x > VIEW_W || p.y > VIEW_H) continue;
        const solid = m.solid[y * m.w + x] === 1;
        g.fillStyle = solid ? wall : (x + y) % 2 ? floor : alt;
        g.fillRect(p.x, p.y, s + 0.6, s + 0.6);
        if (solid) {
          g.fillStyle = '#ffffff10';
          g.fillRect(p.x, p.y, s, Math.max(2, s * 0.18));
        }
      }
    // walls drawn with the world's sprites (row by row, so lower ones overlap upper ones)
    for (let y = 0; y < m.h; y++)
      for (let x = 0; x < m.w; x++) {
        if (m.solid[y * m.w + x] !== 1) continue;
        const p = this.toScreen(x + 0.5, y + 1);
        if (p.x < -s || p.y < -s || p.x > VIEW_W + s || p.y > VIEW_H + s * 2) continue;
        const name = wallNames[(((x * 73856093) ^ (y * 19349663)) >>> 0) % wallNames.length];
        this.sprite(g, wallAtlas, name, p.x, p.y, s * 1.25);
      }
    // entities, back to front
    const ents = [...st.ents].sort((a, b) => a.y - b.y);
    for (const e of ents) this.drawEnt(g, e, s);
    g.restore();
    // badge: say why this is 2D
    g.font = 'bold 10px system-ui';
    g.fillStyle = '#ffffff70';
    g.textAlign = 'right';
    g.fillText(`2D view · ${THEMES[this.theme].label} · WebGL unavailable`, VIEW_W - 10, VIEW_H - 104);
    g.textAlign = 'left';
  }

  private drawEnt(g: CanvasRenderingContext2D, e: Ent, s: number): void {
    const d = this.shown.get(e.id) ?? { x: e.x, y: e.y };
    const p = this.toScreen(d.x, d.y);
    if (p.x < -s * 2 || p.y < -s * 2 || p.x > VIEW_W + s * 2 || p.y > VIEW_H + s * 2) return;
    const r = Math.max(3, e.r * s * e.scale);
    g.globalAlpha = e.dead ? 0.3 : 1;
    if (e.kind === 'proj') {
      g.fillStyle = e.team === 9 ? '#ff8fa3' : '#fff6c2';
      g.beginPath();
      g.arc(p.x, p.y, Math.max(2.5, s * 0.1), 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      return;
    }
    // shadow
    g.fillStyle = '#00000055';
    g.beginPath();
    g.ellipse(p.x, p.y + r * 0.7, r * 0.95, r * 0.4, 0, 0, Math.PI * 2);
    g.fill();
    const mine = e.id === this.me.ent;
    const body = e.kind === 'avatar' || e.kind === 'unit' || e.kind === 'mob';
    const tf = CHAR_LOOKS.has(e.look) ? (['chars', e.look] as [string, string]) : this.themedFrame(e.look, e.id);
    const hasSprite = !!tf && !!atlas(tf[0])?.frames[tf[1]];
    if (hasSprite && (body || e.kind === 'building')) {
      // a team ring under the sprite (who is who), white flash on hit
      g.strokeStyle = this.flash.has(e.id) ? '#ffffff' : mine ? '#ffd166' : TEAM[e.team % TEAM.length];
      g.lineWidth = mine ? 3 : 2;
      g.beginPath();
      g.ellipse(p.x, p.y + r * 0.55, r * 1.05, r * 0.5, 0, 0, Math.PI * 2);
      g.stroke();
    } else if (body || e.kind === 'building') {
      const hit = this.flash.has(e.id);
      g.fillStyle = hit ? '#ffffff' : e.kind === 'mob' ? (e.team === 9 ? '#5a1f2b' : TEAM[e.team % TEAM.length]) : TEAM[e.team % TEAM.length] + (e.kind === 'building' ? '' : 'cc');
      g.strokeStyle = mine ? '#ffd166' : '#00000088';
      g.lineWidth = mine ? 3 : 1.5;
      g.beginPath();
      if (e.kind === 'building') g.roundRect(p.x - r, p.y - r, r * 2, r * 2, r * 0.3);
      else g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (e.kind === 'avatar' && !e.dead) {
        // facing
        g.strokeStyle = '#ffffffcc';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(p.x + Math.sin(e.yaw) * r * 0.55, p.y + Math.cos(e.yaw) * r * 0.55);
        g.lineTo(p.x + Math.sin(e.yaw) * r * 1.35, p.y + Math.cos(e.yaw) * r * 1.35);
        g.stroke();
      }
    }
    // sprites baked from the 3D packs: characters, and the world's own props / pickups
    const size = CHAR_LOOKS.has(e.look) ? r * 3.2 : e.kind === 'building' ? s * 1.15 : e.kind === 'pickup' ? s * 0.8 : Math.max(s * 0.7, r * 2.6);
    if (tf && this.sprite(g, tf[0], tf[1], p.x, p.y + r * 0.9, size)) {
      g.globalAlpha = 1;
      g.lineWidth = 1;
      return;
    }
    const glyph = LOOK_GLYPH[e.look];
    if (glyph) {
      g.font = `${Math.max(10, r * (body ? 1.15 : 1.6))}px system-ui`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(glyph, p.x, p.y + 1);
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
    }
    g.globalAlpha = 1;
    g.lineWidth = 1;
  }

  event(e: RtEvent): void {
    if (e.type === 'anim' && (e.anim === 'hit' || e.anim === 'death')) this.flash.set(e.id, 0.12);
  }

  projectEnt(id: number, height = 2.4): { x: number; y: number; visible: boolean } | null {
    const d = this.shown.get(id);
    if (!d) return null;
    const p = this.toScreen(d.x, d.y);
    return { x: p.x, y: p.y - this.cam.s * 0.25 * height, visible: p.x > -20 && p.x < VIEW_W + 20 && p.y > PLAY_TOP - 20 && p.y < VIEW_H };
  }

  projectCell(x: number, y: number): { x: number; y: number; visible: boolean } {
    const p = this.toScreen(x, y);
    return { ...p, visible: true };
  }

  clear(): void {
    this.shown.clear();
    this.flash.clear();
  }
}

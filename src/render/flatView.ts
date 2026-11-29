// ============================================================================
// 2D fallback world view — used when WebGL is unavailable (some embedded browsers, old or
// battery-saving phones) or the 3D assets fail to load. Same contract as three/rtView.ts
// (sync / render / projectEnt / projectCell / event / clear), so the live runtime's HUD,
// health bars, juice and controls work unchanged. Draws onto the 2D game canvas, top-down.
// ============================================================================
import type { CameraMode, Ent, RtEvent, RtState } from '../rt/core';
import { PLAY_TOP, VIEW_H, VIEW_W } from '../genres/runtime';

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
    const [floor, alt, wall] = GROUND[st.map.kind] ?? GROUND.arena;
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
    // entities, back to front
    const ents = [...st.ents].sort((a, b) => a.y - b.y);
    for (const e of ents) this.drawEnt(g, e, s);
    g.restore();
    // badge: say why this is 2D
    g.font = 'bold 10px system-ui';
    g.fillStyle = '#ffffff70';
    g.textAlign = 'right';
    g.fillText('2D view · WebGL unavailable', VIEW_W - 10, VIEW_H - 104);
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
    if (body || e.kind === 'building') {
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

// ============================================================================
// Renderer — reads ECS SoA arrays straight out of the bus memory (zero-copy).
// Canvas2D + emoji glyphs = the MVP "modular asset library": the Z compiler
// skins any mechanic by choosing glyphs/palette, no asset download needed.
// ============================================================================
import { C, each } from '../ecs/world';
import { easeOutBack } from '../fx/fx';
import { VIEW_H, VIEW_W, type GameContext, type GenreRuntime } from '../genres/runtime';

export class Renderer {
  readonly g: CanvasRenderingContext2D;
  private scale = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    const g = canvas.getContext('2d', { alpha: true });
    if (!g) throw new Error('no 2d context');
    this.g = g;
    this.resize();
    addEventListener('resize', () => this.resize());
    visualViewport?.addEventListener('resize', () => this.resize());
    addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
  }

  /** Fit the 9:16 logical card into the phone screen (inside safe areas). */
  resize(): void {
    const dpr = Math.min(3, devicePixelRatio || 1);
    const stage = this.canvas.closest('#stage') as HTMLElement | null;
    const cs = stage ? getComputedStyle(stage) : null;
    const padX = cs ? parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) : 0;
    const padY = cs ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 0;
    const vw = (visualViewport?.width ?? innerWidth) - padX;
    const vh = (visualViewport?.height ?? innerHeight) - padY;
    const h = Math.min(vh, (vw * VIEW_H) / VIEW_W);
    const w = (h * VIEW_W) / VIEW_H;
    const screen = this.canvas.parentElement!;
    screen.style.width = `${w}px`;
    screen.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.scale = (w * dpr) / VIEW_W;
  }

  /** client (CSS px) → logical view coordinates */
  toView(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * VIEW_W, y: ((clientY - r.top) / r.height) * VIEW_H };
  }

  draw(ctx: GameContext, rt: GenreRuntime, status: string): void {
    const g = this.g;
    const w = ctx.world;
    const th = ctx.spec.theme;
    const fx = ctx.fx;
    g.setTransform(this.scale, 0, 0, this.scale, 0, 0);

    if (rt.renders3d) g.clearRect(0, 0, VIEW_W, VIEW_H); // a WebGL scene shows through
    else {
      // background: era/topic-tinted gradient (not shaken: a moving horizon reads as nausea)
      const grad = g.createLinearGradient(0, 0, 0, VIEW_H);
      grad.addColorStop(0, th.bg);
      grad.addColorStop(1, '#07080c');
      g.fillStyle = grad;
      g.fillRect(0, 0, VIEW_W, VIEW_H);
    }

    // ---- world layer: shaken by the camera offset only (game-feel: never move the bodies)
    g.save();
    g.translate(VIEW_W / 2 + fx.offX, VIEW_H / 2 + fx.offY);
    g.rotate(fx.roll);
    g.translate(-VIEW_W / 2, -VIEW_H / 2);

    rt.draw(ctx, g);

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    each(w, C.RENDER, (id) => {
      const gl = w.glyph[id];
      const x = w.x[id];
      const y = w.y[id];
      const r = w.radius[id];
      if (gl < 0) {
        g.fillStyle = w.kind[id] === 1 ? '#ffd166' : w.team[id] === 0 ? th.accent : '#ff6b6b';
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
        return;
      }
      const k = fx.squash(id); // 1 → 0 over 0.14 s after a hit
      if (k > 0) {
        // white glow + squash & stretch (area-preserving), springs back to rest
        g.fillStyle = `rgba(255,255,255,${0.55 * k})`;
        g.beginPath();
        g.arc(x, y, r * 1.15, 0, Math.PI * 2);
        g.fill();
        g.save();
        g.translate(x, y);
        g.scale(1 + 0.3 * k, 1 - 0.25 * k);
        g.font = `${Math.round(r * 2)}px serif`;
        g.fillStyle = '#fff';
        g.fillText(ctx.glyphs[gl] ?? '?', 0, 0);
        g.restore();
      } else {
        g.font = `${Math.round(r * 2)}px serif`;
        g.fillStyle = '#fff'; // emoji inherit fill alpha in some engines
        g.fillText(ctx.glyphs[gl] ?? '?', x, y);
      }
      if (w.mask[id] & C.HEALTH && !(w.mask[id] & C.PLAYER) && w.hp[id] < w.maxHp[id]) {
        g.fillStyle = '#0009';
        g.fillRect(x - r, y - r - 8, r * 2, 4);
        g.fillStyle = '#ff6b6b';
        g.fillRect(x - r, y - r - 8, (r * 2 * Math.max(0, w.hp[id])) / w.maxHp[id], 4);
      }
    });

    fx.drawParticles(g);

    // number pops: eased overshoot scale, fade out at the end of life
    each(w, C.FLOATER, (id) => {
      const t = ctx.texts[w.glyph[id]];
      if (!t) return;
      const age = 1.1 - w.timer[id];
      const pop = age < 0.18 ? easeOutBack(age / 0.18) : 1;
      g.globalAlpha = Math.max(0, Math.min(1, w.timer[id] * 2));
      g.font = `bold ${Math.round(15 * Math.max(0.3, pop))}px system-ui`;
      g.lineWidth = 3;
      g.strokeStyle = '#000a';
      g.strokeText(t.text, w.x[id], w.y[id]);
      g.fillStyle = t.color;
      g.fillText(t.text, w.x[id], w.y[id]);
    });
    g.globalAlpha = 1;
    g.restore();

    // ---- HUD layer (not shaken; game-ui-ux: phone-legible sizes, outline for contrast)
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.lineWidth = 3;
    g.strokeStyle = '#0008';
    g.font = 'bold 20px system-ui';
    g.strokeText(ctx.spec.title.slice(0, 30), 14, 30);
    g.fillStyle = th.fg;
    g.fillText(ctx.spec.title.slice(0, 30), 14, 30);
    g.font = '14px system-ui';
    g.fillStyle = '#ffffffcc';
    g.fillText(ctx.spec.objective.label.slice(0, 48), 14, 52);
    g.font = 'bold 14px system-ui';
    g.fillStyle = '#fff';
    g.fillText(status.slice(0, 52), 14, 73);

    fx.drawFlash(g, VIEW_W, VIEW_H);
  }
}

// ============================================================================
// Game feel ("juice") — one feedback layer shared by all 13 genres.
// Follows the game-feel skill:
//   • events fire ONE call: feedback(tier, x, y) → shake + hit-stop + particles + flash + sound + haptic
//   • trauma-based shake: shake = trauma², summed sines (no per-frame random buzz), decays in REAL time
//   • hit-stop scales game time; only the newest stop owns the restore; never during an active stop
//   • juice never touches the simulation: shake is a render offset, particles are a visual pool
//   • accessibility: shake %, reduce-flash (tint instead, ≤ 3 flashes/s), haptics toggle
// Particles live in a fixed SoA pool (no allocation per hit — performance skill).
// ============================================================================
import { CAPACITY } from '../ecs/world';
import type { Sfx, SfxKind } from './sfx';

export type Tier = 'small' | 'medium' | 'large';

const TIERS: Record<Tier, { trauma: number; stop: number; particles: number; flash: number; haptic: number }> = {
  small: { trauma: 0.12, stop: 0, particles: 4, flash: 0, haptic: 0 },
  medium: { trauma: 0.38, stop: 0.05, particles: 10, flash: 0, haptic: 18 },
  large: { trauma: 0.8, stop: 0.12, particles: 28, flash: 0.35, haptic: 45 },
};

export interface FxSettings {
  /** 0..1 screen-shake strength */
  shake: number;
  reduceFlash: boolean;
  haptics: boolean;
}

const MAX_P = 600;
const SETTINGS_KEY = 'mvrs.fx.v1';

export class Fx {
  // ---- shake (real time)
  trauma = 0;
  readonly decay = 1.3;
  private t = 0;
  offX = 0;
  offY = 0;
  roll = 0;
  // ---- hit-stop
  timeScale = 1;
  private stopUntil = 0;
  // ---- screen flash
  flashA = 0;
  flashColor = '#ffffff';
  private flashTimes: number[] = [];
  // ---- per-entity hit flash / squash (indexed by entity id)
  readonly hitT = new Float32Array(CAPACITY);
  // ---- particle pool (SoA)
  private readonly px = new Float32Array(MAX_P);
  private readonly py = new Float32Array(MAX_P);
  private readonly pvx = new Float32Array(MAX_P);
  private readonly pvy = new Float32Array(MAX_P);
  private readonly plife = new Float32Array(MAX_P);
  private readonly pmax = new Float32Array(MAX_P);
  private readonly psize = new Float32Array(MAX_P);
  private readonly pcol: string[] = new Array(MAX_P).fill('#fff');
  private pnext = 0;
  /** 0..1 how intense the current moment is — drives the music layer */
  intensity = 0;

  settings: FxSettings = { shake: 0.8, reduceFlash: false, haptics: true };

  constructor(readonly sfx: Sfx | null, private readonly now: () => number = () => performance.now()) {
    try {
      const raw = globalThis.localStorage?.getItem(SETTINGS_KEY);
      if (raw) this.settings = { ...this.settings, ...JSON.parse(raw) };
    } catch {
      /* no storage */
    }
  }

  saveSettings(): void {
    try {
      globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* ignore */
    }
  }

  /** Called on every hot swap: nothing from the previous game may leak into the next. */
  reset(): void {
    this.trauma = 0;
    this.offX = this.offY = this.roll = 0;
    this.timeScale = 1;
    this.stopUntil = 0;
    this.flashA = 0;
    this.hitT.fill(0);
    this.plife.fill(0);
    this.intensity = 0;
  }

  // ------------------------------------------------------------------ the one call
  /** Fire a whole feedback bundle for one gameplay event. */
  feedback(tier: Tier, x: number, y: number, o: { color?: string; sound?: SfxKind; pitch?: number; flashColor?: string } = {}): void {
    const t = TIERS[tier];
    this.addTrauma(t.trauma);
    if (t.stop > 0) this.hitStop(t.stop);
    if (t.particles) this.burst(x, y, t.particles, o.color ?? '#ffd166', tier === 'large' ? 320 : 200);
    if (t.flash) this.screenFlash(t.flash, o.flashColor ?? '#ffffff');
    if (t.haptic) this.haptic(t.haptic);
    if (o.sound) this.sfx?.play(o.sound, o.pitch ?? 1);
    if (tier !== 'small') this.intensity = Math.min(1, this.intensity + (tier === 'large' ? 0.35 : 0.12));
  }

  sound(kind: SfxKind, pitch = 1): void {
    this.sfx?.play(kind, pitch);
  }

  addTrauma(a: number): void {
    this.trauma = Math.min(1, this.trauma + a); // hits add, they don't reset
  }

  /** Slow game time for `dur` real seconds. Skipped while a stop is active (no lock-ups). */
  hitStop(dur: number, slow = 0.05): void {
    const now = this.now();
    if (now < this.stopUntil) return;
    this.timeScale = slow;
    this.stopUntil = now + Math.min(0.15, dur) * 1000;
  }

  screenFlash(alpha: number, color: string): void {
    const now = this.now();
    // WCAG 2.3.1: at most 3 flashes in any 1 s window
    this.flashTimes = this.flashTimes.filter((t) => now - t < 1000);
    if (this.flashTimes.length >= 3) return;
    this.flashTimes.push(now);
    this.flashColor = color;
    this.flashA = this.settings.reduceFlash ? Math.min(alpha, 0.12) : alpha;
  }

  haptic(ms: number | number[]): void {
    if (!this.settings.haptics) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* unsupported */
    }
  }

  /** Mark an entity as just hit: white glow + squash-and-stretch for 0.14 s. */
  flash(id: number): void {
    if (id >= 0 && id < CAPACITY) this.hitT[id] = 0.14;
  }

  burst(x: number, y: number, n: number, color: string, speed = 200): void {
    for (let i = 0; i < n; i++) {
      const k = this.pnext;
      this.pnext = (this.pnext + 1) % MAX_P; // ring: oldest particle is recycled
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.35 + Math.random() * 0.65);
      this.px[k] = x;
      this.py[k] = y;
      this.pvx[k] = Math.cos(a) * s;
      this.pvy[k] = Math.sin(a) * s;
      this.pmax[k] = this.plife[k] = 0.35 + Math.random() * 0.35;
      this.psize[k] = 2 + Math.random() * 3.5;
      this.pcol[k] = color;
    }
  }

  // ------------------------------------------------------------------ update
  /**
   * @param realDt  wall-clock seconds (shake & hit-stop expiry use REAL time so they never freeze)
   * @param gameDt  scaled seconds (particles & entity flashes follow game time)
   */
  update(realDt: number, gameDt: number): void {
    if (this.timeScale < 1 && this.now() >= this.stopUntil) this.timeScale = 1;
    // shake
    this.trauma = Math.max(0, this.trauma - this.decay * realDt);
    if (this.trauma > 0) {
      this.t += realDt * 30;
      const s = this.trauma * this.trauma * this.settings.shake;
      this.offX = 12 * s * Math.sin(this.t * 1.7);
      this.offY = 8 * s * Math.sin(this.t * 2.3);
      this.roll = 0.035 * s * Math.sin(this.t * 1.1);
    } else this.offX = this.offY = this.roll = 0; // snap to rest
    this.flashA = Math.max(0, this.flashA - realDt * 3);
    this.intensity = Math.max(0, this.intensity - realDt * 0.08);
    for (let i = 0; i < CAPACITY; i++) if (this.hitT[i] > 0) this.hitT[i] = Math.max(0, this.hitT[i] - gameDt);
    for (let k = 0; k < MAX_P; k++) {
      if (this.plife[k] <= 0) continue;
      this.plife[k] -= gameDt;
      this.px[k] += this.pvx[k] * gameDt;
      this.py[k] += this.pvy[k] * gameDt;
      this.pvx[k] *= 1 - 3 * gameDt; // drag
      this.pvy[k] = this.pvy[k] * (1 - 3 * gameDt) + 260 * gameDt; // gravity
    }
  }

  // ------------------------------------------------------------------ draw
  drawParticles(g: CanvasRenderingContext2D): void {
    for (let k = 0; k < MAX_P; k++) {
      const life = this.plife[k];
      if (life <= 0) continue;
      g.globalAlpha = Math.min(1, (life / this.pmax[k]) * 1.5);
      g.fillStyle = this.pcol[k];
      const s = this.psize[k] * (0.4 + 0.6 * (life / this.pmax[k]));
      g.fillRect(this.px[k] - s / 2, this.py[k] - s / 2, s, s);
    }
    g.globalAlpha = 1;
  }

  drawFlash(g: CanvasRenderingContext2D, w: number, h: number): void {
    if (this.flashA <= 0) return;
    g.globalAlpha = this.flashA;
    g.fillStyle = this.flashColor;
    g.fillRect(-20, -20, w + 40, h + 40);
    g.globalAlpha = 1;
  }

  /** squash/stretch scale for an entity that was just hit (rest = 1, 1) */
  squash(id: number): number {
    return this.hitT[id] / 0.14;
  }
}

/** easeOutBack — overshoots ~10 % then settles (number pops, UI pops). */
export function easeOutBack(k: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const m = k - 1;
  return 1 + c3 * m * m * m + c1 * m * m;
}

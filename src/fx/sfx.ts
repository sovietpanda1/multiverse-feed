// ============================================================================
// Audio — procedural WebAudio (no asset downloads, works offline on the phone).
// Follows the audio-design skill:
//   • bus graph: Master(limiter) ← Music ← MusicDuck,  SFX,  UI. Sliders act on buses only.
//   • sliders are squared before use (perceptual), 0 = true mute
//   • ducking goes through a SEPARATE duck bus so it never overwrites the player's slider
//   • every SFX play varies pitch (±1 semitone) and gain (±2 dB); polyphony is capped and
//     each kind is rate-limited, so auto-fire never turns into a machine-gun buzz
//   • music is scheduled on the audio clock (AudioContext.currentTime), never frame time;
//     an intensity layer (hats + lead) fades in with the action
// iOS/Android only allow audio after a user gesture → unlock() on the first touch.
// ============================================================================

export type SfxKind =
  | 'shoot' | 'hit' | 'kill' | 'hurt' | 'coin' | 'pickup' | 'explosion' | 'click' | 'build'
  | 'win' | 'lose' | 'swap' | 'dice' | 'kick' | 'goal' | 'match' | 'error' | 'whoosh' | 'levelup' | 'heal';

const SETTINGS_KEY = 'mvrs.audio.v1';
const MAX_VOICES = 20;
const MIN_GAP_MS: Partial<Record<SfxKind, number>> = { shoot: 55, hit: 35, coin: 40, click: 30, match: 60 };

export interface AudioSettings {
  master: number;
  music: number;
  sfx: number;
}

// a minor-ish palette per era keeps the music on-theme
const SCALES = { past: [0, 3, 5, 7, 10], present: [0, 2, 4, 7, 9], future: [0, 2, 3, 7, 8] } as const;

export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private duckBus!: GainNode;
  private sfxBus!: GainNode;
  private noise!: AudioBuffer;
  private voices = 0;
  private last = new Map<SfxKind, number>();
  settings: AudioSettings = { master: 0.8, music: 0.5, sfx: 0.9 };
  // music
  private musicTimer = 0;
  private nextBeat = 0;
  private beat = 0;
  private root = 57; // A3
  private scale: readonly number[] = SCALES.present;
  private intensity = 0;
  private hatGain!: GainNode;

  constructor() {
    try {
      const raw = globalThis.localStorage?.getItem(SETTINGS_KEY);
      if (raw) this.settings = { ...this.settings, ...JSON.parse(raw) };
    } catch {
      /* ignore */
    }
  }

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture (pointerdown/touchend/click). Idempotent. */
  unlock(): void {
    if (!this.ctx) {
      const AC = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC({ latencyHint: 'interactive' });
      this.ctx = ctx;
      const limiter = ctx.createDynamicsCompressor(); // safety net against clipping, not the mixer
      limiter.threshold.value = -6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      limiter.connect(ctx.destination);
      this.master = ctx.createGain();
      this.master.connect(limiter);
      this.duckBus = ctx.createGain();
      this.duckBus.connect(this.master);
      this.musicBus = ctx.createGain();
      this.musicBus.connect(this.duckBus);
      this.sfxBus = ctx.createGain();
      this.sfxBus.connect(this.master);
      this.hatGain = ctx.createGain();
      this.hatGain.gain.value = 0;
      this.hatGain.connect(this.musicBus);
      // 1 s of white noise, reused by every noisy voice
      this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.applySettings();
      this.nextBeat = ctx.currentTime + 0.1;
      this.musicTimer = window.setInterval(() => this.scheduleMusic(), 50);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  applySettings(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const sq = (v: number) => Math.max(0, Math.min(1, v)) ** 2; // perceptual slider
    this.master.gain.setTargetAtTime(sq(this.settings.master) * 0.9, t, 0.02);
    this.musicBus.gain.setTargetAtTime(sq(this.settings.music) * 0.35, t, 0.02);
    this.sfxBus.gain.setTargetAtTime(sq(this.settings.sfx), t, 0.02);
  }

  saveSettings(): void {
    this.applySettings();
    try {
      globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* ignore */
    }
  }

  /** New game in the feed → new key / scale for the music (seeded by the spec). */
  setTheme(seed: number, era: 'past' | 'present' | 'future'): void {
    this.root = 50 + (seed % 12);
    this.scale = SCALES[era];
  }

  setIntensity(v: number): void {
    this.intensity = Math.max(0, Math.min(1, v));
    if (this.ctx) this.hatGain.gain.setTargetAtTime(this.intensity * 0.5, this.ctx.currentTime, 0.4);
  }

  /** Dip the music for a big moment (separate duck bus: the Music slider is untouched). */
  duck(db = -9, seconds = 0.6): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const g = this.duckBus.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(10 ** (db / 20), t, 0.02);
    g.setTargetAtTime(1, t + seconds, 0.25);
  }

  // ------------------------------------------------------------------ voices
  private env(gain: GainNode, t: number, peak: number, attack: number, decay: number): void {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, peak: number, at = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + at;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    this.env(g, t, peak, 0.004, dur);
    o.connect(g).connect(this.sfxBus);
    this.track(o, t + dur + 0.05);
  }

  private hiss(dur: number, peak: number, freq: number, q = 1, type: BiquadFilterType = 'bandpass', at = 0, sweepTo?: number): void {
    const c = this.ctx!;
    const t = c.currentTime + at;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = c.createGain();
    this.env(g, t, peak, 0.003, dur);
    s.connect(f).connect(g).connect(this.sfxBus);
    s.start(t, Math.random() * 0.5);
    this.track(s, t + dur + 0.05);
  }

  private track(node: AudioScheduledSourceNode, stopAt: number): void {
    this.voices++;
    if (node instanceof OscillatorNode) node.start(this.ctx!.currentTime);
    node.stop(stopAt);
    node.onended = () => this.voices--;
  }

  play(kind: SfxKind, pitch = 1): void {
    if (!this.ready || this.voices >= MAX_VOICES) return;
    const now = performance.now();
    const gap = MIN_GAP_MS[kind] ?? 0;
    if (gap && now - (this.last.get(kind) ?? 0) < gap) return;
    this.last.set(kind, now);
    // variation: ±1 semitone, ±2 dB
    const p = pitch * 2 ** ((Math.random() * 2 - 1) / 12);
    const v = 10 ** (((Math.random() * 2 - 1) * 2) / 20);
    switch (kind) {
      case 'shoot': this.tone('square', 900 * p, 180 * p, 0.08, 0.12 * v); break;
      case 'hit': this.hiss(0.07, 0.35 * v, 1800 * p, 1.2); this.tone('sine', 220 * p, 90, 0.07, 0.25 * v); break;
      case 'kill': this.hiss(0.18, 0.4 * v, 900 * p, 0.8, 'bandpass', 0, 200); this.tone('triangle', 330 * p, 80, 0.16, 0.3 * v); break;
      case 'hurt': this.tone('sawtooth', 300 * p, 70, 0.22, 0.25 * v); this.hiss(0.12, 0.2 * v, 500, 0.7, 'lowpass'); break;
      case 'coin': this.tone('sine', 988 * p, 988 * p, 0.06, 0.18 * v); this.tone('sine', 1319 * p, 1319 * p, 0.12, 0.18 * v, 0.06); break;
      case 'pickup': this.tone('triangle', 520 * p, 1040 * p, 0.12, 0.2 * v); break;
      case 'explosion':
        this.hiss(0.6, 0.7 * v, 1200 * p, 0.5, 'lowpass', 0, 90);
        this.tone('sine', 120 * p, 35, 0.5, 0.55 * v);
        this.duck(-8, 0.5);
        break;
      case 'click': this.tone('square', 1400 * p, 1200 * p, 0.025, 0.08 * v); break;
      case 'build': this.tone('triangle', 180 * p, 120 * p, 0.09, 0.35 * v); this.hiss(0.05, 0.2 * v, 2500, 2); break;
      case 'whoosh': this.hiss(0.22, 0.25 * v, 600 * p, 1.5, 'bandpass', 0, 2400); break;
      case 'swap': this.hiss(0.18, 0.18 * v, 400 * p, 1.2, 'bandpass', 0, 3000); break;
      case 'dice': for (let i = 0; i < 4; i++) this.hiss(0.03, 0.25 * v, 3000 + i * 400, 3, 'bandpass', i * 0.07); break;
      case 'kick': this.tone('sine', 160 * p, 60, 0.12, 0.6 * v); this.hiss(0.04, 0.25, 3000, 1); break;
      case 'match': this.tone('triangle', 660 * p, 660 * p, 0.09, 0.2 * v); this.tone('sine', 990 * p, 990 * p, 0.12, 0.12 * v, 0.03); break;
      case 'error': this.tone('square', 160, 150, 0.12, 0.12 * v); break;
      case 'heal': this.tone('sine', 523 * p, 784 * p, 0.25, 0.18 * v); break;
      case 'levelup':
      case 'goal':
      case 'win':
        [0, 4, 7, 12].forEach((s, i) => this.tone('triangle', 440 * p * 2 ** (s / 12), 440 * p * 2 ** (s / 12), 0.18, 0.2 * v, i * 0.08));
        if (kind !== 'levelup') this.duck(-10, 0.9);
        break;
      case 'lose':
        [7, 3, 0, -5].forEach((s, i) => this.tone('sawtooth', 330 * 2 ** (s / 12), 330 * 2 ** (s / 12), 0.22, 0.12 * v, i * 0.12));
        this.duck(-10, 0.9);
        break;
    }
  }

  // ------------------------------------------------------------------ adaptive music
  /** Lookahead scheduler on the audio clock: bass every beat, arp on 8ths, hats layer = intensity. */
  private scheduleMusic(): void {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    const spb = 60 / (100 + 30 * this.intensity); // tempo rises with intensity
    while (this.nextBeat < c.currentTime + 0.2) {
      const t = this.nextBeat;
      const bar = Math.floor(this.beat / 4) % 4;
      const prog = [0, 3, 4, 2][bar]; // degree progression
      const note = (deg: number, oct = 0) => 440 * 2 ** ((this.root + this.scale[deg % this.scale.length] + 12 * (oct + Math.floor(deg / this.scale.length)) - 69) / 12);
      this.mnote('triangle', note(prog, -1), t, spb * 0.9, 0.22, this.musicBus);
      for (let k = 0; k < 2; k++) {
        const deg = prog + [0, 2, 4, 2][(this.beat * 2 + k) % 4];
        this.mnote('sine', note(deg, 1), t + k * spb / 2, spb * 0.4, 0.07, this.musicBus);
      }
      // intensity layer
      this.mhat(t, 0.09);
      this.mhat(t + spb / 2, 0.05);
      if (this.beat % 2 === 0) this.mnote('square', note(prog + 4, 1), t, spb * 0.3, 0.03, this.hatGain);
      this.nextBeat += spb;
      this.beat++;
    }
  }

  private mnote(type: OscillatorType, f: number, t: number, dur: number, peak: number, bus: AudioNode): void {
    const c = this.ctx!;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private mhat(t: number, peak: number): void {
    const c = this.ctx!;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7000;
    const g = c.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    s.connect(f).connect(g).connect(this.hatGain);
    s.start(t, Math.random() * 0.5);
    s.stop(t + 0.06);
  }

  dispose(): void {
    clearInterval(this.musicTimer);
    void this.ctx?.close();
  }
}

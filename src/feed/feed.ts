// ============================================================================
// Feed controller — the "TikTok" loop.
//
//   swipe ──► bus.swapToNext()          pointer swap (atomics, no alloc, no copy)
//         ──► kernel.project(slot)       WASM SIMD: B^(Y) ⊙ D(x) → y_k  (µs)
//         ──► world.reset(); rt.enter()  ECS re-seeded from spec + y
//         ──► worker 'swapped'           producer refills the freed slot
//
//   game over ──► ledger.commit() (async) ──► bus.writeX() → new D(x) ──► worker 'player'
// ============================================================================
import type { OnlineProof, SessionProof } from '../genesis/replay';
import { genesisSync } from '../genesis/engine';
import { Prefs, reportSkip, type SessionOutcome } from '../genesis/prefs';
import type { WasmBus } from '../bus/bus';
import type { Kernel } from '../bus/kernel';
import { ADDR, SLOT_BLOCKS_OFFSET, SLOT_COUNT, slotBase, SlotState } from '../bus/layout';
import { N_STATS, statsToArray, type StatVector } from '../core/stats';
import { C, each, type World } from '../ecs/world';
import { GENRES, type GenreId } from '../genres/params';
import { createRuntimes } from '../genres/registry';
import { buildGlyphs, fillParams, type GameContext, type GameResult, type GenreRuntime } from '../genres/runtime';
import type { Ledger } from '../ledger/ledger';
import type { Fx } from '../fx/fx';
import type { Hud } from '../render/hud';
import type { Renderer } from '../render/renderer';
import type { WorkerIn, WorkerOut } from '../workers/protocol';
import { rng } from '../z/rng';
import { validateSpec, type GameSpec } from '../z/schema';
import type { PlayerContext } from '../z/synergy';

type Phase = 'boot' | 'playing' | 'ended' | 'waiting';
const TEXT_RING = 64;

const QUEUE_KEY = 'mvrs.prefetch.v1';

export class Feed {
  private phase: Phase = 'boot';
  /** player preference model — every session teaches Genesis what this player keeps playing */
  prefs: Prefs | null = null;
  /** ledger seq whose stats are in the bus now / in the running session (the proof's xSeq) */
  private xSeq = 0;
  private sessionXSeq = 0;
  private specs: (GameSpec | null)[] = new Array(SLOT_COUNT).fill(null);
  private glyphs: string[][] = new Array(SLOT_COUNT).fill([]);
  private sources: string[] = new Array(SLOT_COUNT).fill('deterministic');
  /** all 13 genre runtimes, constructed once */
  private readonly runtimes: Record<GenreId, GenreRuntime> = createRuntimes();
  /** one params record per genre, allocated once, filled in place at each swap */
  private readonly params = Object.fromEntries(GENRES.map((g) => [g, {}])) as Record<GenreId, Record<string, number>>;
  private rt: GenreRuntime | null = null;
  private textIdx = 0;
  readonly ctx: GameContext;
  private pendingSwap = false;
  private lastNav = 0;
  private frames = 0;
  private readonly played = new Map<string, number>();
  private fpsT = 0;

  constructor(
    private readonly bus: WasmBus,
    private readonly kernel: Kernel,
    private readonly world: World,
    private readonly renderer: Renderer,
    private readonly ledger: Ledger,
    private readonly worker: Worker,
    private readonly hud: Hud,
    private readonly fx: Fx,
  ) {
    this.xSeq = ledger.state.seq; // main.ts wrote X from this ledger state at boot
    queueMicrotask(() => (this.ctx.showSpec = (s) => this.hud.setSpec(s, 'online room')));
    const texts = Array.from({ length: TEXT_RING }, () => ({ text: '', color: '#fff' }));
    this.ctx = {
      world,
      spec: null as unknown as GameSpec,
      p: {},
      input: { keys: new Set(), px: 0, py: 0, down: false, ox: 0, oy: 0, dx: 0, dy: 0, clicks: [], flicks: [], touches: [] },
      rand: Math.random,
      glyphs: [],
      texts,
      elapsed: 0,
      fx,
      floatText: (x, y, text, color = '#fff') => {
        const id = world.create(C.POS | C.FLOATER);
        if (id < 0) return;
        const i = this.textIdx++ % TEXT_RING;
        texts[i].text = text;
        texts[i].color = color;
        world.x[id] = x;
        world.y[id] = y;
        world.glyph[id] = i;
        world.timer[id] = 1.1;
        world.vx[id] = (Math.random() - 0.5) * 50; // stacked numbers fan out
      },
    };
    worker.onmessage = (e: MessageEvent<WorkerOut>) => this.onWorker(e.data);
    this.bindInput();
  }

  post(m: WorkerIn): void {
    this.worker.postMessage(m);
  }

  playerContext(stats: StatVector, recent: PlayerContext['recent']): PlayerContext {
    void stats;
    return { xHat: Array.from(this.bus.xHat.subarray(0, N_STATS)), recent };
  }

  // ---------------------------------------------------------------- worker → main
  private onWorker(m: WorkerOut): void {
    switch (m.type) {
      case 'ready':
        this.cacheSlot(m.slot, m.source);
        this.hud.setTiming({ compileMs: m.compileMs });
        if (m.source === 'llm') this.hud.log(`✨ slot ${m.slot} (seq ${m.seq}) enriched by LLM in ${(m.compileMs / 1000).toFixed(1)}s`);
        break;
      case 'image': {
        // local-bus mode: the main thread owns the memory and performs the commit
        const r = this.bus.commitImage(new Uint8Array(m.image), m.upgrade ? m.seq : undefined);
        if (r) {
          this.cacheSlot(r.slot, m.source);
          if (m.source === 'llm') this.hud.log(`✨ seq ${m.seq} enriched by LLM`);
        }
        this.hud.setTiming({ compileMs: m.compileMs });
        break;
      }
      case 'llm':
        this.hud.setLlm(
          m.status === 'generating' ? `generating seq ${m.seq}…` :
          m.status === 'done' ? `done seq ${m.seq} (${((m.ms ?? 0) / 1000).toFixed(1)}s)` :
          m.status === 'error' ? `error: ${m.error}` : m.status,
        );
        if (m.status === 'error') this.hud.log(`LLM error: ${m.error}`);
        break;
      case 'log':
        this.hud.log(m.msg);
        break;
    }
    if ((this.phase === 'boot' || this.pendingSwap) && this.bus.nextReady() >= 0) {
      this.pendingSwap = false;
      this.swap();
    }
    this.refreshRing();
  }

  /** Off the hot path: parse + validate the slot's spec once when it becomes READY. */
  private cacheSlot(slot: number, source: string): void {
    const spec = JSON.parse(this.bus.readSpecJSON(slot)) as GameSpec;
    const errs = validateSpec(spec);
    if (errs.length) this.hud.log(`⚠ slot ${slot} spec invalid: ${errs.join(',')}`);
    this.specs[slot] = spec;
    this.sources[slot] = source;
    this.glyphs[slot] = buildGlyphs(spec);
  }

  private refreshRing(): void {
    const states = Array.from({ length: SLOT_COUNT }, (_, i) => this.bus.slotState(i)) as SlotState[];
    this.hud.setRing(states, this.bus.active(), this.specs, this.sources);
  }

  // ---------------------------------------------------------------- THE HOT SWAP
  next(): void {
    const now = performance.now();
    if (now - this.lastNav < 350) return;
    this.lastNav = now;
    if (this.phase === 'playing' && this.rt) {
      // swiped away mid-game: partial credit, none for drive-by skips
      const perf = this.rt.progress(this.ctx) * 0.5;
      const roomSpec = this.rt.onlineSpec?.() ?? null;
      const r: GameResult = { won: false, perf, summary: 'skipped', ...(roomSpec ? { online: true, spec: roomSpec } : {}) };
      if (this.ctx.elapsed >= 10) this.commit(r, 'skipped');
      else if (!roomSpec && this.ctx.spec.genome) {
        const log = this.rt.inputLog?.();
        if (log) reportSkip(this.ledger.playerId, { v: 1, spec: this.ctx.spec, xSeq: this.sessionXSeq, log, ended: 'skipped' });
      }
      this.learn({ elapsed: this.ctx.elapsed, timeLimit: this.ctx.spec.objective.timeLimitSec, finished: false, won: false, perf }, this.rt?.onlineSpec?.() ?? undefined);
    }
    if (this.bus.nextReady() < 0) {
      this.pendingSwap = true;
      this.phase = 'waiting';
      this.hud.toast('next game is compiling…');
      return;
    }
    this.swap();
  }

  private swap(): void {
    const prev = this.bus.active();
    const t0 = performance.now();

    const slot = this.bus.swapToNext(); // ← pointer swap
    if (slot < 0) {
      this.pendingSwap = true;
      return;
    }
    const hdr = this.bus.header(slot);
    let spec = this.specs[slot];
    if (!spec || spec.seq !== hdr.seq) {
      this.cacheSlot(slot, hdr.source); // READY message still in flight — rare
      spec = this.specs[slot]!;
    }
    this.kernel.project(slotBase(slot) + SLOT_BLOCKS_OFFSET, hdr.k, ADDR.X_HAT, ADDR.D, ADDR.Y_OUT); // ← WASM SIMD

    const rt = this.runtimes[spec.genre];
    if (!rt) throw new Error(`no runtime for ${spec.genre}`);
    if (this.rt && this.rt !== rt) this.rt.exit?.();
    const p = this.params[spec.genre];
    fillParams(rt.defs, this.bus.y, p);
    this.world.reset();
    this.fx.reset();
    this.fx.sfx?.setTheme(spec.seed, spec.era);
    this.fx.sound('swap');
    const c = this.ctx;
    c.spec = spec;
    c.p = p;
    c.glyphs = this.glyphs[slot];
    c.rand = rng(spec.seed ^ 0x9e3779b9);
    c.elapsed = 0;
    this.sessionXSeq = this.xSeq;
    c.input.clicks.length = 0;
    c.input.flicks.length = 0;
    rt.enter(c);
    this.rt = rt;
    const swapMs = performance.now() - t0;

    this.post({ type: 'swapped', freedSlot: prev, activeSeq: hdr.seq });
    this.phase = 'playing';
    this.hud.hideResult();
    this.hud.setSpec(spec, hdr.source);
    this.hud.setParams(rt.defs, this.bus.y, p);
    this.played.set(spec.genre, (this.played.get(spec.genre) ?? 0) + 1);
    this.hud.setCoverage(GENRES, this.played);
    this.hud.setTiming({ swapMs, projectMs: this.benchProject(slot, hdr.k) });
    this.hud.log(`swap → slot ${slot} seq ${hdr.seq} "${spec.title}" in ${swapMs.toFixed(3)} ms`);
    this.renderer.canvas.classList.remove('swipe-in');
    void this.renderer.canvas.offsetWidth; // restart CSS animation
    this.renderer.canvas.classList.add('swipe-in');
    this.refreshRing();
  }

  /** Browsers clamp performance.now() (≥5–100 µs), so time many runs and average. Result-idempotent. */
  private benchProject(slot: number, k: number): number {
    const n = 2000;
    const t = performance.now();
    for (let i = 0; i < n; i++)
      this.kernel.project(slotBase(slot) + SLOT_BLOCKS_OFFSET, k, ADDR.X_HAT, ADDR.D, ADDR.Y_OUT);
    return (performance.now() - t) / n;
  }

  // ---------------------------------------------------------------- write-back
  private commit(r: GameResult, ended: 'finished' | 'skipped'): void {
    // online: the game that ran is the room's (the server looks up what it saw);
    // offline Genesis sessions carry a replayable proof (the server re-derives won / perf itself)
    const spec = r.online && r.spec ? r.spec : this.ctx.spec;
    const log = r.online ? null : this.rt?.inputLog?.() ?? null;
    const proof: SessionProof | OnlineProof | undefined = r.online ? { v: 1, online: true } : log && spec.genome ? { v: 1, spec, xSeq: this.sessionXSeq, log, ended } : undefined;
    this.ledger
      .commit({
        specId: spec.id,
        genre: spec.genre,
        topics: spec.topics,
        won: r.won,
        perf: r.perf,
        durationSec: this.ctx.elapsed,
        specXp: spec.rewards.xp,
        trains: spec.rewards.trains,
      }, proof)
      .then(({ state, event, verified }) => {
        if (verified) this.hud.log(r.online ? '🔒 online session verified by the room server' : `🔒 session verified by server replay (${log ? log.length / 5 : 0} input runs)`);
        this.bus.writeX(statsToArray(state.stats as StatVector), this.kernel); // new x_hat + D(x)
        this.xSeq = state.seq;
        this.post({ type: 'player', player: this.playerContext(state.stats as StatVector, state.recent as PlayerContext['recent']) });
        this.hud.setStats(state, event.deltas);
        this.hud.drawD(this.bus.d);
        this.hud.showDeltas(event);
        this.hud.setLedgerMode(this.ledger.mode);
      })
      .catch((err) => this.hud.log(`ledger error: ${err}`));
  }

  private finish(r: GameResult): void {
    this.phase = 'ended';
    this.fx.sound(r.won ? 'win' : 'lose');
    this.fx.haptic(r.won ? [30, 60, 30, 60, 80] : [120]);
    this.hud.showResult(this.ctx.spec, r);
    this.commit(r, 'finished');
    this.learn({ elapsed: this.ctx.elapsed, timeLimit: this.ctx.spec.objective.timeLimitSec, finished: true, won: r.won, perf: r.perf }, r.spec);
    void this.postScore(r);
  }

  /** unplayed READY games survive the visit: the next boot starts with them instantly */
  saveQueue(): void {
    try {
      const ready = this.specs.filter((s, i): s is GameSpec => !!s && this.bus.slotState(i) === SlotState.READY && !!s.genome);
      ready.sort((a, b) => a.seq - b.seq);
      localStorage.setItem(QUEUE_KEY, JSON.stringify({ playerId: this.ledger.playerId, specs: ready.slice(0, 3) }));
    } catch {
      /* storage full / private mode */
    }
  }

  static loadQueue(playerId: string): GameSpec[] {
    try {
      const raw = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? 'null');
      localStorage.removeItem(QUEUE_KEY); // each saved game is served once
      return raw?.playerId === playerId && Array.isArray(raw.specs) ? raw.specs : [];
    } catch {
      return [];
    }
  }

  /** engagement feedback → the Rust preference model → the Z-worker steers the next searches */
  private learn(o: SessionOutcome, played?: GameSpec): void {
    const g = genesisSync();
    const spec = played ?? this.ctx.spec; // online: learn from the game that actually ran
    if (!this.prefs || !g || !spec.genome) return;
    const { reward, pred } = this.prefs.feedback(g, spec.genome, o);
    this.hud.log(`🧬 taste: reward ${reward >= 0 ? '+' : ''}${reward.toFixed(2)} (model expected ${pred >= 0 ? '+' : ''}${pred.toFixed(2)})`);
    this.post({ type: 'prefs', prefs: this.prefs.effective() });
  }

  /** async multiplayer: every game in the feed has a per-spec leaderboard on the game server */
  private async postScore(r: GameResult): Promise<void> {
    try {
      const name = localStorage.getItem('mvrs.name.v1') ?? 'player';
      const res = await fetch(`/api/scores/${this.ctx.spec.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ playerId: this.ledger.playerId, name, perf: r.perf, won: r.won, seconds: this.ctx.elapsed }),
      });
      if (!res.ok) return;
      const body = (await res.json()) as { rank: number; count: number; top: { name: string; perf: number; won: boolean }[] };
      this.hud.showRank(body.rank, body.count, body.top);
    } catch {
      /* offline: no leaderboard */
    }
  }

  // ---------------------------------------------------------------- loop
  start(): void {
    let last = performance.now();
    const frame = (t: number) => {
      const realDt = Math.min(0.05, (t - last) / 1000);
      last = t;
      // hit-stop: game time is scaled, juice (shake decay) runs on real time
      const dt = realDt * this.fx.timeScale;
      const c = this.ctx;
      if (this.phase === 'playing' && this.rt) {
        // generic floater system (number pops rise, drift and fade)
        each(this.world, C.FLOATER, (id) => {
          this.world.y[id] -= 38 * realDt;
          this.world.x[id] += this.world.vx[id] * realDt;
          this.world.vx[id] *= 1 - 2 * realDt;
          this.world.timer[id] -= realDt;
          if (this.world.timer[id] <= 0) this.world.destroy(id);
        });
        const r = this.rt.update(c, dt);
        c.elapsed += dt;
        if (r) this.finish(r);
        // adaptive music: action intensity + urgency near the time limit
        const urgency = Math.max(0, 1 - (c.spec.objective.timeLimitSec - c.elapsed) / 15);
        this.fx.sfx?.setIntensity(Math.max(this.fx.intensity, urgency, this.rt.progress(c) > 0.8 ? 0.6 : 0));
      }
      this.fx.update(realDt, dt);
      c.input.clicks.length = 0;
      c.input.flicks.length = 0;
      c.input.dx = c.input.dy = 0;
      if (this.rt && c.spec) this.renderer.draw(c, this.rt, this.rt.status(c));
      this.frames++;
      if (t - this.fpsT > 500) {
        this.hud.setTiming({ fps: (this.frames * 1000) / (t - this.fpsT) });
        this.frames = 0;
        this.fpsT = t;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- input (phone-first)
  /**
   * Gestures:
   *   1 finger  → gameplay (taps, drags, flicks) — routed into ctx.input
   *   2 fingers → swipe up = next game (works in every genre, mid-game)
   *   rail      → swipe up / tap ▲ on the right-edge rail = next game
   *   1 finger flick up → next game when the game is over, or in genres without drag controls
   *   desktop   → ↓ / PageDown / N / wheel
   */
  private bindInput(): void {
    const inp = this.ctx.input;
    const stage = document.getElementById('stage')!;
    const pointers = new Map<number, { y0: number; y: number }>();
    let primary = -1;
    let downT = 0;
    let moved = 0;
    let multi = false;

    const unlock = () => this.fx.sfx?.unlock();
    for (const ev of ['pointerdown', 'touchend', 'keydown'] as const) addEventListener(ev, unlock, { capture: true });
    addEventListener('keydown', (e) => {
      if (['ArrowDown', 'PageDown', 'KeyN'].includes(e.code) || (e.code === 'Enter' && this.phase === 'ended')) {
        e.preventDefault();
        this.next();
        return;
      }
      if (['Space', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      inp.keys.add(e.code);
    });
    addEventListener('keyup', (e) => inp.keys.delete(e.code));
    addEventListener('blur', () => inp.keys.clear());
    addEventListener('wheel', (e) => Math.abs(e.deltaY) > 30 && (e.target as HTMLElement).closest?.('#stage') && this.next(), {
      passive: true,
    });

    stage.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('#rail, .drawer')) return;
      pointers.set(e.pointerId, { y0: e.clientY, y: e.clientY });
      const tv = this.renderer.toView(e.clientX, e.clientY);
      inp.touches.push({ id: e.pointerId, x: tv.x, y: tv.y, ox: tv.x, oy: tv.y, t0: performance.now() });
      if (pointers.size >= 2 && this.rt?.multiTouch && this.phase === 'playing') {
        stage.setPointerCapture(e.pointerId); // extra finger = gameplay (button while steering)
        return;
      }
      if (pointers.size >= 2) {
        multi = true;
        inp.down = false; // a second finger cancels gameplay input
        return;
      }
      stage.setPointerCapture(e.pointerId);
      primary = e.pointerId;
      const v = this.renderer.toView(e.clientX, e.clientY);
      inp.down = true;
      inp.ox = inp.px = v.x;
      inp.oy = inp.py = v.y;
      downT = performance.now();
      moved = 0;
      multi = false;
    });
    stage.addEventListener('pointermove', (e) => {
      const pt = pointers.get(e.pointerId);
      if (pt) pt.y = e.clientY;
      const tc = inp.touches.find((t) => t.id === e.pointerId);
      if (tc) {
        const tv = this.renderer.toView(e.clientX, e.clientY);
        tc.x = tv.x;
        tc.y = tv.y;
      }
      if (e.pointerId !== primary || !inp.down) return;
      const v = this.renderer.toView(e.clientX, e.clientY);
      inp.dx += v.x - inp.px;
      inp.dy += v.y - inp.py;
      moved = Math.max(moved, Math.hypot(v.x - inp.ox, v.y - inp.oy));
      inp.px = v.x;
      inp.py = v.y;
    });
    const up = (e: PointerEvent) => {
      const pt = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      const ti = inp.touches.findIndex((t) => t.id === e.pointerId);
      const tc = ti >= 0 ? inp.touches.splice(ti, 1)[0] : null;
      if (tc && e.pointerId !== primary && this.rt?.multiTouch && !multi) {
        // a secondary finger's tap still counts as a tap
        if (Math.hypot(tc.x - tc.ox, tc.y - tc.oy) < 12 && performance.now() - tc.t0 < 350) inp.clicks.push({ x: tc.x, y: tc.y });
        return;
      }
      if (multi) {
        // two-finger swipe up (CSS px) → next game
        if (pt && pt.y - pt.y0 < -60) this.next();
        if (pointers.size === 0) multi = false;
        return;
      }
      if (e.pointerId !== primary || !inp.down) return;
      inp.down = false;
      primary = -1;
      const dt = performance.now() - downT;
      const v = this.renderer.toView(e.clientX, e.clientY);
      const dx = v.x - inp.ox;
      const dy = v.y - inp.oy;
      const flickUp = dy < -110 && dt < 450 && Math.abs(dx) < 90;
      if (flickUp && (this.phase !== 'playing' || !this.rt?.usesDrag)) return this.next();
      if (moved < 10 && dt < 300) inp.clicks.push({ x: v.x, y: v.y });
      else inp.flicks.push({ x0: inp.ox, y0: inp.oy, x1: v.x, y1: v.y, dt });
    };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);

    // the TikTok-style rail: tap ▲, or swipe up starting anywhere on the rail.
    // (no pointer capture: it would retarget pointerup/click away from the buttons)
    const rail = document.getElementById('rail');
    let railGesture: { y: number; onNext: boolean } | null = null;
    rail?.addEventListener('pointerdown', (e) => {
      railGesture = { y: e.clientY, onNext: !!(e.target as HTMLElement).closest('#next-btn') };
    });
    addEventListener('pointerup', (e) => {
      if (!railGesture) return;
      const dy = e.clientY - railGesture.y;
      if (dy < -40 || (railGesture.onNext && Math.abs(dy) < 30)) this.next();
      railGesture = null;
    });
  }
}

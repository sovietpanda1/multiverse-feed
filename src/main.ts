// ============================================================================
// Boot sequence
//   1. WASM Bus     one linear memory (shared if cross-origin isolated)
//   2. Kernel       WASM SIMD normalization kernel bound to that memory
//   3. ECS          SoA views over the same memory
//   4. Ledger       load / verify hash chain → X vector → x_hat, D(x)
//   5. Z-worker     receives the memory, fills the ring with the next 4 games
//   6. Feed         first READY slot → swap → play
// ============================================================================
import './styles.css';
import { WasmBus } from './bus/bus';
import { jsKernel, loadWasmKernel, simdSupported, type Kernel } from './bus/kernel';
import { N_STATS, statsToArray, type StatVector } from './core/stats';
import { createWorld } from './ecs/world';
import { Feed } from './feed/feed';
import { Fx } from './fx/fx';
import { Sfx } from './fx/sfx';
import { GENRES, type GenreId } from './genres/params';
import { Ledger } from './ledger/ledger';
import { genesisSync, loadGenesis } from './genesis/engine';
import { Prefs } from './genesis/prefs';
import { Hud } from './render/hud';
import { Renderer } from './render/renderer';
import type { ForceSpec } from './workers/protocol';
import { defaultLlmConfig } from './z/llm';
import { hash32 } from './z/rng';
import { TOPIC_BY_ID, type Era } from './z/topics';

/** ?force=dog,bank_heist,roguelike[,past]  → the first game is that exact combination */
function parseForce(): ForceSpec | undefined {
  const f = new URLSearchParams(location.search).get('force');
  if (!f) return undefined;
  const [t1, t2, genre = 'roguelike', era] = f.split(',');
  if (!TOPIC_BY_ID[t1] || !TOPIC_BY_ID[t2] || !(GENRES as readonly string[]).includes(genre)) return undefined;
  return { topics: [t1, t2], genre: genre as GenreId, era: era as Era | undefined };
}

async function boot(): Promise<void> {
  const hud = new Hud();

  // 1 + 2
  const bus = WasmBus.create();
  let kernel: Kernel;
  try {
    kernel = simdSupported() ? await loadWasmKernel(bus.memory, bus.shared) : jsKernel(bus.memory);
  } catch (err) {
    console.warn('WASM kernel failed, using JS reference', err);
    kernel = jsKernel(bus.memory);
  }

  // 2b  Genesis (Rust/WASM game engine) — the VM that runs every generated game
  await loadGenesis();

  // 3
  const world = createWorld(bus.memory.buffer);

  // 4
  const ledger = await Ledger.open();
  bus.writeX(statsToArray(ledger.state.stats as StatVector), kernel);
  hud.setBoot({
    busMode: bus.shared ? 'SharedArrayBuffer (zero-copy)' : 'local (not cross-origin isolated)',
    kernel: kernel.kind,
    ledger: ledger.mode,
    player: ledger.playerId,
  });
  hud.setStats(ledger.state);
  hud.drawD(bus.d);

  // 5
  const worker = new Worker(new URL('./workers/z-worker.ts', import.meta.url), { type: 'module' });
  const renderer = new Renderer(document.getElementById('game') as HTMLCanvasElement);
  const fx = new Fx(new Sfx());
  const feed = new Feed(bus, kernel, world, renderer, ledger, worker, hud, fx);
  // what this player (and everyone) keeps playing steers which generated games they get
  feed.prefs = new Prefs(ledger.playerId);
  feed.prefs.loadLocal();
  hud.bindSettings(fx);
  const llm = defaultLlmConfig(import.meta.env as unknown as Record<string, string>);
  hud.setLlm(`${llm.backend}:${llm.model} — probing…`);
  feed.post({
    type: 'init',
    memory: bus.shared ? bus.memory : null,
    playerSeed: hash32(ledger.playerId),
    player: { xHat: Array.from(bus.xHat.subarray(0, N_STATS)), recent: ledger.state.recent as never },
    llm,
    force: parseForce(),
    cached: parseForce() ? [] : Feed.loadQueue(ledger.playerId),
  });
  // leaving the app: keep the already-generated, unplayed games for an instant next start
  addEventListener('pagehide', () => feed.saveQueue());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && feed.saveQueue());
  feed.post({ type: 'prefs', prefs: feed.prefs.effective() });
  void feed.prefs.fetchGlobal().then(() => feed.post({ type: 'prefs', prefs: feed.prefs!.effective() }));

  // 6
  feed.start();

  document.getElementById('reset-btn')?.addEventListener('click', async () => {
    if (!confirm('Wipe this player\'s ledger and start over?')) return;
    await ledger.reset();
    location.reload();
  });
  // drawers (phone): rail buttons open, ✕ or a tap on the game closes
  const body = document.body;
  const open = (cls: string) => {
    const was = body.classList.contains(cls);
    body.classList.remove('open-stats', 'open-debug');
    if (!was) body.classList.add(cls);
  };
  document.getElementById('stats-btn')?.addEventListener('click', () => open('open-stats'));
  document.getElementById('debug-btn')?.addEventListener('click', () => open('open-debug'));
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => body.classList.remove('open-stats', 'open-debug')));
  document.getElementById('game')?.addEventListener('pointerdown', () => body.classList.remove('open-stats', 'open-debug'));
  hud.setCoverage(GENRES, new Map());
  (window as unknown as { mvrs: unknown }).mvrs = { bus, kernel, world, ledger, feed, genesis: genesisSync() };
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<pre class="fatal">${String(err?.stack ?? err)}</pre>`);
});

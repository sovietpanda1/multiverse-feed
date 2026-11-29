// ============================================================================
// Z-worker — Asynchronous Pre-fetch Compiler.
//   1. keeps the ring full: deterministic spec → compile → memcpy into slot (≪1 ms)
//   2. then, off the critical path, asks the local LLM (Gemma 4 E4B) to enrich each
//      queued spec and upgrades the slot IN PLACE if it has not been played yet.
// The feed therefore never waits on the model; the model only makes queued games better.
// ============================================================================
import { WasmBus } from '../bus/bus';
import { SLOT_COUNT } from '../bus/layout';
import { composeSlotImage } from '../z/compiler';
import { buildSpec } from '../z/generator';
import { enrich, llmAvailable, type LlmConfig } from '../z/llm';
import { applyEnrichment, type GameSpec } from '../z/schema';
import type { PlayerContext } from '../z/synergy';
import type { WorkerIn, WorkerOut } from './protocol';
import { attachGenesis } from '../genesis/attach';
import { DEFAULT_BUDGET, FAST_BUDGET, loadGenesis, type Genesis } from '../genesis/engine';

const ctx = self as unknown as {
  postMessage(m: WorkerOut, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerIn>) => void) | null;
};

let bus: WasmBus | null = null;
let genesis: Genesis | null = null;
let prefs: number[] | null = null;
/** games prefetched in an earlier visit and never played — served first, instantly */
const cached: GameSpec[] = [];
/** games actually shown in the feed, newest first — the ledger only knows games played ≥ 10 s */
const shown: PlayerContext['recent'] = [];
let playerSeed = 0;
let player: PlayerContext = { xHat: [], recent: [] };
let llm: LlmConfig = { backend: 'off', model: '', baseUrl: '', timeoutMs: 0, temperature: 0 };
let llmOnline = false;
let llmBusy = false;
const forceQueue: NonNullable<Parameters<typeof buildSpec>[0]['force']>[] = [];

// local-bus mode mirrors (no shared memory): which slots the main thread still holds
let localHead = 0;
const localBusy = new Array<boolean>(SLOT_COUNT).fill(false);
let consumedSeq = -1;

const specs = new Map<number, GameSpec>();

/** Novelty must see games that are queued but not yet played, or the 3 prefetched games repeat topics. */
function contextWithQueue(): PlayerContext {
  const queued: PlayerContext['recent'] = [];
  for (let s = nextSeq() - 1; s >= 0 && queued.length < SLOT_COUNT; s--) {
    const sp = specs.get(s);
    if (sp && stillQueued(s)) queued.push({ genre: sp.genre, topics: sp.topics });
  }
  // queued (upcoming) + actually shown (incl. quick skips) + ledger history
  return { xHat: player.xHat, recent: [...queued, ...shown, ...player.recent].slice(0, 12) };
}
const llmQueue: number[] = [];

const post = (m: WorkerOut, t?: Transferable[]) => ctx.postMessage(m, t);
const log = (msg: string) => post({ type: 'log', msg });

function nextSeq(): number {
  return bus ? bus.head() : localHead;
}

function slotFree(seq: number): boolean {
  if (bus) return bus.producerSlot() >= 0;
  return !localBusy[seq % SLOT_COUNT];
}

function produce(): void {
  for (;;) {
    const seq = nextSeq();
    if (!slotFree(seq)) return;
    const t0 = performance.now();
    // a game prefetched in an earlier visit (already generated) → no search at all
    let spec = !forceQueue.length ? cached.shift() : undefined;
    if (!spec) {
      // Z picks WHAT (genre × topics × era) — Genesis (Rust/WASM) generates the GAME itself.
      // Nothing playable yet (cold boot) → a cheaper search so the first game appears fast.
      spec = buildSpec({ seq, playerSeed, timeMs: Date.now(), player: contextWithQueue(), force: forceQueue.shift() });
      const waiting = bus ? bus.nextReady() < 0 : localHead <= consumedSeq + 1;
      if (genesis) attachGenesis(genesis, spec, waiting ? FAST_BUDGET : DEFAULT_BUDGET, prefs);
    }
    const image = composeSlotImage(spec);
    const ms = performance.now() - t0;
    specs.set(seq, spec);
    if (bus) {
      const r = bus.commitImage(image);
      if (!r) return;
      post({ type: 'ready', slot: r.slot, seq: r.seq, source: 'deterministic', compileMs: ms });
    } else {
      localBusy[seq % SLOT_COUNT] = true;
      localHead++;
      post({ type: 'image', seq, image: image.buffer as ArrayBuffer, source: 'deterministic', compileMs: ms }, [
        image.buffer as ArrayBuffer,
      ]);
    }
    if (llmOnline) llmQueue.push(seq);
  }
}

function stillQueued(seq: number): boolean {
  return bus ? seq >= bus.tail() : seq > consumedSeq;
}

async function pumpLlm(): Promise<void> {
  if (llmBusy || !llmOnline) return;
  const seq = llmQueue.shift();
  if (seq === undefined) return;
  const spec = specs.get(seq);
  if (!spec || !stillQueued(seq)) return void pumpLlm();
  llmBusy = true;
  post({ type: 'llm', status: 'generating', seq });
  const t0 = performance.now();
  try {
    const raw = await enrich(llm, spec);
    const enriched = applyEnrichment(spec, raw, llm.model);
    const ms = performance.now() - t0;
    if (!stillQueued(seq)) {
      post({ type: 'llm', status: 'late', seq, ms });
    } else {
      specs.set(seq, enriched);
      const image = composeSlotImage(enriched);
      if (bus) {
        const r = bus.commitImage(image, seq);
        if (r) post({ type: 'ready', slot: r.slot, seq, source: 'llm', compileMs: ms });
        else post({ type: 'llm', status: 'late', seq, ms });
      } else {
        post({ type: 'image', seq, upgrade: true, image: image.buffer as ArrayBuffer, source: 'llm', compileMs: ms }, [
          image.buffer as ArrayBuffer,
        ]);
      }
      post({ type: 'llm', status: 'done', seq, ms });
    }
  } catch (err) {
    post({ type: 'llm', status: 'error', seq, error: String((err as Error)?.message ?? err) });
    // model went away? re-probe before trying again
    llmOnline = await llmAvailable(llm);
    if (!llmOnline) post({ type: 'llm', status: 'offline' });
  } finally {
    llmBusy = false;
    for (const s of specs.keys()) if (!stillQueued(s) && s < nextSeq() - SLOT_COUNT) specs.delete(s);
    void pumpLlm();
  }
}

async function probeLlm(): Promise<void> {
  const was = llmOnline;
  llmOnline = await llmAvailable(llm);
  if (llmOnline !== was || !llmOnline) post({ type: 'llm', status: llmOnline ? 'online' : 'offline' });
  if (llmOnline && !was) {
    // enrich whatever is already queued
    for (let s = bus ? bus.tail() : consumedSeq + 1; s < nextSeq(); s++) if (!llmQueue.includes(s)) llmQueue.push(s);
    void pumpLlm();
  }
}

ctx.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      void loadGenesis().then((g) => {
        genesis = g;
        log(`genesis engine up (Rust/WASM, ${(g.bytes / 1024) | 0} KiB memory)`);
        initWorker(m);
      });
      break;
    case 'player':
      player = m.player;
      break;
    case 'swapped': {
      consumedSeq = m.activeSeq;
      const sp = specs.get(m.activeSeq);
      if (sp) {
        shown.unshift({ genre: sp.genre, topics: sp.topics });
        shown.length = Math.min(shown.length, 8);
      }
      if (m.freedSlot >= 0) localBusy[m.freedSlot] = false;
      if (genesis) produce();
      void pumpLlm();
      break;
    }
    case 'force':
      forceQueue.push(m.force);
      break;
    case 'prefs':
      prefs = m.prefs;
      break;
  }
};

function initWorker(m: Extract<WorkerIn, { type: 'init' }>): void {
  switch (m.type) {
    case 'init':
      bus = m.memory ? WasmBus.attach(m.memory) : null;
      playerSeed = m.playerSeed;
      player = m.player;
      llm = m.llm;
      if (m.force) forceQueue.push(m.force);
      for (const c of m.cached ?? []) if (c?.genome && c.specVersion) cached.push(c);
      if (cached.length) log(`${cached.length} games restored from the last visit (no generation needed)`);
      log(`z-worker up (${bus ? 'shared bus' : 'local bus'}, llm=${llm.backend}:${llm.model})`);
      produce();
      if (llm.backend !== 'off') {
        void probeLlm();
        setInterval(() => !llmOnline && void probeLlm(), 30000);
      } else post({ type: 'llm', status: 'disabled' });
      break;
  }
}

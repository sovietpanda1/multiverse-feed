// ============================================================================
// WasmBus — zero-copy shared linear memory + lock-free SPSC ring of game slots.
//
//   producer (Z-worker)            consumer (main thread / feed)
//   ───────────────────            ─────────────────────────────
//   slot = HEAD % 4                slot = TAIL % 4
//   CAS EMPTY→WRITING              CAS READY→ACTIVE        ← the "pointer swap"
//   memcpy compiled image          old ACTIVE → EMPTY
//   store READY, HEAD++            ACTIVE = slot, TAIL++
//
//   LLM upgrade of a queued slot:  CAS READY→WRITING (only if SEQ matches),
//                                  memcpy, store READY.
// ============================================================================
import { NP, STAT_REF } from '../core/stats';
import {
  ADDR,
  BUS_MAGIC,
  CTRL,
  CTRL_LEN,
  K_MAX,
  MEMORY_BYTES,
  PAGES,
  SLOT_COUNT,
  SLOT_HDR,
  SLOT_MAGIC,
  SLOT_SPEC_MAX,
  SLOT_SPEC_OFFSET,
  SlotState,
  slotBase,
} from './layout';
import type { Kernel } from './kernel';

export interface SlotHeader {
  seq: number;
  genre: number;
  k: number;
  specLen: number;
  specHash: number;
  synergy: number;
  source: 'deterministic' | 'llm';
}

export class WasmBus {
  readonly u8: Uint8Array;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly ctrl: Int32Array;
  readonly xRaw: Float32Array;
  readonly xHat: Float32Array;
  readonly d: Float32Array;
  readonly y: Float32Array;

  private constructor(
    readonly memory: WebAssembly.Memory,
    readonly shared: boolean,
  ) {
    const buf = memory.buffer;
    if (buf.byteLength < MEMORY_BYTES) throw new Error('bus: memory too small');
    this.u8 = new Uint8Array(buf);
    this.i32 = new Int32Array(buf);
    this.f32 = new Float32Array(buf);
    this.ctrl = new Int32Array(buf, ADDR.CTRL, CTRL_LEN);
    this.xRaw = new Float32Array(buf, ADDR.X_RAW, NP);
    this.xHat = new Float32Array(buf, ADDR.X_HAT, NP);
    this.d = new Float32Array(buf, ADDR.D, NP * NP);
    this.y = new Float32Array(buf, ADDR.Y_OUT, K_MAX);
  }

  /** Main thread: allocate the single linear memory. */
  static create(): WasmBus {
    const canShare = typeof SharedArrayBuffer !== 'undefined' && (globalThis.crossOriginIsolated ?? true);
    let memory: WebAssembly.Memory;
    let shared = false;
    if (canShare) {
      try {
        memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES, shared: true });
        shared = true;
      } catch {
        memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
      }
    } else {
      memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
    }
    const bus = new WasmBus(memory, shared);
    Atomics.store(bus.ctrl, CTRL.MAGIC, BUS_MAGIC);
    Atomics.store(bus.ctrl, CTRL.ACTIVE, -1);
    return bus;
  }

  /** Worker: attach to a memory received via postMessage. */
  static attach(memory: WebAssembly.Memory): WasmBus {
    const bus = new WasmBus(memory, true);
    if (Atomics.load(bus.ctrl, CTRL.MAGIC) !== BUS_MAGIC) throw new Error('bus: bad magic');
    return bus;
  }

  // ------------------------------------------------------------------ axis X
  /** Writes the persistent stats and recomputes x_hat and D(x) (session boot / stat update). */
  writeX(raw: ArrayLike<number>, kernel: Kernel): void {
    this.xRaw.fill(0);
    for (let i = 0; i < raw.length; i++) this.xRaw[i] = raw[i];
    kernel.prepareX(ADDR.X_RAW, ADDR.X_HAT, 1 / STAT_REF);
    // padding lanes must stay exactly 0 in x_hat (ln(1+0) = 0 already)
    kernel.computeD(ADDR.X_HAT, ADDR.D);
    Atomics.add(this.ctrl, CTRL.X_VERSION, 1);
  }

  // ------------------------------------------------------------------ ring
  slotState(i: number): SlotState {
    return Atomics.load(this.ctrl, CTRL.SLOT_STATE + i) as SlotState;
  }

  head(): number {
    return Atomics.load(this.ctrl, CTRL.HEAD);
  }
  tail(): number {
    return Atomics.load(this.ctrl, CTRL.TAIL);
  }
  active(): number {
    return Atomics.load(this.ctrl, CTRL.ACTIVE);
  }

  /** Producer: the slot the next image must go to, or -1 if the ring is full. */
  producerSlot(): number {
    const slot = this.head() % SLOT_COUNT;
    return this.slotState(slot) === SlotState.EMPTY ? slot : -1;
  }

  /**
   * Producer: publish a compiled slot image.
   * `upgradeSeq` set → in-place upgrade of an already-READY slot (LLM enrichment),
   * which only succeeds if that slot still holds that sequence and was not activated.
   */
  commitImage(image: Uint8Array, upgradeSeq?: number): { slot: number; seq: number } | null {
    if (image.byteLength > SLOT_SPEC_OFFSET + SLOT_SPEC_MAX) throw new Error('bus: image too large');
    let slot: number;
    let seq: number;
    if (upgradeSeq === undefined) {
      slot = this.producerSlot();
      if (slot < 0) return null;
      seq = this.head();
      if (Atomics.compareExchange(this.ctrl, CTRL.SLOT_STATE + slot, SlotState.EMPTY, SlotState.WRITING) !== SlotState.EMPTY)
        return null;
    } else {
      seq = upgradeSeq;
      slot = seq % SLOT_COUNT;
      if (Atomics.load(this.ctrl, CTRL.SLOT_SEQ + slot) !== seq) return null;
      if (Atomics.compareExchange(this.ctrl, CTRL.SLOT_STATE + slot, SlotState.READY, SlotState.WRITING) !== SlotState.READY)
        return null;
    }
    const base = slotBase(slot);
    this.u8.set(image, base);
    this.i32[(base >> 2) + SLOT_HDR.MAGIC] = SLOT_MAGIC;
    this.i32[(base >> 2) + SLOT_HDR.SEQ] = seq;
    Atomics.store(this.ctrl, CTRL.SLOT_SEQ + slot, seq);
    Atomics.store(this.ctrl, CTRL.SLOT_STATE + slot, SlotState.READY);
    if (upgradeSeq === undefined) Atomics.add(this.ctrl, CTRL.HEAD, 1);
    return { slot, seq };
  }

  /** Consumer: is the next game in the feed ready to swap in? */
  nextReady(): number {
    const slot = this.tail() % SLOT_COUNT;
    return this.slotState(slot) === SlotState.READY && Atomics.load(this.ctrl, CTRL.SLOT_SEQ + slot) === this.tail()
      ? slot
      : -1;
  }

  /**
   * Consumer: THE HOT SWAP. No allocation, no copy: flips slot states and the
   * ACTIVE pointer. Returns the new active slot, or -1 if the next game is not ready.
   */
  swapToNext(): number {
    const seq = this.tail();
    const slot = seq % SLOT_COUNT;
    // an LLM upgrade may be mid-memcpy (microseconds) — spin briefly, never block long
    for (let spins = 0; spins < 10000 && this.slotState(slot) === SlotState.WRITING; spins++);
    if (Atomics.load(this.ctrl, CTRL.SLOT_SEQ + slot) !== seq) return -1;
    if (Atomics.compareExchange(this.ctrl, CTRL.SLOT_STATE + slot, SlotState.READY, SlotState.ACTIVE) !== SlotState.READY)
      return -1;
    const prev = this.active();
    if (prev >= 0) Atomics.store(this.ctrl, CTRL.SLOT_STATE + prev, SlotState.EMPTY);
    Atomics.store(this.ctrl, CTRL.ACTIVE, slot);
    Atomics.add(this.ctrl, CTRL.TAIL, 1);
    Atomics.add(this.ctrl, CTRL.SWAPS, 1);
    return slot;
  }

  header(slot: number): SlotHeader {
    const w = slotBase(slot) >> 2;
    const i = this.i32;
    return {
      seq: i[w + SLOT_HDR.SEQ],
      genre: i[w + SLOT_HDR.GENRE],
      k: i[w + SLOT_HDR.K],
      specLen: i[w + SLOT_HDR.SPEC_LEN],
      specHash: i[w + SLOT_HDR.SPEC_HASH] >>> 0,
      synergy: i[w + SLOT_HDR.SYNERGY_MILLI] / 1000,
      source: i[w + SLOT_HDR.SOURCE] === 1 ? 'llm' : 'deterministic',
    };
  }

  /** Off the hot path (on READY): decode the spec JSON stored in a slot. */
  readSpecJSON(slot: number): string {
    const h = this.header(slot);
    const start = slotBase(slot) + SLOT_SPEC_OFFSET;
    // TextDecoder refuses views over SharedArrayBuffer → slice() into a private buffer
    return new TextDecoder().decode(this.u8.slice(start, start + h.specLen));
  }
}

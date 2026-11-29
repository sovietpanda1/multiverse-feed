// ============================================================================
// WASM Bus — memory map of the single shared linear memory.
// One WebAssembly.Memory (10 pages = 640 KiB, fixed, never grows) is shared by:
//   main thread (ECS + renderer + kernel), Z-worker (ring producer), WASM kernel.
// Every view is created ONCE at boot; swaps never allocate.
// ============================================================================
import { NP } from '../core/stats';

export const PAGES = 10;
export const MEMORY_BYTES = PAGES * 65536;

/**
 * Page 0 (0x0000–0xFFFF) belongs to the Rust kernel: its shadow stack (32 KiB,
 * linked --stack-first) and statics. The bus starts at BASE = 0x10000.
 */
const BASE = 0x10000;
export const ADDR = {
  BASE,
  /** f32[NP]  raw persistent stats (from the Ledger) */
  X_RAW: BASE + 0x0000,
  /** f32[NP]  x_hat = ln(1 + raw/REF)                                  */
  X_HAT: BASE + 0x0040,
  /** i32[32]  control block, all access through Atomics               */
  CTRL: BASE + 0x0080,
  /** f32[NP*NP] inner differential matrix D(x)                         */
  D: BASE + 0x0100,
  /** f32[K_MAX] projected local params y (of the ACTIVE game)          */
  Y_OUT: BASE + 0x0400,
  /** ring buffer of compiled game slots                               */
  RING: BASE + 0x1000,
  /** ECS SoA component storage                                         */
  ECS: BASE + 0x41000,
} as const;

// ---------------------------------------------------------------- control block
export const CTRL_LEN = 32;
export const CTRL = {
  MAGIC: 0,
  /** monotonically increasing: next sequence number the producer writes */
  HEAD: 1,
  /** monotonically increasing: next sequence number the consumer activates */
  TAIL: 2,
  /** slot index currently ACTIVE (-1 = none) */
  ACTIVE: 3,
  /** bumps whenever X / D(x) are rewritten */
  X_VERSION: 4,
  SWAPS: 5,
  /** SLOT_STATE + i  (i < SLOT_COUNT) */
  SLOT_STATE: 8,
  /** SLOT_SEQ + i : sequence number stored in slot i */
  SLOT_SEQ: 16,
} as const;
export const BUS_MAGIC = 0x4d565253; // 'MVRS'

export const enum SlotState {
  EMPTY = 0,
  WRITING = 1,
  READY = 2,
  ACTIVE = 3,
}

// ---------------------------------------------------------------- ring slots
/** 1 active + 3 prefetched (the "next 3 games" in the feed). */
export const SLOT_COUNT = 4;
export const SLOT_BYTES = 0x10000; // 64 KiB

/** Slot header (i32 words) */
export const SLOT_HDR = {
  MAGIC: 0,
  SEQ: 1,
  GENRE: 2,
  K: 3,
  SPEC_LEN: 4,
  SPEC_HASH: 5,
  SYNERGY_MILLI: 6,
  SOURCE: 7, // 0 = deterministic, 1 = LLM-enriched
} as const;
export const SLOT_MAGIC = 0x534c4f54; // 'SLOT'
export const SLOT_HDR_BYTES = 0x40;
export const SLOT_BLOCKS_OFFSET = 0x40;
export const SLOT_SPEC_OFFSET = 0x3000;
export const SLOT_SPEC_MAX = SLOT_BYTES - SLOT_SPEC_OFFSET; // 53248 bytes of JSON

// ---------------------------------------------------------------- block format
export const K_MAX = 16;
export const BLOCK_FLOATS = 160;
export const BLOCK_BYTES = BLOCK_FLOATS * 4; // 640
export const BLOCK = {
  W: 0, // NP*NP
  BASE: NP * NP, // 144
  BIAS: NP * NP + NP, // 156
  LO: NP * NP + NP + 1, // 157
  HI: NP * NP + NP + 2, // 158
} as const;

export function slotBase(i: number): number {
  return ADDR.RING + i * SLOT_BYTES;
}

// sanity: everything fits
if (SLOT_BLOCKS_OFFSET + K_MAX * BLOCK_BYTES > SLOT_SPEC_OFFSET) throw new Error('layout: blocks overflow');
if (ADDR.RING + SLOT_COUNT * SLOT_BYTES > ADDR.ECS) throw new Error('layout: ring overflow');

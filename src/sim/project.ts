// ============================================================================
// X → Y projection outside the browser (game server, tests): the same Rust WASM kernel,
// on a private (non-shared) memory. Lets the server compute every player's local params
// from THEIR ledger stats — clients cannot claim their own ability scores.
// ============================================================================
import { loadWasmKernel, type Kernel } from '../bus/kernel';
import { ADDR, PAGES, SLOT_BLOCKS_OFFSET, slotBase } from '../bus/layout';
import { NP, STAT_REF } from '../core/stats';
import { paramsFor } from '../genres/params';
import { fillParams } from '../genres/runtime';
import { compileBlocks } from '../z/compiler';
import type { GameSpec } from '../z/schema';

export interface Projector {
  kind: Kernel['kind'];
  project(spec: GameSpec, rawStats: ArrayLike<number>): Record<string, number>;
}

export async function makeProjector(): Promise<Projector> {
  const memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
  const kernel = await loadWasmKernel(memory, false);
  const f32 = new Float32Array(memory.buffer);
  const blocksAt = slotBase(0) + SLOT_BLOCKS_OFFSET;
  return {
    kind: kernel.kind,
    project(spec, raw) {
      f32.fill(0, ADDR.X_RAW >> 2, (ADDR.X_RAW >> 2) + NP);
      for (let i = 0; i < raw.length; i++) f32[(ADDR.X_RAW >> 2) + i] = raw[i];
      kernel.prepareX(ADDR.X_RAW, ADDR.X_HAT, 1 / STAT_REF);
      kernel.computeD(ADDR.X_HAT, ADDR.D);
      const blocks = compileBlocks(spec);
      f32.set(blocks, blocksAt >> 2);
      const defs = paramsFor(spec.genre);
      kernel.project(blocksAt, defs.length, ADDR.X_HAT, ADDR.D, ADDR.Y_OUT);
      const out: Record<string, number> = {};
      fillParams(defs, new Float32Array(memory.buffer, ADDR.Y_OUT, defs.length), out);
      return out;
    },
  };
}

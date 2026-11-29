// ============================================================================
// Normalization kernel — Rust → WASM SIMD build (kernel/) + JS reference implementation.
// ============================================================================
import { KERNEL_LOCAL_B64, KERNEL_SHARED_B64 } from '../generated/kernel-wasm';
import { NP } from '../core/stats';
import { BLOCK, BLOCK_FLOATS } from './layout';

export interface Kernel {
  readonly kind: 'wasm-simd' | 'js';
  prepareX(rawPtr: number, hatPtr: number, invRef: number): void;
  computeD(xPtr: number, dPtr: number): void;
  project(blocksPtr: number, k: number, xHatPtr: number, dPtr: number, outPtr: number): void;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function loadWasmKernel(memory: WebAssembly.Memory, shared: boolean): Promise<Kernel> {
  const bytes = b64ToBytes(shared ? KERNEL_SHARED_B64 : KERNEL_LOCAL_B64);
  const module = await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>);
  const instance = await WebAssembly.instantiate(module, { env: { memory } });
  const e = instance.exports as unknown as {
    kernel_version(): number;
    prepare_x(raw: number, hat: number, inv: number): void;
    compute_d(x: number, d: number): void;
    project(b: number, k: number, xh: number, d: number, o: number): void;
  };
  if (e.kernel_version() !== 2) throw new Error('kernel version mismatch');
  return {
    kind: 'wasm-simd',
    prepareX: e.prepare_x,
    computeD: e.compute_d,
    project: e.project,
  };
}

/** Pure-JS reference of the exact same math (used by tests and as a fallback). */
export function jsKernel(memory: WebAssembly.Memory): Kernel {
  const f32 = () => new Float32Array(memory.buffer);
  return {
    kind: 'js',
    prepareX(raw, hat, inv) {
      const m = f32();
      for (let i = 0; i < NP; i++) m[(hat >> 2) + i] = Math.log1p(Math.max(0, m[(raw >> 2) + i]) * inv);
    },
    computeD(x, d) {
      const m = f32();
      const xo = x >> 2;
      const dout = d >> 2;
      for (let i = 0; i < NP; i++)
        for (let j = 0; j < NP; j++) {
          const diff = m[xo + i] - m[xo + j];
          m[dout + i * NP + j] = Math.sign(diff) * Math.log1p(Math.abs(diff));
        }
    },
    project(blocks, k, xh, d, out) {
      const m = f32();
      for (let kk = 0; kk < k; kk++) {
        const b = (blocks >> 2) + kk * BLOCK_FLOATS;
        let z = m[b + BLOCK.BIAS];
        for (let q = 0; q < NP * NP; q++) z += m[b + q] * m[(d >> 2) + q];
        for (let q = 0; q < NP; q++) z += m[b + BLOCK.BASE + q] * m[(xh >> 2) + q];
        z = Math.max(-20, Math.min(20, z));
        const s = 1 / (1 + Math.exp(-z));
        const lo = m[b + BLOCK.LO];
        const hi = m[b + BLOCK.HI];
        m[(out >> 2) + kk] = lo + (hi - lo) * s;
      }
    },
  };
}

export function simdSupported(): boolean {
  // smallest module using a v128 instruction
  const probe = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 22, 1, 20, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 11,
  ]);
  try {
    return WebAssembly.validate(probe);
  } catch {
    return false;
  }
}

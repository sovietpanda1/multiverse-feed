// ============================================================================
// Spec → bytes.  Compiles a GameSpec into the block matrix B^(Y) (one 640-byte
// W^(Y,k) block per local parameter) + the spec JSON, laid out exactly as a
// ring slot. The worker memcpy's this image into the bus once, at prefetch.
// ============================================================================
import { NP, STATS, STAT_INDEX, X_HAT_0, type StatName } from '../core/stats';
import {
  BLOCK,
  BLOCK_FLOATS,
  K_MAX,
  SLOT_BLOCKS_OFFSET,
  SLOT_HDR,
  SLOT_SPEC_MAX,
  SLOT_SPEC_OFFSET,
} from '../bus/layout';
import { GENRE_INDEX, paramsFor, type LocalParamDef } from '../genres/params';
import { hash32 } from './rng';
import type { GameSpec } from './schema';

/** Maximum Σ|diff weights| per parameter after mods — caps how much "build shape" can move a param. */
export const DIFF_BUDGET = 1.0;

const logit = (p: number) => Math.log(p / (1 - p));

export interface CompiledParam {
  def: LocalParamDef;
  base: number[]; // NP
  diff: [StatName, StatName, number][];
  bias: number;
}

/** The balance-preserving part: mods reshape, budgets re-normalize, bias re-calibrates. */
export function compileParam(def: LocalParamDef, spec: GameSpec): CompiledParam {
  // 1. base weights normalized to Σ|w| = 1, then topic/LLM mods applied
  const w = new Array<number>(NP).fill(0);
  const raw = STATS.map((s) => def.base[s] ?? 0);
  const rawSum = raw.reduce((a, b) => a + Math.abs(b), 0) || 1;
  STATS.forEach((_, i) => (w[i] = raw[i] / rawSum));
  for (const m of spec.mods.base) if (m.param === def.key) w[STAT_INDEX[m.stat]] = Math.max(0, w[STAT_INDEX[m.stat]] + m.delta);
  // 2. re-normalize to the template's gain → total sensitivity is topic-independent
  let sum = w.reduce((a, b) => a + Math.abs(b), 0);
  if (sum < 1e-6) {
    STATS.forEach((_, i) => (w[i] = raw[i] / rawSum));
    sum = 1;
  }
  for (let i = 0; i < NP; i++) w[i] = (w[i] / sum) * def.gain;

  // 3. differential terms, capped by DIFF_BUDGET
  const diff: [StatName, StatName, number][] = [
    ...def.diff,
    ...spec.mods.diff.filter((m) => m.param === def.key).map((m) => [m.a, m.b, m.delta] as [StatName, StatName, number]),
  ];
  const dSum = diff.reduce((a, d) => a + Math.abs(d[2]), 0);
  const scale = dSum > DIFF_BUDGET ? DIFF_BUDGET / dSum : 1;
  const diffScaled = diff.map(([a, b, v]) => [a, b, v * scale] as [StatName, StatName, number]);

  // 4. bias: a fresh player (x_hat = X_HAT_0 everywhere, so D = 0) lands exactly on `start`
  let z0 = 0;
  for (let i = 0; i < STATS.length; i++) z0 += w[i] * X_HAT_0;
  return { def, base: w, diff: diffScaled, bias: logit(def.start) - z0 };
}

/** Dense 160-float block for one parameter. */
export function writeBlock(out: Float32Array, offset: number, c: CompiledParam): void {
  out.fill(0, offset, offset + BLOCK_FLOATS);
  for (const [a, b, v] of c.diff) {
    // D is antisymmetric (D_ba = −D_ab): splitting v as +v/2, −v/2 makes Σ W∘D = v·D_ab exactly
    const ia = STAT_INDEX[a];
    const ib = STAT_INDEX[b];
    out[offset + ia * NP + ib] += v / 2;
    out[offset + ib * NP + ia] -= v / 2;
  }
  for (let i = 0; i < NP; i++) out[offset + BLOCK.BASE + i] = c.base[i];
  out[offset + BLOCK.BIAS] = c.bias;
  out[offset + BLOCK.LO] = c.def.lo;
  out[offset + BLOCK.HI] = c.def.hi;
}

export function compileBlocks(spec: GameSpec): Float32Array {
  const defs = paramsFor(spec.genre);
  if (defs.length > K_MAX) throw new Error('too many local params');
  const blocks = new Float32Array(defs.length * BLOCK_FLOATS);
  defs.forEach((d, k) => writeBlock(blocks, k * BLOCK_FLOATS, compileParam(d, spec)));
  return blocks;
}

/** Full slot image: [header | blocks | … | spec JSON]. Built in private memory, then memcpy'd. */
export function composeSlotImage(spec: GameSpec): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(spec));
  if (json.byteLength > SLOT_SPEC_MAX) throw new Error(`spec too large: ${json.byteLength}`);
  const image = new Uint8Array(SLOT_SPEC_OFFSET + json.byteLength);
  const hdr = new Int32Array(image.buffer, 0, 16);
  const blocks = compileBlocks(spec);
  hdr[SLOT_HDR.GENRE] = GENRE_INDEX[spec.genre];
  hdr[SLOT_HDR.K] = blocks.length / BLOCK_FLOATS;
  hdr[SLOT_HDR.SPEC_LEN] = json.byteLength;
  hdr[SLOT_HDR.SPEC_HASH] = hash32(JSON.stringify(spec)) | 0;
  hdr[SLOT_HDR.SYNERGY_MILLI] = Math.round(spec.synergy.score * 1000);
  hdr[SLOT_HDR.SOURCE] = spec.source === 'llm' ? 1 : 0;
  image.set(new Uint8Array(blocks.buffer), SLOT_BLOCKS_OFFSET);
  image.set(json, SLOT_SPEC_OFFSET);
  return image;
}

// ============================================================================
// ECS — Structure-of-Arrays, fixed capacity, living INSIDE the WASM Bus memory.
// Genres are not engines: they are sets of systems + a config over this one world.
// A hot-swap = reset(): zero the masks and rebuild the free list. No allocation.
// ============================================================================
import { ADDR } from '../bus/layout';

export const CAPACITY = 1024;

/** Component bits (an entity's archetype is its mask). */
export const C = {
  POS: 1 << 0,
  VEL: 1 << 1,
  HEALTH: 1 << 2,
  RENDER: 1 << 3,
  PLAYER: 1 << 4,
  ENEMY: 1 << 5,
  CHASE: 1 << 6,
  PROJECTILE: 1 << 7,
  PICKUP: 1 << 8,
  STATION: 1 << 9,
  WORKER: 1 << 10,
  BOSS: 1 << 11,
  FLOATER: 1 << 12, // floating text / particles
} as const;

const F32_FIELDS = ['x', 'y', 'vx', 'vy', 'hp', 'maxHp', 'radius', 'speed', 'damage', 'cooldown', 'timer', 'value'] as const;
const I32_FIELDS = ['mask', 'kind', 'team', 'glyph', 'target', 'level'] as const;
type F32Field = (typeof F32_FIELDS)[number];
type I32Field = (typeof I32_FIELDS)[number];

const HEADER_BYTES = 64;
const ARRAY_BYTES = CAPACITY * 4;
export const ECS_BYTES = HEADER_BYTES + (F32_FIELDS.length + I32_FIELDS.length + 1) * ARRAY_BYTES;

export type World = { [K in F32Field]: Float32Array } & { [K in I32Field]: Int32Array } & WorldCore;

interface WorldCore {
  readonly header: Int32Array; // [0]=highWater [1]=freeTop [2]=alive
  readonly free: Int32Array;
  create(mask: number): number;
  destroy(id: number): void;
  reset(): void;
  readonly highWater: number;
  readonly alive: number;
}

export function createWorld(buffer: ArrayBufferLike, base: number = ADDR.ECS): World {
  let off = base;
  const header = new Int32Array(buffer, off, HEADER_BYTES / 4);
  off += HEADER_BYTES;
  const w: Record<string, unknown> = { header };
  for (const f of F32_FIELDS) {
    w[f] = new Float32Array(buffer, off, CAPACITY);
    off += ARRAY_BYTES;
  }
  for (const f of I32_FIELDS) {
    w[f] = new Int32Array(buffer, off, CAPACITY);
    off += ARRAY_BYTES;
  }
  const free = new Int32Array(buffer, off, CAPACITY);
  w.free = free;
  const world = w as unknown as World;
  const all = [...F32_FIELDS.map((f) => world[f]), ...I32_FIELDS.map((f) => world[f])];

  Object.assign(world, {
    create(mask: number): number {
      const top = header[1];
      if (top <= 0) return -1; // world full — callers treat as "spawn skipped"
      const id = free[top - 1];
      header[1] = top - 1;
      for (const a of all) a[id] = 0;
      world.mask[id] = mask;
      world.target[id] = -1;
      if (id + 1 > header[0]) header[0] = id + 1;
      header[2]++;
      return id;
    },
    destroy(id: number): void {
      if (world.mask[id] === 0) return;
      world.mask[id] = 0;
      free[header[1]++] = id;
      header[2]--;
    },
    reset(): void {
      world.mask.fill(0);
      // ids handed out low-first: push in reverse
      for (let i = 0; i < CAPACITY; i++) free[i] = CAPACITY - 1 - i;
      header[0] = 0;
      header[1] = CAPACITY;
      header[2] = 0;
    },
  });
  Object.defineProperty(world, 'highWater', { get: () => header[0] });
  Object.defineProperty(world, 'alive', { get: () => header[2] });
  world.reset();
  return world;
}

/** Allocation-free iteration over entities matching `mask`. */
export function each(w: World, mask: number, fn: (id: number) => void): void {
  const n = w.highWater;
  const m = w.mask;
  for (let id = 0; id < n; id++) if ((m[id] & mask) === mask) fn(id);
}

export function firstWith(w: World, mask: number): number {
  const n = w.highWater;
  for (let id = 0; id < n; id++) if ((w.mask[id] & mask) === mask) return id;
  return -1;
}

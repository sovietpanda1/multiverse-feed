// ============================================================================
// Seeded grid dungeon for the first-person D&D crawler (procedural-gen skill:
// one seed → identical layout; accept only layouts that pass checks).
// Rooms are carved first, then joined in order by L-shaped corridors, so every room is
// reachable from the start (verified by BFS in tests/dnd5e.test.ts).
// ============================================================================
import { rng } from '../z/rng';

export const WALL = 1;
export const FLOOR = 0;

export interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface Dungeon {
  w: number;
  h: number;
  cells: Uint8Array;
  rooms: Room[];
  start: { x: number; y: number; dir: number };
}

/** 0 = north (−y), 1 = east, 2 = south, 3 = west */
export const DIRS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

export function generateDungeon(seed: number, roomCount = 5, size = 17): Dungeon {
  for (let attempt = 0; attempt < 50; attempt++) {
    const r = rng(seed + attempt * 7919);
    const cells = new Uint8Array(size * size).fill(WALL);
    const rooms: Room[] = [];
    for (let tries = 0; rooms.length < roomCount && tries < 400; tries++) {
      const w = 3 + Math.floor(r() * 2);
      const h = 3 + Math.floor(r() * 2);
      const x = 1 + Math.floor(r() * (size - w - 2));
      const y = 1 + Math.floor(r() * (size - h - 2));
      // keep a 1-cell wall margin between rooms
      if (rooms.some((o) => x <= o.x + o.w && x + w >= o.x && y <= o.y + o.h && y + h >= o.y)) continue;
      rooms.push({ x, y, w, h, cx: x + Math.floor(w / 2), cy: y + Math.floor(h / 2) });
    }
    if (rooms.length < roomCount) continue;
    // order rooms along a path so the boss room is the furthest from the start
    const ordered = [rooms[0]];
    const left = rooms.slice(1);
    while (left.length) {
      const last = ordered[ordered.length - 1];
      left.sort((a, b) => Math.abs(a.cx - last.cx) + Math.abs(a.cy - last.cy) - (Math.abs(b.cx - last.cx) + Math.abs(b.cy - last.cy)));
      ordered.push(left.shift()!);
    }
    for (const o of ordered) for (let yy = o.y; yy < o.y + o.h; yy++) for (let xx = o.x; xx < o.x + o.w; xx++) cells[yy * size + xx] = FLOOR;
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1];
      const b = ordered[i];
      const horizFirst = r() < 0.5;
      const carve = (x0: number, y0: number, x1: number, y1: number) => {
        for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) cells[y0 * size + x] = FLOOR;
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) cells[y * size + x1] = FLOOR;
      };
      if (horizFirst) carve(a.cx, a.cy, b.cx, b.cy);
      else {
        for (let y = Math.min(a.cy, b.cy); y <= Math.max(a.cy, b.cy); y++) cells[y * size + a.cx] = FLOOR;
        for (let x = Math.min(a.cx, b.cx); x <= Math.max(a.cx, b.cx); x++) cells[b.cy * size + x] = FLOOR;
      }
    }
    const s = ordered[0];
    // face toward the next room
    const n = ordered[1];
    const dx = n.cx - s.cx;
    const dy = n.cy - s.cy;
    const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    return { w: size, h: size, cells, rooms: ordered, start: { x: s.cx, y: s.cy, dir } };
  }
  throw new Error('dungeon generation failed');
}

export const isWall = (d: Dungeon, x: number, y: number) =>
  x < 0 || y < 0 || x >= d.w || y >= d.h || d.cells[y * d.w + x] === WALL;

/** BFS distances (in steps) from (x, y); unreachable = -1. */
export function distances(d: Dungeon, x: number, y: number): Int32Array {
  const dist = new Int32Array(d.w * d.h).fill(-1);
  const q = [y * d.w + x];
  dist[q[0]] = 0;
  for (let h = 0; h < q.length; h++) {
    const i = q[h];
    const cx = i % d.w;
    const cy = Math.floor(i / d.w);
    for (const [ddx, ddy] of DIRS) {
      const nx = cx + ddx;
      const ny = cy + ddy;
      if (isWall(d, nx, ny)) continue;
      const j = ny * d.w + nx;
      if (dist[j] >= 0) continue;
      dist[j] = dist[i] + 1;
      q.push(j);
    }
  }
  return dist;
}

export function roomAt(d: Dungeon, x: number, y: number): number {
  return d.rooms.findIndex((o) => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h);
}

/** Next step from (x,y) toward (tx,ty) along a shortest path (for monsters closing in). */
export function stepToward(d: Dungeon, x: number, y: number, tx: number, ty: number, blocked: (x: number, y: number) => boolean): [number, number] | null {
  const dist = distances(d, tx, ty);
  let best: [number, number] | null = null;
  let bd = dist[y * d.w + x];
  for (const [ddx, ddy] of DIRS) {
    const nx = x + ddx;
    const ny = y + ddy;
    if (isWall(d, nx, ny) || blocked(nx, ny)) continue;
    const v = dist[ny * d.w + nx];
    if (v >= 0 && v < bd) {
      bd = v;
      best = [nx, ny];
    }
  }
  return best;
}

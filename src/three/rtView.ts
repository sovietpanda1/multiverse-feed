// ============================================================================
// three.js view for every live genre (renders an RtState; never mutates it).
//   maps     dungeon → KayKit floor + wall pieces · arena → floor + walls + column/crate/barrel
//            obstacles · field → grass, lines, hedges (sport adds goals, sandbox the blueprint)
//   actors   KayKit rigs (SkeletonUtils clones, one mixer each); locomotion clip + playback rate
//            from the real speed; facing = the sim's yaw (= the movement direction), smoothed
//            along the shortest arc; a coloured ring + blob shadow under every body
//   cameras  topdown diorama (follows you) · overview (whole map) · third-person (behind you,
//            yaw follows your look) · first-person (eye height, your own body hidden)
// ============================================================================
import * as THREE from 'three';
import { attachWeapon, cloneCharacter, type CharKey, type DndAssets, type PieceKey } from './assets';
import type { CameraMode, Ent, RtEvent, RtState } from '../rt/core';
import type { GenreId } from '../genres/params';
import { placePiece, type LoadedTheme } from './themes';

/** metres per sim cell */
export const S = 2;

const CLIP: Record<string, string> = {
  idle: 'Idle',
  combat: 'Idle_Combat',
  walk: 'Walking_A',
  run: 'Running_A',
  attack: '1H_Melee_Attack_Chop',
  stab: '1H_Melee_Attack_Stab',
  heavy: '2H_Melee_Attack_Chop',
  cast: 'Spellcast_Shoot',
  hit: 'Hit_A',
  death: 'Death_A',
  cheer: 'Cheer',
  use: 'Interact',
  dodge: 'Dodge_Backward',
  block: 'Block',
  awake: 'Skeletons_Awaken_Floor',
};

const SKEL_GEAR: Record<string, [string, 'r' | 'l'][]> = {
  skel_minion: [['skeleton_blade', 'r']],
  skel_warrior: [['skeleton_axe', 'r'], ['skeleton_shield_small_a', 'l']],
  skel_rogue: [['skeleton_blade', 'r'], ['skeleton_blade', 'l']],
  skel_mage: [['skeleton_staff', 'r']],
};

/** what each hero carries, per genre (undefined → the class default) */
function loadoutFor(genre: GenreId, look: string): string[] | undefined {
  if (genre === 'fps' || genre === 'tps') return look === 'rogue' ? ['2H_Crossbow'] : look === 'wizard' ? ['1H_Wand', 'Spellbook_open'] : [];
  if (genre === 'sport' || genre === 'simulation') return [];
  if (genre === 'tycoon') return look === 'cleric' ? ['Mug'] : [];
  if (genre === 'sandbox') return look === 'cleric' ? ['1H_Axe'] : look === 'fighter' ? ['2H_Sword'] : [];
  return undefined;
}

export const TEAM_COLORS = [0x4f8ef7, 0xef476f, 0x06d6a0, 0xffd166, 0xb388ff, 0xff9f1c, 0x48cae4, 0xf15bb5, 0x9ef01a, 0xe0e0e0];
const BLOCK_COLORS = [0x9aa0a6, 0xa0703c, 0xd64545];
const JOB_ROOF = [0x6fbf4a, 0xf2c14e, 0xb388ff, 0x8d99ae];

interface Actor {
  id: number;
  ent: Ent;
  root: THREE.Object3D;
  body: THREE.Object3D | null;
  mixer: THREE.AnimationMixer | null;
  actions: Map<string, THREE.AnimationAction>;
  cur: THREE.AnimationAction | null;
  oneShot: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  dead: boolean;
  ring: THREE.Mesh | null;
  flash: number;
  spin: number;
  key: string;
}

const angDiff = (a: number, b: number) => ((((b - a) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;

export interface MeView {
  ent: number;
  team: number;
  /** locally predicted position/yaw of your own avatar (cells), when available */
  pred: { x: number; y: number; yaw: number } | null;
}

export class RtView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 450 / 800, 0.1, 160);
  private actors = new Map<number, Actor>();
  private world = new THREE.Group();
  private blocks = new THREE.Group();
  private mapKey = '';
  private blockKey = '';
  private camTarget = new THREE.Vector3();
  private camPos = new THREE.Vector3(0, 30, 20);
  private sun = new THREE.DirectionalLight(0xfff1dc, 1.6);
  private hemi = new THREE.HemisphereLight(0xbfd8ff, 0x3a2f25, 1.2);
  private lantern = new THREE.PointLight(0xffc27a, 0, 18, 1.6);
  private gun = new THREE.Group();
  private ringGeo = new THREE.RingGeometry(0.42, 0.58, 28);
  private shadowGeo = new THREE.CircleGeometry(0.5, 20);
  private shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false });
  private t = 0;
  mode: CameraMode = 'topdown';
  /** topdown camera distance multiplier (open fields want to see more of the map) */
  zoom = 1;
  /** third/first-person look yaw (radians, sim convention: atan2(dx, dy)) */
  lookYaw = 0;
  private genre: GenreId = 'roguelike';
  /** the world this game is dressed in (null / dungeon → the original KayKit dungeon look) */
  theme: LoadedTheme | null = null;

  constructor(readonly canvas: HTMLCanvasElement, private readonly a: DndAssets) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.75, devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.sun.position.set(-10, 24, 12);
    this.scene.add(this.hemi, this.sun, this.lantern, this.world, this.blocks, this.camera);
    // first-person weapon: a low-poly crossbow in the lower right (the camera is in the scene)
    const wood = new THREE.MeshStandardMaterial({ color: 0x7a4a26, roughness: 0.8 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.6, roughness: 0.35 });
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.5), wood);
    const bow = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.03, 0.04), metal);
    bow.position.z = -0.22;
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.4), metal);
    bolt.rotation.x = Math.PI / 2;
    bolt.position.set(0, 0.05, -0.12);
    this.gun.add(stock, bow, bolt);
    this.gun.position.set(0.17, -0.16, -0.38);
    this.gun.scale.setScalar(0.55);
    this.gun.visible = false;
    this.camera.add(this.gun);
  }

  resize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- map
  private instance(piece: PieceKey, mats: THREE.Matrix4[], into = this.world): void {
    if (!mats.length) return;
    const src = this.a.pieces[piece];
    src.updateMatrixWorld(true);
    src.traverse((n) => {
      const m = n as THREE.Mesh;
      if (!m.isMesh) return;
      const im = new THREE.InstancedMesh(m.geometry, m.material, mats.length);
      mats.forEach((p, i) => im.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(p, m.matrixWorld)));
      im.instanceMatrix.needsUpdate = true;
      into.add(im);
    });
  }

  private boxes(color: number, mats: THREE.Matrix4[], geo: THREE.BufferGeometry, opts: THREE.MeshStandardMaterialParameters = {}): THREE.InstancedMesh | null {
    if (!mats.length) return null;
    const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...opts }), mats.length);
    mats.forEach((m, i) => im.setMatrixAt(i, m));
    im.instanceMatrix.needsUpdate = true;
    return im;
  }

  private buildMap(st: RtState): void {
    const key = `${st.genre}:${st.seed}:${st.map.w}x${st.map.h}:${this.theme?.def.id ?? '-'}:${this.mode === 'third' || this.mode === 'first' ? 'close' : 'far'}`;
    if (key === this.mapKey) return;
    this.mapKey = key;
    this.blockKey = '';
    this.genre = st.genre;
    this.world.clear();
    // a themed world recolours the lights — restore the original look first
    this.hemi.color.setHex(0xbfd8ff);
    this.hemi.groundColor.setHex(0x3a2f25);
    this.sun.color.setHex(0xfff1dc);
    if (this.theme && this.theme.def.id !== 'dungeon') {
      this.buildThemed(st, this.theme);
      return;
    }
    const m = st.map;
    const W = m.w;
    const H = m.h;
    const isSolid = (x: number, y: number) => x < 0 || y < 0 || x >= W || y >= H || m.solid[y * W + x] === 1;
    const border = (x: number, y: number) => x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1;
    const placed = st.arr.cells; // sandbox: built blocks are drawn separately
    let k = st.seed >>> 0;
    const rnd = () => ((k = (k * 1664525 + 1013904223) >>> 0) / 4294967296);
    const m4 = (x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = sx) =>
      new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(sx, sy, sz));
    const cx = (x: number) => (x + 0.5) * S;

    if (m.kind === 'field') {
      // ---- outdoor: grass, mowing stripes, hedges, trees/rocks for interior obstacles
      this.scene.background = new THREE.Color(0x8fd3ff);
      this.scene.fog = new THREE.Fog(0x8fd3ff, 40, 110);
      this.hemi.intensity = 1.5;
      this.sun.intensity = 2.0;
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(W * S + 60, H * S + 60), new THREE.MeshStandardMaterial({ color: 0x5aa54a, roughness: 1 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set((W * S) / 2, -0.01, (H * S) / 2);
      this.world.add(ground);
      const stripes: THREE.Matrix4[] = [];
      for (let x = 1; x < W - 1; x += 2) stripes.push(m4(cx(x), 0.003, (H * S) / 2, 0, S, 1, (H - 2) * S));
      const stripe = this.boxes(0x67b457, stripes, new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), { flatShading: false });
      if (stripe) this.world.add(stripe);
      const hedges: THREE.Matrix4[] = [];
      const trees: THREE.Matrix4[] = [];
      const rocks: THREE.Matrix4[] = [];
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          if (!isSolid(x, y) || (placed && placed[y * W + x] >= 0)) continue;
          if (border(x, y)) hedges.push(m4(cx(x), 0.45, cx(y), 0, S, 0.9, S));
          else if (rnd() < 0.5) trees.push(m4(cx(x), 0, cx(y), rnd() * 6, 1 + rnd() * 0.3));
          else rocks.push(m4(cx(x), 0.5, cx(y), rnd() * 6, 1.1 + rnd() * 0.4));
        }
      const hedge = this.boxes(0x2f7d32, hedges, new THREE.BoxGeometry(1, 1, 1));
      if (hedge) this.world.add(hedge);
      const trunk = this.boxes(0x7a4a26, trees.map((t) => t.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.7, 0))), new THREE.CylinderGeometry(0.18, 0.24, 1.4, 6));
      const crown = this.boxes(0x2e8b3e, trees.map((t) => t.clone().multiply(new THREE.Matrix4().makeTranslation(0, 2.2, 0))), new THREE.ConeGeometry(1.0, 2.4, 7));
      const rock = this.boxes(0x8d8f94, rocks, new THREE.DodecahedronGeometry(0.75, 0));
      for (const o of [trunk, crown, rock]) if (o) this.world.add(o);
      if (st.genre === 'sport') this.buildPitch(W, H);
      if (st.arr.bp) {
        // sandbox blueprint: translucent ghosts where blocks belong
        for (let t = 0; t < 3; t++) {
          const ghosts: THREE.Matrix4[] = [];
          st.arr.bp.forEach((b, i) => b === t && ghosts.push(m4(cx(i % W), 0.5, cx(Math.floor(i / W)), 0, S * 0.92, 1, S * 0.92)));
          const g = this.boxes(BLOCK_COLORS[t], ghosts, new THREE.BoxGeometry(1, 1, 1), { transparent: true, opacity: 0.28, depthWrite: false });
          if (g) this.world.add(g);
        }
      }
      return;
    }

    // ---- indoor-ish: dungeon (corridors) or arena (walled courtyard with cover)
    const dungeon = m.kind === 'dungeon';
    this.scene.background = new THREE.Color(dungeon ? 0x07060a : 0x1b1a2a);
    this.scene.fog = new THREE.Fog(dungeon ? 0x07060a : 0x1b1a2a, dungeon ? 22 : 36, dungeon ? 48 : 90);
    this.hemi.intensity = dungeon ? 0.9 : 1.25;
    this.sun.intensity = dungeon ? 0.5 : 1.4;
    const floors: THREE.Matrix4[] = [];
    const walls: THREE.Matrix4[] = [];
    const torches: THREE.Matrix4[] = [];
    const cover: Record<'column' | 'crates_stacked' | 'barrel_large', THREE.Matrix4[]> = { column: [], crates_stacked: [], barrel_large: [] };
    const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    let wallCount = 0;
    const tile = S / 4; // KayKit pieces are 4 m
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const solid = isSolid(x, y);
        if (solid && !dungeon && !border(x, y)) {
          // arena cover: a floor tile + a prop that fills the cell
          floors.push(m4(cx(x), 0, cx(y), 0, tile, 1, tile));
          const v = rnd();
          const key = v < 0.4 ? 'column' : v < 0.75 ? 'crates_stacked' : 'barrel_large';
          cover[key].push(m4(cx(x), 0, cx(y), Math.floor(rnd() * 4) * (Math.PI / 2), key === 'column' ? 0.62 : 0.85, key === 'column' ? 0.55 : 0.85));
          continue;
        }
        if (solid) continue;
        floors.push(m4(cx(x), 0, cx(y), 0, tile, 1, tile));
        DIRS.forEach(([dx, dy], dir) => {
          if (!isSolid(x + dx, y + dy) || (!dungeon && !border(x + dx, y + dy))) return;
          const ry = dir % 2 === 0 ? 0 : Math.PI / 2;
          walls.push(m4(cx(x) + (dx * S) / 2, 0, cx(y) + (dy * S) / 2, ry, tile, dungeon ? 0.32 : 0.26, tile));
          if (++wallCount % 6 === 0) torches.push(m4(cx(x) + dx * (S / 2 - 0.25), 0.85, cx(y) + dy * (S / 2 - 0.25), Math.atan2(-dx, -dy), 0.55));
        });
      }
    this.instance('floor_tile_large', floors);
    this.instance('wall', walls);
    this.instance('torch_mounted', torches);
    for (const [key, mats] of Object.entries(cover)) this.instance(key as PieceKey, mats);
  }

  /** instanced copies of a theme piece (one draw per mesh, however many cells use it) */
  private themedInstances(t: LoadedTheme, name: string, placements: THREE.Matrix4[]): void {
    if (!placements.length) return;
    const src = t.pieces.get(name);
    if (!src) return;
    src.updateMatrixWorld(true);
    src.traverse((n) => {
      const m = n as THREE.Mesh;
      if (!m.isMesh) return;
      const im = new THREE.InstancedMesh(m.geometry, m.material, placements.length);
      placements.forEach((p, i) => im.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(p, m.matrixWorld)));
      im.instanceMatrix.needsUpdate = true;
      this.world.add(im);
    });
  }

  /** a themed world: ground, walls from the theme's pieces, dressing outside the arena, its light */
  private buildThemed(st: RtState, t: LoadedTheme): void {
    const d = t.def;
    const m = st.map;
    const W = m.w;
    const H = m.h;
    this.scene.background = new THREE.Color(d.sky);
    this.scene.fog = new THREE.Fog(d.sky, d.fog[0], d.fog[1]);
    this.hemi.color.setHex(d.hemi[0]);
    this.hemi.groundColor.setHex(d.hemi[1]);
    this.hemi.intensity = d.hemi[2];
    this.sun.color.setHex(d.sun[0]);
    this.sun.intensity = d.sun[1];
    let k = st.seed >>> 0;
    const rnd = () => ((k = (k * 1664525 + 1013904223) >>> 0) / 4294967296);
    const isSolid = (x: number, y: number) => x < 0 || y < 0 || x >= W || y >= H || m.solid[y * W + x] === 1;
    const at = (x: number, y: number, size: number, rot: number, lift = 0) =>
      new THREE.Matrix4().compose(new THREE.Vector3((x + 0.5) * S, lift, (y + 0.5) * S), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rot, 0)), new THREE.Vector3(size, size, size));
    // ground: a big base plane + a subtle checker so movement reads, or the theme's floor tile
    const base = new THREE.Mesh(new THREE.PlaneGeometry(W * S + 80, H * S + 80), new THREE.MeshStandardMaterial({ color: d.ground[0], roughness: 1 }));
    base.rotation.x = -Math.PI / 2;
    base.position.set((W * S) / 2, -0.02, (H * S) / 2);
    this.world.add(base);
    if (d.floor && t.pieces.has(d.floor)) {
      const tiles: THREE.Matrix4[] = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!isSolid(x, y)) tiles.push(at(x, y, S * 1.001, 0, -0.01));
      this.themedInstances(t, d.floor, tiles);
    } else {
      const alt: THREE.Matrix4[] = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x + y) % 2 && !isSolid(x, y)) alt.push(at(x, y, S, 0, 0.001));
      const tile = this.boxes(d.ground[1], alt, new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), { flatShading: false });
      if (tile) this.world.add(tile);
    }
    // walls: every solid cell gets one of the theme's pieces (deterministic per cell)
    const wallsBy = new Map<string, THREE.Matrix4[]>();
    // a camera close behind the player (third/first person) must see over the walls
    const close = this.mode === 'third' || this.mode === 'first';
    const maxH = close ? S * 0.9 : S * 2.4 * (d.wallHeight ?? 1);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (!isSolid(x, y)) continue;
        const name = d.walls[Math.floor(rnd() * d.walls.length)];
        if (!name) continue;
        const h = (t.aspect.get(name) ?? 1) * S;
        const s = h > maxH ? (S * maxH) / h : S;
        const list = wallsBy.get(name) ?? [];
        list.push(at(x, y, s * 0.98, Math.floor(rnd() * 4) * (Math.PI / 2)));
        wallsBy.set(name, list);
      }
    for (const [name, mats] of wallsBy) this.themedInstances(t, name, mats);
    // dressing: a ring OUTSIDE the arena (never on walkable cells, so it can't confuse play)
    const decoBy = new Map<string, THREE.Matrix4[]>();
    for (let y = -4; y < H + 4; y++)
      for (let x = -4; x < W + 4; x++) {
        if (x >= 0 && y >= 0 && x < W && y < H) continue;
        if (rnd() > 0.32 || !d.decor.length) continue;
        const name = d.decor[Math.floor(rnd() * d.decor.length)];
        const big = /mountain|hill/.test(name) ? 3 : /cloud/.test(name) ? 2 : 0.9;
        const list = decoBy.get(name) ?? [];
        list.push(at(x, y, S * big, rnd() * Math.PI * 2, /cloud/.test(name) ? S * 4 : 0));
        decoBy.set(name, list);
      }
    for (const [name, mats] of decoBy) this.themedInstances(t, name, mats);
    if (st.genre === 'sport') this.buildPitch(W, H);
  }

  /** an entity drawn with the theme's model for its look (crates, pickups, hazards, buildings…) */
  private themedBody(e: Ent): THREE.Object3D | null {
    const t = this.theme;
    if (!t || t.def.id === 'dungeon') return null;
    const names = t.def.looks[e.look];
    if (!names?.length) return null;
    const name = names[e.id % names.length];
    const size =
      e.kind === 'pickup' ? S * 0.42
      : e.kind === 'prop' ? S * Math.min(0.85, e.r * 2.1)
      : e.kind === 'building' ? S * 0.95
      : e.kind === 'mob' ? S * Math.max(0.6, e.r * 2.4)
      : S * 0.5;
    return placePiece(t, name, size, 0, e.kind === 'building' ? S * 1.8 : S * 1.1);
  }

  private buildPitch(W: number, H: number): void {
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const line = (x: number, z: number, w: number, d: number) => {
      const o = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), white);
      o.position.set(x, 0.01, z);
      this.world.add(o);
    };
    const L = S;
    const R = (W - 1) * S;
    const T = S;
    const B = (H - 1) * S;
    line((L + R) / 2, T, R - L, 0.12);
    line((L + R) / 2, B, R - L, 0.12);
    line(L, (T + B) / 2, 0.12, B - T);
    line(R, (T + B) / 2, 0.12, B - T);
    line((L + R) / 2, (T + B) / 2, 0.12, B - T);
    const circle = new THREE.Mesh(new THREE.RingGeometry(2.6, 2.75, 40).rotateX(-Math.PI / 2), white);
    circle.position.set((L + R) / 2, 0.01, (T + B) / 2);
    this.world.add(circle);
    // goals: posts + crossbar + a net box, at the open mouths (y 4.2..7.8 cells)
    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
    const netMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.45 });
    for (const [gx, side] of [[S * 0.5, -1], [(W - 0.5) * S, 1]] as const) {
      const z0 = 4.2 * S;
      const z1 = 7.8 * S;
      for (const z of [z0, z1]) {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.2, 8), postMat);
        p.position.set(gx, 1.1, z);
        this.world.add(p);
      }
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, z1 - z0, 8), postMat);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(gx, 2.2, (z0 + z1) / 2);
      const net = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.2, z1 - z0, 3, 4, 8), netMat);
      net.position.set(gx + side * 0.7, 1.1, (z0 + z1) / 2);
      this.world.add(bar, net);
    }
  }

  /** sandbox: rebuild the placed blocks when the grid changes */
  private syncBlocks(st: RtState): void {
    const cells = st.arr.cells;
    if (!cells) return;
    const key = cells.join(',');
    if (key === this.blockKey) return;
    this.blockKey = key;
    this.blocks.clear();
    const W = st.map.w;
    for (let t = 0; t < 3; t++) {
      const mats: THREE.Matrix4[] = [];
      cells.forEach((c, i) => {
        if (c !== t) return;
        const h = t === 2 ? 1.6 : 1.1;
        mats.push(new THREE.Matrix4().compose(new THREE.Vector3(((i % W) + 0.5) * S, h / 2, (Math.floor(i / W) + 0.5) * S), new THREE.Quaternion(), new THREE.Vector3(S * 0.96, h, S * 0.96)));
      });
      const b = this.boxes(BLOCK_COLORS[t], mats, new THREE.BoxGeometry(1, 1, 1));
      if (b) this.blocks.add(b);
    }
  }

  // ---------------------------------------------------------------- actors
  private makeActor(e: Ent): Actor {
    const root = new THREE.Group();
    let body: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let ring: THREE.Mesh | null = null;
    let spin = 0;
    const look = e.look;
    if (look in this.a.chars) {
      body = cloneCharacter(this.a, look as CharKey, look.startsWith('skel') ? undefined : look, loadoutFor(this.genre, look));
      for (const [w, hand] of SKEL_GEAR[look] ?? []) attachWeapon(this.a, body, w as never, hand);
      body.scale.setScalar(e.scale * (e.kind === 'unit' ? 0.85 : 1));
      const tint = this.theme?.def.foeTint;
      if (tint && look.startsWith('skel')) {
        // the world recolours its monsters (zombie green, robot steel, gang purple…)
        const c = new THREE.Color(tint);
        body.traverse((n) => {
          const m = n as THREE.Mesh;
          if (!m.isMesh) return;
          const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((x) => {
            const cl = (x as THREE.MeshStandardMaterial).clone();
            cl.color?.multiply(c);
            return cl;
          });
          m.material = Array.isArray(m.material) ? mats : mats[0];
        });
      }
      root.add(body);
      mixer = new THREE.AnimationMixer(body);
      ring = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.03;
      ring.scale.setScalar(Math.max(0.8, e.r * S * 1.1));
      root.add(ring);
    } else if ((body = this.themedBody(e))) {
      spin = e.kind === 'pickup' ? 1.2 : 0;
    } else if (look === 'building') body = this.building(e);
    else if (look === 'ball') {
      body = new THREE.Mesh(new THREE.IcosahedronGeometry(e.r * S * 1.1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, flatShading: true }));
      body.position.y = e.r * S * 1.1;
    } else if (look === 'bolt' || look === 'arrow') {
      const glow = look === 'bolt' ? 0x7fdcff : 0xffd27f;
      body = new THREE.Mesh(
        look === 'bolt' ? new THREE.IcosahedronGeometry(0.2, 0) : new THREE.CylinderGeometry(0.035, 0.035, 0.9, 5).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: glow }),
      );
      body.position.y = 1.1;
    } else if (look === 'potion') {
      body = new THREE.Group();
      const bottle = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff3b5c, emissive: 0x660011, roughness: 0.2 }));
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.22, 8), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
      neck.position.y = 0.3;
      body.add(bottle, neck);
      body.position.y = 0.45;
      spin = 2;
    } else if (look === 'gem') {
      body = new THREE.Mesh(new THREE.OctahedronGeometry(0.32), new THREE.MeshStandardMaterial({ color: [0x7fdcff, 0xb388ff, 0xffd166][e.tag] ?? 0x7fdcff, emissive: 0x222244, flatShading: true }));
      body.position.y = 0.6;
      spin = 2.5;
    } else {
      const piece: PieceKey = look === 'barrel' ? 'barrel_large' : look === 'chest' ? 'chest_gold' : look === 'column' ? 'column' : 'crates_stacked';
      body = this.a.pieces[piece].clone();
      body.scale.setScalar(look === 'crate' && e.kind === 'pickup' ? 0.4 : 0.6);
    }
    if (body && !body.parent) root.add(body);
    if (e.kind !== 'proj') {
      const sh = new THREE.Mesh(this.shadowGeo, this.shadowMat);
      sh.rotation.x = -Math.PI / 2;
      sh.position.y = 0.02;
      sh.scale.setScalar(Math.max(0.6, e.r * S * (look === 'building' ? 1.4 : 1.2)));
      root.add(sh);
    }
    this.scene.add(root);
    const actor: Actor = {
      id: e.id, ent: e, root, body, mixer, actions: new Map(), cur: null, oneShot: 0, x: e.x * S, z: e.y * S, yaw: e.yaw, speed: 0,
      dead: false, ring, flash: 0, spin, key: `${look}:${e.scale}:${e.tag}`,
    };
    mixer?.addEventListener('finished', () => (actor.oneShot = 0));
    if (mixer) this.fadeTo(actor, CLIP.idle);
    this.actors.set(e.id, actor);
    return actor;
  }

  private building(e: Ent): THREE.Object3D {
    const g = new THREE.Group();
    const s = e.scale;
    const job = this.genre === 'simulation';
    const roofColor = job ? JOB_ROOF[e.t] ?? 0x999999 : TEAM_COLORS[e.team % TEAM_COLORS.length];
    const locked = this.genre === 'tycoon' && e.tag === 0;
    const matOpts = locked ? { transparent: true, opacity: 0.35 } : {};
    const walls = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.2, 1.7), new THREE.MeshStandardMaterial({ color: 0xe9dcc5, roughness: 0.9, flatShading: true, ...matOpts }));
    walls.position.y = 0.6;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(1.45, 1.0, 4), new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.7, flatShading: true, ...matOpts }));
    roof.position.y = 1.7;
    roof.rotation.y = Math.PI / 4;
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 0.05), new THREE.MeshStandardMaterial({ color: 0x5b3a1e }));
    door.position.set(0, 0.3, 0.86);
    g.add(walls, roof, door);
    if (this.genre === 'rts') {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.42, 2.6, 8), new THREE.MeshStandardMaterial({ color: 0xbfb6a8, flatShading: true }));
      tower.position.set(0.9, 1.3, -0.9);
      const flag = this.a.pieces[e.team === 0 ? 'banner_patternB_blue' : 'banner_patternA_red'].clone();
      flag.scale.setScalar(0.35);
      flag.position.set(-0.9, 0, 0.95);
      g.add(tower, flag);
    }
    g.scale.setScalar(s * 1.15);
    return g;
  }

  private action(a: Actor, name: string): THREE.AnimationAction | null {
    if (!a.mixer) return null;
    let act = a.actions.get(name);
    if (!act) {
      const clip = this.a.clips[name];
      if (!clip) return null;
      act = a.mixer.clipAction(clip);
      a.actions.set(name, act);
    }
    return act;
  }

  private fadeTo(a: Actor, name: string, once = false, dur = 0.16): void {
    const next = this.action(a, name);
    if (!next || next === a.cur) return;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.timeScale = 1;
    next.play();
    if (a.cur) a.cur.crossFadeTo(next, dur, false);
    a.cur = next;
    if (once) a.oneShot = next.getClip().duration * 0.85;
  }

  /** a sim event → a one-shot animation / flash */
  event(e: RtEvent): void {
    if (e.type !== 'anim') return;
    const a = this.actors.get(e.id);
    if (!a || !a.mixer) return;
    if (e.anim === 'death') {
      a.dead = true;
      this.fadeTo(a, CLIP.death, true, 0.08);
      return;
    }
    if (a.dead) return;
    if (e.anim === 'hit') a.flash = 0.2;
    let clip = CLIP[e.anim] ?? CLIP.attack;
    if (e.anim === 'attack') {
      const look = a.ent.look;
      if (this.genre === 'fps' || this.genre === 'tps' || look === 'wizard' || look === 'skel_mage') clip = CLIP.cast;
      else if (look === 'rogue' || look === 'skel_rogue') clip = CLIP.stab;
      else if (a.ent.scale > 1.4) clip = CLIP.heavy;
    }
    // locomotion keeps the legs: hits while running don't freeze the body
    if (e.anim === 'hit' && a.speed > 0.5) return;
    this.fadeTo(a, clip, true, 0.06);
  }

  /** follow the state; `extrap` = seconds to extrapolate by velocity (online snapshots) */
  sync(st: RtState, me: MeView, dt: number, extrap = 0): void {
    this.buildMap(st);
    this.syncBlocks(st);
    const seen = new Set<number>();
    const k = Math.min(1, dt * 14);
    for (const e of st.ents) {
      if (e.dead && e.kind !== 'avatar' && e.kind !== 'mob' && e.kind !== 'unit') continue;
      let a = this.actors.get(e.id);
      if (a && a.key !== `${e.look}:${e.scale}:${e.tag}` && !a.mixer) {
        this.scene.remove(a.root); // building upgraded / look changed → rebuild
        this.actors.delete(e.id);
        a = undefined;
      }
      if (!a) a = this.makeActor(e);
      a.ent = e;
      seen.add(e.id);
      const mine = e.id === me.ent && me.pred;
      const ex = mine ? me.pred!.x : e.x + e.vx * extrap;
      const ey = mine ? me.pred!.y : e.y + e.vy * extrap;
      const tx = ex * S;
      const tz = ey * S;
      const jump = Math.hypot(tx - a.x, tz - a.z) > 6; // respawn / teleport: no sliding across the map
      const px = a.x;
      const pz = a.z;
      if (e.kind === 'proj' || jump || mine) {
        a.x = tx;
        a.z = tz;
      } else {
        a.x += (tx - a.x) * k;
        a.z += (tz - a.z) * k;
      }
      const sp = dt > 0 ? Math.hypot(a.x - px, a.z - pz) / dt / S : 0;
      a.speed += (sp - a.speed) * Math.min(1, dt * 10);
      const wantYaw = mine ? me.pred!.yaw : e.kind === 'proj' ? Math.atan2(e.vx, e.vy) : e.yaw;
      a.yaw += angDiff(a.yaw, wantYaw) * (e.kind === 'proj' ? 1 : Math.min(1, dt * 16));
      a.root.position.set(a.x, 0, a.z);
      a.root.rotation.y = a.yaw;
      if (a.ring) {
        const ally = me.ent >= 0 && e.team === me.team && e.kind !== 'mob';
        (a.ring.material as THREE.MeshBasicMaterial).color.setHex(e.id === me.ent ? 0xffd166 : e.kind === 'mob' ? 0xff4d4d : ally ? 0x4fc3f7 : TEAM_COLORS[e.team % TEAM_COLORS.length]);
        a.ring.visible = !e.dead;
      }
      // revive (respawn) → stand up again
      if (a.dead && !e.dead) {
        a.dead = false;
        a.oneShot = 0;
        this.fadeTo(a, CLIP.idle, false, 0.1);
      }
      if (!a.dead && e.dead && a.mixer) {
        a.dead = true;
        this.fadeTo(a, CLIP.death, true, 0.08);
      }
      if (a.mixer && !a.dead && a.oneShot <= 0) {
        const clip = a.speed > 2.4 ? CLIP.run : a.speed > 0.25 ? CLIP.walk : st.genre === 'rpg' || st.genre === 'fps' || st.genre === 'tps' ? CLIP.combat : CLIP.idle;
        this.fadeTo(a, clip, false, 0.18);
        if (a.cur && (clip === CLIP.run || clip === CLIP.walk)) a.cur.timeScale = Math.max(0.7, Math.min(1.6, a.speed / (clip === CLIP.run ? 3.4 : 1.4)));
      }
      if (e.kind === 'ball') a.body!.rotation.x += (Math.hypot(e.vx, e.vy) * dt * S) / (e.r * S * 1.1);
      if (e.kind === 'pickup' && e.look === 'crate') a.root.visible = true;
      // first person: hide your own body
      if (a.body) a.body.visible = !(this.mode === 'first' && e.id === me.ent);
    }
    for (const [id, a] of this.actors)
      if (!seen.has(id)) {
        this.scene.remove(a.root);
        this.actors.delete(id);
      }
    // camera target
    const ma = this.actors.get(me.ent);
    if (this.mode === 'board') this.camTarget.set((st.map.w * S) / 2, 0, 1.2 * S);
    else if (this.mode === 'overview' || !ma) this.camTarget.set((st.map.w * S) / 2, 0, (st.map.h * S) / 2);
    else this.camTarget.set(ma.x, 0, ma.z);
    if (this.mode === 'first' || this.mode === 'third') this.gun.visible = this.mode === 'first' && !!ma && !ma.dead;
    else this.gun.visible = false;
    this.lantern.intensity = st.map.kind === 'dungeon' && (!this.theme || this.theme.def.id === 'dungeon') ? 60 : 0;
  }

  render(dt: number, st: RtState | null, shakeX = 0, shakeY = 0): void {
    this.t += dt;
    for (const a of this.actors.values()) {
      a.mixer?.update(dt);
      if (a.oneShot > 0) {
        a.oneShot -= dt;
        if (a.oneShot <= 0 && !a.dead) a.oneShot = 0; // sync() picks the locomotion clip next frame
      }
      if (a.spin && a.body) {
        a.body.rotation.y += dt * a.spin;
        a.body.position.y = (a.ent.look === 'gem' ? 0.6 : 0.45) + Math.sin(this.t * 3 + a.id) * 0.08;
      }
      if (a.flash > 0) a.flash -= dt;
      if (a.dead && a.mixer && a.oneShot <= 0) a.root.position.y = Math.max(-0.4, a.root.position.y - dt * 0.05);
    }
    const c = this.camTarget;
    const sx = shakeX * 0.02;
    const sy = shakeY * 0.02;
    const fw = { x: Math.sin(this.lookYaw), z: Math.cos(this.lookYaw) };
    let want: THREE.Vector3;
    let look: THREE.Vector3;
    switch (this.mode) {
      case 'first':
        this.camera.fov = 70;
        want = new THREE.Vector3(c.x + fw.x * 0.25, 1.55, c.z + fw.z * 0.25);
        look = new THREE.Vector3(c.x + fw.x * 10, 1.35, c.z + fw.z * 10);
        this.camPos.copy(want);
        break;
      case 'third':
        this.camera.fov = 60;
        want = new THREE.Vector3(c.x - fw.x * 5.2 + fw.z * 0.9, 3.4, c.z - fw.z * 5.2 - fw.x * 0.9);
        look = new THREE.Vector3(c.x + fw.x * 5 + fw.z * 0.9, 1.2, c.z + fw.z * 5 - fw.x * 0.9);
        this.camPos.lerp(want, Math.min(1, dt * 10));
        break;
      case 'overview': {
        // fit the whole map in the portrait play band (width is the tight axis on a phone)
        this.camera.fov = 50;
        const w = (st?.map.w ?? 16) * S;
        const h = (st?.map.h ?? 16) * S;
        const halfV = Math.tan(THREE.MathUtils.degToRad(25));
        const dist = Math.max((w / 2 / (halfV * this.camera.aspect)) * 0.95, (h / 2 / halfV) * 0.95);
        want = new THREE.Vector3(c.x, dist * 0.88, c.z + dist * 0.47);
        look = new THREE.Vector3(c.x, 0, c.z + h * 0.1); // the map sits above the thumb buttons
        // the camera pulls far back: push the fog out with it, or a dark map (dungeon fog 22–48 m) renders black
        if (this.scene.fog instanceof THREE.Fog && this.scene.fog.far < dist * 1.6) {
          this.scene.fog.near = dist * 0.9;
          this.scene.fog.far = dist * 1.8;
        }
        this.camPos.lerp(want, Math.min(1, dt * 4));
        break;
      }
      case 'board': {
        // the racers' stage, framed in the band above the 2D board
        this.camera.fov = 50;
        want = new THREE.Vector3(c.x, 2.6, c.z + 21);
        look = new THREE.Vector3(c.x, -2.2, c.z);
        this.camPos.copy(want);
        break;
      }
      default: {
        this.camera.fov = 50;
        const z = this.zoom;
        want = new THREE.Vector3(c.x, 17 * z, c.z + 11 * z);
        look = new THREE.Vector3(c.x, 0.6, c.z + 1.2 * z);
        this.camPos.lerp(want, Math.min(1, dt * 7));
      }
    }
    this.camera.updateProjectionMatrix();
    this.camera.position.set(this.camPos.x + sx, this.camPos.y, this.camPos.z + sy);
    this.camera.lookAt(look);
    this.lantern.position.set(c.x, 3, c.z);
    this.renderer.render(this.scene, this.camera);
  }

  /** an entity's head (or a world point in cells) → logical 450×800 screen coords */
  projectEnt(id: number, height = 2.4): { x: number; y: number; visible: boolean } | null {
    const a = this.actors.get(id);
    if (!a) return null;
    return this.projectWorld(a.x, height * Math.max(0.8, a.ent.scale), a.z);
  }

  projectCell(x: number, y: number, height = 0.5): { x: number; y: number; visible: boolean } {
    return this.projectWorld(x * S, height, y * S);
  }

  private projectWorld(x: number, y: number, z: number) {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * 450, y: (-v.y * 0.5 + 0.5) * 800, visible: v.z < 1 && v.z > -1 };
  }

  /** drop everything of the current game (the renderer and its WebGL context stay) */
  clear(): void {
    for (const a of this.actors.values()) this.scene.remove(a.root);
    this.actors.clear();
    this.world.clear();
    this.blocks.clear();
    this.mapKey = '';
    this.blockKey = '';
  }

  dispose(): void {
    for (const a of this.actors.values()) this.scene.remove(a.root);
    this.actors.clear();
    this.renderer.dispose();
  }
}

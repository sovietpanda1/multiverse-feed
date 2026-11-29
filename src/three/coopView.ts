// ============================================================================
// three.js view of the co-op dungeon (renders a CoopState; never mutates it).
//   • dungeon from KayKit modular pieces, instanced (one draw call per piece mesh)
//   • "diorama" camera: high 3/4 view following the local hero (walls are cut to half height
//     so they never hide the party — the common mobile-RPG cutaway)
//   • lights: hemisphere + local hero lantern + the 3 torches nearest the camera (flickering)
//   • actors: SkeletonUtils clones, one AnimationMixer each, cross-faded clips; one-shot clips
//     (attack, cast, hit, death…) are triggered by sim events
// ============================================================================
import * as THREE from 'three';
import { cloneCharacter, attachWeapon, type CharKey, type DndAssets, type PieceKey } from './assets';
import { DIRS, isWall, type Dungeon } from '../genres/dungeon';
import type { Anim, CoopState, HeroState, MonState, Ref } from '../sim/dndcoop';

export const CELL = 4;
const WALL_SCALE_Y = 0.55;

const CLIP: Record<Anim | 'idle' | 'walk' | 'sleep' | 'stab', string> = {
  idle: 'Idle',
  walk: 'Walking_A',
  attack: '1H_Melee_Attack_Chop',
  stab: '1H_Melee_Attack_Stab',
  cast: 'Spellcast_Shoot',
  heal: 'Spellcast_Raise',
  hit: 'Hit_A',
  death: 'Death_A',
  block: 'Block',
  cheer: 'Cheer',
  use: 'Use_Item',
  dodge: 'Dodge_Backward',
  awake: 'Skeletons_Awaken_Floor',
  sleep: 'Skeletons_Inactive_Floor_Pose',
};

interface Actor {
  key: string;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  cur: THREE.AnimationAction | null;
  oneShot: number;
  x: number;
  z: number;
  yaw: number;
  dead: boolean;
  sleeping: boolean;
  scale: number;
  flash: number;
}

const yawFor = (dir: number) => Math.atan2(DIRS[dir][0], DIRS[dir][1]);

export class CoopView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(46, 450 / 800, 0.5, 120);
  private actors = new Map<string, Actor>();
  private chests = new Map<number, THREE.Object3D>();
  private torches: THREE.Vector3[] = [];
  private torchLights: THREE.PointLight[] = [];
  private lantern = new THREE.PointLight(0xffc27a, 90, 30, 1.5);
  private camTarget = new THREE.Vector3();
  private dungeonSeed = -1;
  private world = new THREE.Group();
  private t = 0;
  me = '';
  /** free-walk override for the local hero (grid units, continuous) — exploration only */
  walk: { x: number; y: number; yaw: number } | null = null;

  constructor(readonly canvas: HTMLCanvasElement, private readonly a: DndAssets) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.75, devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.scene.background = new THREE.Color(0x07060a);
    this.scene.fog = new THREE.Fog(0x07060a, 30, 62);
    this.scene.add(new THREE.HemisphereLight(0x9aa8d0, 0x2a1f16, 1.1));
    const moon = new THREE.DirectionalLight(0xb8c4ff, 0.6);
    moon.position.set(-8, 20, 6);
    this.scene.add(moon, this.lantern, this.world);
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xff9a3c, 40, 16, 1.8);
      this.torchLights.push(l);
      this.scene.add(l);
    }
  }

  resize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- dungeon
  private instance(piece: PieceKey, mats: THREE.Matrix4[]): void {
    if (!mats.length) return;
    const src = this.a.pieces[piece];
    src.updateMatrixWorld(true);
    src.traverse((n) => {
      const m = n as THREE.Mesh;
      if (!m.isMesh) return;
      const im = new THREE.InstancedMesh(m.geometry, m.material, mats.length);
      mats.forEach((p, i) => im.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(p, m.matrixWorld)));
      im.instanceMatrix.needsUpdate = true;
      this.world.add(im);
    });
  }

  buildDungeon(d: Dungeon, seed: number): void {
    if (this.dungeonSeed === seed) return;
    this.dungeonSeed = seed;
    this.world.clear();
    this.torches = [];
    const floors: THREE.Matrix4[] = [];
    const walls: THREE.Matrix4[] = [];
    const torches: THREE.Matrix4[] = [];
    const banners: THREE.Matrix4[] = [];
    const props: Record<'barrel_small' | 'barrel_large' | 'crates_stacked' | 'column', THREE.Matrix4[]> = {
      barrel_small: [], barrel_large: [], crates_stacked: [], column: [],
    };
    let k = seed >>> 0;
    const rnd = () => ((k = (k * 1664525 + 1013904223) >>> 0) / 4294967296);
    const m4 = (x: number, y: number, z: number, ry: number, sy = 1) =>
      new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(1, sy, 1));
    let wallCount = 0;
    for (let y = 0; y < d.h; y++)
      for (let x = 0; x < d.w; x++) {
        if (isWall(d, x, y)) continue;
        const cx = x * CELL;
        const cz = y * CELL;
        floors.push(m4(cx, 0, cz, 0));
        DIRS.forEach(([dx, dy], dir) => {
          if (!isWall(d, x + dx, y + dy)) return;
          const ry = dir % 2 === 0 ? 0 : Math.PI / 2;
          walls.push(m4(cx + dx * CELL / 2, 0, cz + dy * CELL / 2, ry, WALL_SCALE_Y));
          wallCount++;
          const inward = yawFor((dir + 2) % 4);
          if (wallCount % 5 === 0) {
            const p = new THREE.Vector3(cx + dx * (CELL / 2 - 0.55), 1.55, cz + dy * (CELL / 2 - 0.55));
            torches.push(m4(p.x, p.y, p.z, inward));
            this.torches.push(p.clone().add(new THREE.Vector3(-dx * 0.4, 0.55, -dy * 0.4)));
          } else if (wallCount % 7 === 3) banners.push(m4(cx + dx * (CELL / 2 - 0.55), -0.9, cz + dy * (CELL / 2 - 0.55), inward));
        });
      }
    // room dressing: seeded props in room corners, columns at big rooms
    for (const r of d.rooms.slice(1)) {
      const corners: [number, number][] = [[r.x, r.y], [r.x + r.w - 1, r.y], [r.x, r.y + r.h - 1], [r.x + r.w - 1, r.y + r.h - 1]];
      for (const [x, y] of corners) {
        const v = rnd();
        const key = v < 0.3 ? 'barrel_small' : v < 0.5 ? 'barrel_large' : v < 0.65 ? 'crates_stacked' : null;
        if (key) props[key].push(m4(x * CELL + (x === r.x ? -1.2 : 1.2), 0, y * CELL + (y === r.y ? -1.2 : 1.2), rnd() * 6.28));
      }
      if (r.w >= 4 && r.h >= 4) for (const [x, y] of corners) props.column.push(m4(x * CELL + (x === r.x ? 1.9 : -1.9), 0, y * CELL + (y === r.y ? 1.9 : -1.9), 0));
    }
    this.instance('floor_tile_large', floors);
    this.instance('wall', walls);
    this.instance('torch_mounted', torches);
    this.instance(rnd() < 0.5 ? 'banner_patternA_red' : 'banner_patternB_blue', banners);
    for (const [key, mats] of Object.entries(props)) this.instance(key as PieceKey, mats);
  }

  // ---------------------------------------------------------------- actors
  private makeActor(key: string, char: CharKey, cls: string | undefined, scale: number, weapons: [string, 'r' | 'l'][]): Actor {
    const root = cloneCharacter(this.a, char, cls);
    for (const [w, hand] of weapons) attachWeapon(this.a, root, w as never, hand);
    root.scale.setScalar(scale);
    this.scene.add(root);
    const mixer = new THREE.AnimationMixer(root);
    const actor: Actor = { key, root, mixer, actions: new Map(), cur: null, oneShot: 0, x: 0, z: 0, yaw: 0, dead: false, sleeping: false, scale, flash: 0 };
    mixer.addEventListener('finished', () => (actor.oneShot = 0));
    this.actors.set(key, actor);
    return actor;
  }

  private action(a: Actor, name: string): THREE.AnimationAction | null {
    let act = a.actions.get(name);
    if (!act) {
      const clip = this.a.clips[name];
      if (!clip) return null;
      act = a.mixer.clipAction(clip);
      a.actions.set(name, act);
    }
    return act;
  }

  private fadeTo(a: Actor, name: string, once = false, dur = 0.18): void {
    const next = this.action(a, name);
    if (!next || next === a.cur) return;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.play();
    if (a.cur) a.cur.crossFadeTo(next, dur, false);
    a.cur = next;
    if (once) a.oneShot = next.getClip().duration;
  }

  /** a sim event → a one-shot animation */
  play(ref: Ref, anim: Anim, face?: { x: number; z: number }): void {
    const a = this.actors.get(`${ref.k}:${ref.id}`);
    if (!a) return;
    if (anim === 'death') a.dead = true;
    if (anim === 'awake') a.sleeping = false;
    if (anim === 'hit') a.flash = 0.25;
    if (face) a.yaw = Math.atan2(face.x - a.x, face.z - a.z);
    const name = anim === 'attack' && a.key.startsWith('h:') && a.root.userData.cls === 'rogue' ? CLIP.stab : CLIP[anim];
    this.fadeTo(a, name, true, 0.08);
  }

  private heroActor(h: HeroState): Actor {
    let a = this.actors.get(`h:${h.id}`);
    if (!a) {
      a = this.makeActor(`h:${h.id}`, h.cls as CharKey, h.cls, 1, []);
      a.root.userData.cls = h.cls;
      a.x = h.x * CELL;
      a.z = h.y * CELL;
      a.yaw = yawFor(h.dir);
      this.fadeTo(a, CLIP.idle);
    }
    return a;
  }

  private monActor(m: MonState): Actor {
    let a = this.actors.get(`m:${m.id}`);
    if (!a) {
      const look: Record<string, [CharKey, number, [string, 'r' | 'l'][]]> = {
        minion: ['skel_minion', 0.9, [['skeleton_blade', 'r']]],
        soldier: ['skel_warrior', 1.0, [['skeleton_axe', 'r'], ['skeleton_shield_small_a', 'l']]],
        elite: ['skel_rogue', 1.2, [['skeleton_blade', 'r'], ['skeleton_blade', 'l']]],
        boss: [m.key === 'wight' ? 'skel_mage' : 'skel_warrior', 1.75, m.key === 'wight' ? [['skeleton_staff', 'r']] : [['skeleton_axe', 'r'], ['skeleton_shield_small_a', 'l']]],
      };
      const [char, scale, weapons] = look[m.tier];
      a = this.makeActor(`m:${m.id}`, char, undefined, scale, weapons);
      a.x = m.x * CELL;
      a.z = m.y * CELL;
      a.yaw = yawFor(m.dir);
      a.sleeping = m.asleep && !m.awake;
      this.fadeTo(a, a.sleeping ? CLIP.sleep : CLIP.idle);
    }
    return a;
  }

  /** follow the authoritative state: targets, facing, locomotion, chests */
  sync(st: CoopState, d: Dungeon, dt: number): void {
    this.buildDungeon(d, st.dungeonSeed);
    const seen = new Set<string>();
    const move = (a: Actor, gx: number, gy: number, dir: number, deadNow: boolean) => {
      seen.add(a.key);
      const tx = gx * CELL;
      const tz = gy * CELL;
      const dx = tx - a.x;
      const dz = tz - a.z;
      const dist = Math.hypot(dx, dz);
      const step = Math.min(dist, dt * 9);
      if (dist > 0.01) {
        a.x += (dx / dist) * step;
        a.z += (dz / dist) * step;
        a.yaw = Math.atan2(dx, dz);
      } else if (!a.oneShot) a.yaw += (((yawFor(dir) - a.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * Math.min(1, dt * 10);
      if (deadNow && !a.dead) this.play({ k: a.key[0] as 'h', id: a.key.slice(2) } as Ref, 'death');
      if (!a.dead && !a.oneShot && !a.sleeping) this.fadeTo(a, dist > 0.15 ? CLIP.walk : CLIP.idle);
      a.root.position.set(a.x, 0, a.z);
      a.root.rotation.y = a.yaw;
    };
    for (const h of st.heroes) {
      const a = this.heroActor(h);
      if (!h.down && !h.dead && a.dead) ((a.dead = false), this.fadeTo(a, CLIP.idle));
      if (h.id === this.me && this.walk && !h.down && !h.dead) {
        // analog free walk: exact position, facing = the stick direction (shortest arc)
        seen.add(a.key);
        const tx = this.walk.x * CELL;
        const tz = this.walk.y * CELL;
        const speed = dt > 0 ? Math.hypot(tx - a.x, tz - a.z) / dt : 0;
        a.x = tx;
        a.z = tz;
        const d = ((this.walk.yaw - a.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        a.yaw += d * Math.min(1, dt * 18);
        if (!a.oneShot) {
          this.fadeTo(a, speed > 1.2 ? 'Running_A' : CLIP.idle, false, 0.15);
          if (a.cur && speed > 1.2) a.cur.timeScale = Math.max(0.8, Math.min(1.5, speed / 6.5));
        }
        a.root.position.set(a.x, 0, a.z);
        a.root.rotation.y = a.yaw;
        continue;
      }
      move(a, h.x, h.y, h.dir, h.down || h.dead);
    }
    for (const m of st.monsters) move(this.monActor(m), m.x, m.y, m.dir, m.hp <= 0);
    for (const [k, a] of this.actors)
      if (!seen.has(k)) {
        this.scene.remove(a.root);
        this.actors.delete(k);
      }
    // chests
    for (const c of st.chests) {
      let o = this.chests.get(c.id);
      if (!o && !c.opened) {
        o = this.a.pieces[c.trapped ? 'chest' : 'chest_gold'].clone();
        o.position.set(c.x * CELL, 0, c.y * CELL);
        this.scene.add(o);
        this.chests.set(c.id, o);
      }
      if (o && c.opened) {
        o.scale.y = Math.max(0.01, o.scale.y - dt * 3);
        if (o.scale.y <= 0.02) (this.scene.remove(o), this.chests.delete(c.id));
      }
    }
    // camera follows the local hero (or the party's centre)
    const me = st.heroes.find((h) => h.id === this.me) ?? st.heroes[0];
    const ma = me && this.actors.get(`h:${me.id}`);
    if (ma) this.camTarget.lerp(new THREE.Vector3(ma.x, 0, ma.z), Math.min(1, dt * 5));
  }

  render(dt: number, shakeX = 0, shakeY = 0): void {
    this.t += dt;
    for (const a of this.actors.values()) {
      a.mixer.update(dt);
      if (a.oneShot > 0) {
        a.oneShot -= dt;
        if (a.oneShot <= 0 && !a.dead) ((a.oneShot = 0), this.fadeTo(a, CLIP.idle, false, 0.2));
      }
      if (a.dead) a.root.position.y = Math.max(-0.6, a.root.position.y - dt * 0.05);
    }
    const c = this.camTarget;
    // diorama camera: far enough to read the room and the party around you
    this.camera.position.set(c.x + shakeX * 0.04, 27, c.z + 17 + shakeY * 0.04);
    this.camera.lookAt(c.x, 0.5, c.z + 1.5);
    // lights: lantern on the local hero, 3 nearest torches flicker
    this.lantern.position.set(c.x, 3.2, c.z);
    const nearest = this.torches.map((p) => ({ p, d: p.distanceToSquared(c) })).sort((p, q) => p.d - q.d).slice(0, 3);
    this.torchLights.forEach((l, i) => {
      const n = nearest[i];
      l.visible = !!n;
      if (!n) return;
      l.position.copy(n.p);
      l.intensity = 38 + 10 * Math.sin(this.t * 13 + i * 2.1) * Math.sin(this.t * 4.3 + i);
    });
    this.renderer.render(this.scene, this.camera);
  }

  /** world (grid) → logical 450×800 screen coordinates, for nameplates and floating text */
  project(gx: number, gy: number, height = 3.2, out = { x: 0, y: 0, visible: false }) {
    const a = this.findAt(gx, gy);
    const v = new THREE.Vector3(a ? a.x : gx * CELL, height * (a?.scale ?? 1), a ? a.z : gy * CELL).project(this.camera);
    out.x = (v.x * 0.5 + 0.5) * 450;
    out.y = (-v.y * 0.5 + 0.5) * 800;
    out.visible = v.z < 1;
    return out;
  }

  /** projected screen position of an actor (smoothed position, not the grid cell) */
  projectActor(ref: Ref, height = 3.0) {
    const a = this.actors.get(`${ref.k}:${ref.id}`);
    if (!a) return null;
    const v = new THREE.Vector3(a.x, height * a.scale, a.z).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * 450, y: (-v.y * 0.5 + 0.5) * 800, visible: v.z < 1 };
  }

  private findAt(gx: number, gy: number): Actor | undefined {
    for (const a of this.actors.values()) if (Math.abs(a.x - gx * CELL) < 0.5 && Math.abs(a.z - gy * CELL) < 0.5) return a;
    return undefined;
  }

  dispose(): void {
    for (const a of this.actors.values()) this.scene.remove(a.root);
    this.actors.clear();
    this.renderer.dispose();
  }
}

// ============================================================================
// World themes — every generated game gets a world that fits its topics.
// Nine worlds from ten CC0 KayKit packs (same studio and art style as the characters, so
// they stay coherent): the existing dungeon + city, space base, kitchen, graveyard,
// countryside, medieval village, cozy home and training ground.
//
//   themeFor(spec)  topics × genre × era → a theme id (deterministic per game)
//   loadTheme(id)   lazy: only the worlds that actually appear are downloaded (~180–480 KB each)
//
// Pieces are normalised by their bounding box at load time (each pack has its own scale),
// so a role ("wall", "decor", "pickup") always fills the same share of a cell.
// ============================================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { GameSpec } from '../z/schema';
import type { Look } from '../rt/core';

export type ThemeId = 'dungeon' | 'city' | 'space' | 'kitchen' | 'graveyard' | 'countryside' | 'village' | 'home' | 'training';
export const THEME_IDS: ThemeId[] = ['dungeon', 'city', 'space', 'kitchen', 'graveyard', 'countryside', 'village', 'home', 'training'];

export interface ThemeDef {
  id: ThemeId;
  label: string;
  /** ground: a tiled floor piece, or two checker colours */
  floor?: string;
  ground: [number, number];
  sky: number;
  fog: [number, number];
  hemi: [number, number, number];
  sun: [number, number];
  /** solid cells (map walls / obstacles) */
  walls: string[];
  /** dressing around the arena (never on walkable cells) */
  decor: string[];
  /** entity looks → theme models (pickups, hazards, structures, goals…) */
  looks: Partial<Record<Look, string[]>>;
  /** colour multiplied into hostile characters (zombie green, robot steel…) */
  foeTint?: number;
  /** relative heights of walls (buildings are taller than fences) */
  wallHeight?: number;
}

export const THEMES: Record<ThemeId, ThemeDef> = {
  dungeon: { id: 'dungeon', label: 'Dungeon', ground: [0x2a241d, 0x2f2820], sky: 0x07060a, fog: [22, 48], hemi: [0xbfd8ff, 0x3a2f25, 0.9], sun: [0xfff1dc, 0.5], walls: [], decor: [], looks: {} },
  city: {
    id: 'city', label: 'City', ground: [0x5b6068, 0x60656d], sky: 0x9fc7e8, fog: [40, 110], hemi: [0xdbe9ff, 0x4a4a52, 1.35], sun: [0xfff4e0, 1.9],
    walls: ['building_A', 'building_B', 'building_C', 'building_D', 'building_E', 'building_F', 'building_G', 'building_H'],
    decor: ['streetlight', 'bench', 'trash_A', 'firehydrant', 'dumpster', 'bush', 'trafficlight_A', 'car_sedan', 'car_police'],
    looks: { crate: ['box_A'], chest: ['box_B'], barrel: ['car_taxi'], potion: ['firehydrant'], building: ['building_C'], column: ['watertower'], block: ['box_B'] },
    foeTint: 0xc8a8ff, wallHeight: 1.6,
  },
  space: {
    id: 'space', label: 'Space base', ground: [0xb5694a, 0xbd7151], sky: 0x1b1033, fog: [35, 100], hemi: [0xffd2b8, 0x40203a, 1.15], sun: [0xffe2c4, 1.7],
    walls: ['basemodule_A', 'basemodule_B', 'basemodule_D', 'containers_A', 'containers_B', 'structure_tall', 'cargodepot_A'],
    decor: ['rock_A', 'rock_B', 'rocks_A', 'solarpanel', 'windturbine_low', 'lander_A', 'lights', 'drill_structure'],
    looks: { crate: ['cargo_A'], chest: ['cargo_B'], barrel: ['spacetruck'], potion: ['lights'], building: ['basemodule_C'], column: ['landingpad_small'], block: ['cargo_B'] },
    foeTint: 0x9fd8ff, wallHeight: 1.3,
  },
  kitchen: {
    id: 'kitchen', label: 'Kitchen', floor: 'floor_kitchen', ground: [0xe9e2d0, 0xded6c2], sky: 0xf3e9d8, fog: [40, 100], hemi: [0xfff6e8, 0x8a7356, 1.4], sun: [0xfff1dc, 1.4],
    walls: ['kitchencounter_straight_A_decorated', 'kitchencounter_sink', 'fridge_A', 'stove_multi_decorated', 'kitchencabinet', 'shelf_papertowel_decorated'],
    decor: ['table_round_A_decorated', 'chair_A', 'crate_tomatoes', 'crate_carrots', 'crate_cheese', 'pot_A_stew'],
    looks: { crate: ['crate'], chest: ['food_dinner'], potion: ['food_burger'], gem: ['food_ingredient_cheese'], barrel: ['pan_A'], building: ['oven'], column: ['kitchentable_A'], block: ['crate'] },
    foeTint: 0xffc2a0,
  },
  graveyard: {
    id: 'graveyard', label: 'Graveyard', floor: 'floor_dirt', ground: [0x3b3a2c, 0x403f30], sky: 0x241b3a, fog: [18, 52], hemi: [0x9a8cff, 0x2a2218, 0.95], sun: [0xc9b8ff, 0.9],
    walls: ['fence', 'gravestone', 'grave_A', 'crypt', 'tree_dead_large', 'fence_pillar'],
    decor: ['pumpkin_orange_jackolantern', 'candle_triple', 'lantern_standing', 'tree_pine_orange_medium', 'tree_dead_medium', 'skull', 'bone_A'],
    looks: { crate: ['coffin'], chest: ['coffin'], potion: ['pumpkin_yellow_small'], gem: ['skull_candle'], barrel: ['skull_candle'], building: ['shrine_candles'], column: ['arch'], block: ['gravestone'] },
    foeTint: 0x9fe08a,
  },
  countryside: {
    id: 'countryside', label: 'Countryside', ground: [0x6cab4c, 0x72b252], sky: 0x8fd3ff, fog: [45, 120], hemi: [0xe2f3ff, 0x4a6a2a, 1.4], sun: [0xfff1d6, 2.0],
    walls: ['trees_A_large', 'trees_B_large', 'trees_A_medium', 'tree_single_A', 'tree_single_B', 'rock_single_A', 'hill_single_A'],
    decor: ['mountain_A_grass_trees', 'trees_A_small', 'trees_B_small', 'rock_single_C', 'tent', 'building_windmill_yellow', 'building_grain', 'cloud_big'],
    looks: { crate: ['crate_A_small'], chest: ['resource_lumber'], potion: ['resource_stone'], barrel: ['barrel'], building: ['building_grain'], column: ['building_well_blue'], block: ['resource_lumber'] },
    wallHeight: 1.2,
  },
  village: {
    id: 'village', label: 'Medieval village', ground: [0x8a9a5a, 0x909f60], sky: 0xa9d6f5, fog: [40, 110], hemi: [0xf0f6ff, 0x5a5030, 1.35], sun: [0xffe9c8, 1.9],
    walls: ['building_home_A_red', 'building_home_B_blue', 'building_home_A_yellow', 'building_tavern_green', 'building_tower_A_red', 'building_market_blue', 'fence_wood_straight', 'fence_stone_straight'],
    decor: ['barrel', 'flag_red', 'flag_blue', 'bucket_arrows', 'crate_long_A', 'trees_A_small'],
    looks: { crate: ['crate_A_small'], chest: ['resource_lumber'], barrel: ['barrel'], building: ['building_barracks_blue'], column: ['building_well_red'], block: ['crate_long_A'] },
    wallHeight: 1.4,
  },
  home: {
    id: 'home', label: 'Cozy home', ground: [0xc79a6b, 0xbf9263], sky: 0xf6e6d2, fog: [40, 100], hemi: [0xfff4e6, 0x7a5a3a, 1.4], sun: [0xffe9cc, 1.5],
    walls: ['shelf_B_large_decorated', 'couch_pillows', 'cabinet_medium_decorated', 'bed_single_A', 'armchair_pillows', 'shelf_A_big'],
    decor: ['lamp_standing', 'cactus_medium_A', 'table_low', 'rug_oval_A', 'rug_rectangle_stripes_A', 'pictureframe_standing_A'],
    looks: { crate: ['book_set'], chest: ['book_single'], potion: ['pillow_A'], barrel: ['chair_stool'], building: ['cabinet_small'], column: ['table_medium'], block: ['book_set'] },
    foeTint: 0xffd6e6,
  },
  training: {
    id: 'training', label: 'Training ground', floor: 'Floor_Prototype', ground: [0x6d7380, 0x737985], sky: 0xbfd6ea, fog: [45, 120], hemi: [0xeaf2ff, 0x4a505a, 1.35], sun: [0xffffff, 1.8],
    walls: ['Primitive_Wall', 'Cube_Prototype_Large_A', 'Cube_Prototype_Large_B', 'Wall_Target', 'Primitive_Pillar'],
    decor: ['target_stand_A', 'Barrel_A', 'Pallet_Small_Decorated_A', 'Box_A', 'Dummy_Base'],
    looks: { crate: ['Box_B'], chest: ['Box_A'], gem: ['Coin_A'], potion: ['Coin_A'], barrel: ['Barrel_B'], building: ['Pillar_A'], column: ['target_wall_large_A'], block: ['Cube_Prototype_Large_B'] },
    foeTint: 0xb8c4d6,
  },
};

// ---------------------------------------------------------------- choosing a world
/** topic → worlds it suggests (weights) */
const TOPIC_WORLDS: Record<string, Partial<Record<ThemeId, number>>> = {
  dog: { home: 3, countryside: 2 }, car: { city: 4 }, bank_heist: { city: 4, home: 1 }, airplane: { countryside: 2, city: 2 },
  space: { space: 5 }, pirates: { village: 3, countryside: 1 }, zombies: { graveyard: 5, city: 1 }, cooking: { kitchen: 5 },
  dinosaurs: { countryside: 4 }, ninja: { village: 2, dungeon: 2 }, robots: { space: 3, training: 2 }, farm: { countryside: 4, village: 1 },
  wizard: { dungeon: 3, village: 2 }, ocean: { countryside: 3 }, medieval: { village: 3, dungeon: 2 }, soccer: { training: 4 },
  cyberpunk: { city: 3, space: 2 },
};
const GENRE_WORLDS: Partial<Record<string, Partial<Record<ThemeId, number>>>> = {
  dnd: { dungeon: 6 }, rpg: { dungeon: 2 }, arpg: { dungeon: 2 }, fps: { training: 1.5 }, tps: { training: 1, city: 1 },
  rts: { village: 1.5 }, tycoon: { city: 1, kitchen: 1 }, simulation: { countryside: 1 }, sport: { training: 3 },
};

export function themeFor(spec: Pick<GameSpec, 'topics' | 'genre' | 'era' | 'seed'>): ThemeId {
  const w: Partial<Record<ThemeId, number>> = {};
  const add = (m?: Partial<Record<ThemeId, number>>, k = 1) => m && Object.entries(m).forEach(([t, v]) => (w[t as ThemeId] = (w[t as ThemeId] ?? 0) + (v as number) * k));
  add(TOPIC_WORLDS[spec.topics[0]], 1.2); // the hero topic leads
  add(TOPIC_WORLDS[spec.topics[1]]);
  add(GENRE_WORLDS[spec.genre]);
  if (spec.era === 'future') add({ space: 1.5, city: 0.5 });
  if (spec.era === 'past') add({ village: 1, dungeon: 0.5 });
  // sharpen: the world that fits the topics should win most of the time (squared weights),
  // the others still appear now and then for variety
  for (const t of Object.keys(w) as ThemeId[]) w[t] = w[t]! * w[t]!;
  const ids = THEME_IDS.filter((t) => (w[t] ?? 0) > 0);
  if (!ids.length) return 'training';
  // deterministic weighted pick per game (same world for every player of this game)
  let x = (((spec.seed >>> 0) * 2654435761) >>> 0) / 4294967296 * ids.reduce((a, t) => a + w[t]!, 0);
  for (const t of ids) if ((x -= w[t]!) <= 0) return t;
  return ids[ids.length - 1];
}

// ---------------------------------------------------------------- loading
export interface LoadedTheme {
  def: ThemeDef;
  /** normalised pieces: centred, base at y = 0, largest horizontal extent = 1 */
  pieces: Map<string, THREE.Object3D>;
  /** height / width of each piece after normalisation */
  aspect: Map<string, number>;
}

const cache = new Map<ThemeId, Promise<LoadedTheme>>();
const BASE = (typeof import.meta !== 'undefined' && (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL) || '/';

/** wrap a loaded scene so it is centred, stands on y = 0 and has a horizontal footprint of 1 */
function normalise(scene: THREE.Object3D): { holder: THREE.Object3D; aspect: number } {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.z) || 1;
  scene.position.x -= c.x;
  scene.position.y -= box.min.y;
  scene.position.z -= c.z;
  const holder = new THREE.Group();
  holder.add(scene);
  holder.scale.setScalar(1 / span);
  return { holder, aspect: size.y / span || 1 };
}

export function loadTheme(id: ThemeId): Promise<LoadedTheme> {
  const hit = cache.get(id);
  if (hit) return hit;
  const def = THEMES[id];
  const names = [...new Set([...(def.floor ? [def.floor] : []), ...def.walls, ...def.decor, ...Object.values(def.looks).flat()])] as string[];
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const p = Promise.all(
    names.map((n) =>
      loader
        .loadAsync(`${BASE}assets/themes/${id}/${n}.glb`)
        .then((g) => [n, g.scene] as const)
        .catch(() => [n, null] as const), // one missing piece never blocks a world
    ),
  ).then((rows) => {
    const pieces = new Map<string, THREE.Object3D>();
    const aspect = new Map<string, number>();
    for (const [n, scene] of rows) {
      if (!scene) continue;
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.castShadow = m.receiveShadow = false;
      });
      const { holder, aspect: a } = normalise(scene);
      pieces.set(n, holder);
      aspect.set(n, a);
    }
    return { def, pieces, aspect };
  });
  cache.set(id, p);
  return p;
}

/** a placed copy of a piece: footprint `size` metres, rotated `rotY`, standing on y = 0 */
export function placePiece(t: LoadedTheme, name: string, size: number, rotY = 0, maxHeight = Infinity): THREE.Object3D | null {
  const src = t.pieces.get(name);
  if (!src) return null;
  // the holder carries the 1/span normalisation — scale on a parent so it is kept
  const o = new THREE.Group();
  o.add(src.clone(true));
  const h = (t.aspect.get(name) ?? 1) * size;
  const k = h > maxHeight ? maxHeight / h : 1;
  o.scale.setScalar(size * k);
  o.rotation.y = rotY;
  return o;
}

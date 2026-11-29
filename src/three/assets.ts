// ============================================================================
// 3D asset library for the D&D co-op dungeon (KayKit, CC0 — Kay Lousberg).
// threejs-gltf-loading skill: one shared GLTFLoader with the Meshopt decoder, skinned
// characters cloned with SkeletonUtils (each clone gets its own skeleton + mixer), and the
// animation clips stored once (anims.glb) — every KayKit rig shares the same 41 bone names.
// ============================================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const BASE = '/assets/dnd/';
const CHARS = ['fighter', 'rogue', 'wizard', 'cleric', 'skel_minion', 'skel_warrior', 'skel_rogue', 'skel_mage'] as const;
const PIECES = [
  'floor_tile_large', 'wall', 'torch_mounted', 'column', 'barrel_small', 'barrel_large', 'banner_patternA_red',
  'banner_patternB_blue', 'crates_stacked', 'chest', 'chest_gold', 'candle_lit', 'table_medium',
] as const;
const WEAPONS = ['skeleton_blade', 'skeleton_axe', 'skeleton_staff', 'skeleton_shield_small_a'] as const;

export type CharKey = (typeof CHARS)[number];
export type PieceKey = (typeof PIECES)[number];
export type WeaponKey = (typeof WEAPONS)[number];

export interface DndAssets {
  chars: Record<CharKey, THREE.Object3D>;
  clips: Record<string, THREE.AnimationClip>;
  pieces: Record<PieceKey, THREE.Object3D>;
  weapons: Record<WeaponKey, THREE.Object3D>;
}

/** visible equipment per hero class (every KayKit character ships all its weapons) */
const LOADOUT: Record<string, string[]> = {
  fighter: ['1H_Sword', 'Badge_Shield'],
  rogue: ['Knife', 'Knife_Offhand'],
  wizard: ['2H_Staff'],
  cleric: ['1H_Axe', 'Barbarian_Round_Shield'],
};
const EQUIPMENT = /(Sword|Shield|Knife|Crossbow|Throwable|Spellbook|Wand|Staff|Axe|Mug)/;

let loading: Promise<DndAssets> | null = null;
let loaded = 0;
export const TOTAL_FILES = CHARS.length + PIECES.length + WEAPONS.length + 1;
export const progress = () => loaded / TOTAL_FILES;

export function loadDndAssets(): Promise<DndAssets> {
  if (loading) return loading;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const get = async (name: string) => {
    const g = await loader.loadAsync(`${BASE}${name}.glb`);
    loaded++;
    return g;
  };
  loading = (async () => {
    const [chars, anims, pieces, weapons] = await Promise.all([
      Promise.all(CHARS.map(get)),
      get('anims'),
      Promise.all(PIECES.map(get)),
      Promise.all(WEAPONS.map(get)),
    ]);
    const clips: Record<string, THREE.AnimationClip> = {};
    for (const c of anims.animations) clips[c.name] = c;
    const prep = (o: THREE.Object3D) => {
      o.traverse((n) => {
        const m = n as THREE.Mesh;
        if (m.isMesh) m.frustumCulled = !(m as unknown as THREE.SkinnedMesh).isSkinnedMesh; // skinned bounds are unreliable
      });
      return o;
    };
    return {
      chars: Object.fromEntries(CHARS.map((k, i) => [k, prep(chars[i].scene)])) as DndAssets['chars'],
      clips,
      pieces: Object.fromEntries(PIECES.map((k, i) => [k, prep(pieces[i].scene)])) as DndAssets['pieces'],
      weapons: Object.fromEntries(WEAPONS.map((k, i) => [k, prep(weapons[i].scene)])) as DndAssets['weapons'],
    };
  })();
  return loading;
}

/** A new, independently animatable character (own skeleton) with the class loadout applied. */
export function cloneCharacter(a: DndAssets, key: CharKey, cls?: string, loadout?: string[]): THREE.Object3D {
  const root = SkeletonUtils.clone(a.chars[key]);
  if (cls || loadout) {
    const keep = loadout ?? LOADOUT[cls!] ?? [];
    root.traverse((n) => {
      if ((n as THREE.Mesh).isMesh && EQUIPMENT.test(n.name)) n.visible = keep.includes(n.name);
    });
  }
  return root;
}

/** Attach a weapon model to a rig's hand slot bone ("handslot.r" / "handslot.l"). */
export function attachWeapon(a: DndAssets, root: THREE.Object3D, weapon: WeaponKey, hand: 'r' | 'l' = 'r'): void {
  const slot = root.getObjectByName(`handslot.${hand}`);
  if (slot) slot.add(a.weapons[weapon].clone());
}

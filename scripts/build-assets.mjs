// ============================================================================
// Asset pipeline (create-game-assets + threejs-gltf-loading skills):
// KayKit CC0 packs → phone-sized GLBs in public/assets/dnd/.
//   characters: keep only the clips the game plays, dedup, meshopt-compress,
//               hierarchy kept (skinned meshes need their bones)
//   dungeon:    the handful of modular pieces the level builder uses
// Source packs live outside the repo: ~/gamedev-assets-src (git clones, CC0, Kay Lousberg).
// ============================================================================
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, resample, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.ASSET_SRC ?? join(homedir(), 'gamedev-assets-src');
const OUT = join(root, 'public/assets/dnd');
mkdirSync(OUT, { recursive: true });

const ADV = join(SRC, 'KayKit-Character-Pack-Adventures-1.0/addons/kaykit_character_pack_adventures');
const SKL = join(SRC, 'KayKit-Character-Pack-Skeletons-1.0/addons/kaykit_character_pack_skeletons');
const DGN = join(SRC, 'KayKit-Dungeon-Remastered-1.0/addons/kaykit_dungeon_remastered/Assets/gltf');

/** the only clips the game plays (everything else is stripped) */
const CLIPS = [
  'Idle', 'Walking_A', 'Running_A', '1H_Melee_Attack_Chop', '1H_Melee_Attack_Stab', '2H_Melee_Attack_Chop',
  'Spellcast_Shoot', 'Spellcast_Raise', 'Block', 'Hit_A', 'Death_A', 'Death_A_Pose', 'Dodge_Backward', 'Cheer',
  'Use_Item', 'Interact', 'Skeletons_Awaken_Floor', 'Skeletons_Inactive_Floor_Pose', 'Taunt', 'Idle_Combat',
];

const CHARACTERS = [
  ['fighter', join(ADV, 'Characters/gltf/Knight.glb')],
  ['rogue', join(ADV, 'Characters/gltf/Rogue_Hooded.glb')],
  ['wizard', join(ADV, 'Characters/gltf/Mage.glb')],
  ['cleric', join(ADV, 'Characters/gltf/Barbarian.glb')],
  ['skel_minion', join(SKL, 'Characters/gltf/Skeleton_Minion.glb')],
  ['skel_warrior', join(SKL, 'Characters/gltf/Skeleton_Warrior.glb')],
  ['skel_rogue', join(SKL, 'Characters/gltf/Skeleton_Rogue.glb')],
  ['skel_mage', join(SKL, 'Characters/gltf/Skeleton_Mage.glb')],
];

const PIECES = [
  'floor_tile_large', 'wall', 'wall_corner', 'torch_mounted', 'column', 'barrel_small', 'barrel_large',
  'banner_patternA_red', 'banner_patternB_blue', 'crates_stacked', 'table_medium', 'candle_lit', 'chest', 'chest_gold',
];

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

const credits = [];
let total = 0;
async function build(name, src, keepClips) {
  if (!existsSync(src)) throw new Error(`missing source asset ${src} — clone the KayKit packs into ${SRC}`);
  const doc = await io.read(src);
  // disposing an Animation leaves its samplers (and their accessors) alive → dispose them all
  if (keepClips)
    for (const a of doc.getRoot().listAnimations())
      if (!keepClips.includes(a.getName())) {
        for (const c of a.listChannels()) c.dispose();
        for (const sm of a.listSamplers()) sm.dispose();
        a.dispose();
      }
  await doc.transform(
    resample(),
    dedup(),
    prune(),
    textureCompress({ targetFormat: 'webp', resize: [512, 512] }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const out = join(OUT, `${name}.glb`);
  await io.write(out, doc);
  const size = statSync(out).size;
  total += size;
  console.log(`  ${name.padEnd(22)} ${(statSync(src).size / 1e6).toFixed(2)} MB → ${(size / 1e3).toFixed(0)} KB`);
}

// All KayKit characters share one 41-joint rig with identical bone names, so the clips are
// stored ONCE (anims.glb) and bound at runtime to every character's skeleton by name.
console.log('[assets] characters (mesh + skin only)');
for (const [name, src] of CHARACTERS) await build(name, src, []);
console.log('[assets] shared animation library');
await build('anims', join(SKL, 'Characters/gltf/Skeleton_Minion.glb'), CLIPS);
console.log('[assets] skeleton weapons (attached to handslot bones at runtime)');
for (const w of ['Skeleton_Blade', 'Skeleton_Axe', 'Skeleton_Staff', 'Skeleton_Shield_Small_A'])
  await build(w.toLowerCase(), join(SKL, `Assets/gltf/${w}.gltf`), null);
console.log('[assets] dungeon pieces');
for (const p of PIECES) {
  const src = [join(DGN, `${p}.gltf.glb`), join(DGN, `${p}.glb`)].find(existsSync);
  if (!src) {
    console.warn(`  (skip) ${p} not in pack`);
    continue;
  }
  await build(p, src, null);
}
credits.push('KayKit Adventurers / Skeletons / Dungeon Remastered by Kay Lousberg (www.kaylousberg.com) — CC0 1.0');
writeFileSync(join(OUT, 'CREDITS.txt'), credits.join('\n') + '\n');
console.log(`[assets] total ${(total / 1e6).toFixed(2)} MB`);

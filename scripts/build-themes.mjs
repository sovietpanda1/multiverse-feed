// ============================================================================
// World themes (create-game-assets + threejs-gltf-loading skills): KayKit CC0 "Bits" packs →
// phone-sized GLBs in public/assets/themes/<theme>/<piece>.glb + a manifest the client reads.
// Every pack is the same studio and art style as the characters, so worlds stay coherent.
// Source packs live outside the repo: ~/gamedev-assets-src (git clones of KayKit-Game-Assets/*).
//   npm run build:themes
// ============================================================================
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.ASSET_SRC ?? join(homedir(), 'gamedev-assets-src');
const OUT = join(root, 'public/assets/themes');

const PACK = {
  city: 'KayKit-City-Builder-Bits-1.0',
  space: 'KayKit-Space-Base-Bits-1.0',
  restaurant: 'KayKit-Restaurant-Bits-1.0',
  halloween: 'KayKit-Halloween-Bits-1.0',
  furniture: 'KayKit-Furniture-Bits-1.0',
  prototype: 'KayKit-Prototype-Bits-1.0',
  medieval: 'KayKit-Medieval-Hexagon-Pack-1.0',
};

/** theme → [pack, pieces]. Names are the packs' own file names (verified against the clones). */
export const THEMES = {
  city: ['city', ['building_A', 'building_B', 'building_C', 'building_D', 'building_E', 'building_F', 'building_G', 'building_H',
    'streetlight', 'bench', 'trash_A', 'firehydrant', 'dumpster', 'bush', 'trafficlight_A', 'car_taxi', 'car_police', 'car_sedan', 'box_A', 'box_B', 'watertower']],
  space: ['space', ['basemodule_A', 'basemodule_B', 'basemodule_C', 'basemodule_D', 'containers_A', 'containers_B', 'structure_tall', 'cargodepot_A',
    'rock_A', 'rock_B', 'rocks_A', 'solarpanel', 'windturbine_low', 'lander_A', 'lights', 'cargo_A', 'cargo_B', 'spacetruck', 'landingpad_small', 'drill_structure']],
  kitchen: ['restaurant', ['floor_kitchen', 'kitchencounter_straight_A_decorated', 'kitchencounter_sink', 'fridge_A', 'stove_multi_decorated', 'kitchencabinet', 'shelf_papertowel_decorated',
    'table_round_A_decorated', 'chair_A', 'crate_tomatoes', 'crate_carrots', 'crate_cheese', 'pot_A_stew', 'food_burger', 'food_dinner', 'food_ingredient_cheese', 'pan_A', 'oven', 'kitchentable_A', 'crate']],
  graveyard: ['halloween', ['floor_dirt', 'fence', 'gravestone', 'grave_A', 'crypt', 'tree_dead_large', 'tree_dead_medium', 'fence_pillar',
    'pumpkin_orange_jackolantern', 'candle_triple', 'lantern_standing', 'tree_pine_orange_medium', 'skull', 'bone_A', 'coffin', 'pumpkin_yellow_small', 'skull_candle', 'shrine_candles', 'arch']],
  countryside: ['medieval', ['trees_A_large', 'trees_B_large', 'trees_A_medium', 'tree_single_A', 'tree_single_B', 'rock_single_A', 'rock_single_C', 'hill_single_A', 'mountain_A_grass_trees',
    'trees_A_small', 'trees_B_small', 'resource_lumber', 'resource_stone', 'tent', 'cloud_big', 'building_windmill_yellow', 'building_well_blue', 'crate_A_small', 'barrel', 'building_grain']],
  village: ['medieval', ['building_home_A_red', 'building_home_B_blue', 'building_home_A_yellow', 'building_tavern_green', 'building_tower_A_red', 'building_market_blue', 'fence_wood_straight', 'fence_stone_straight',
    'barrel', 'flag_red', 'flag_blue', 'bucket_arrows', 'crate_long_A', 'trees_A_small', 'crate_A_small', 'building_barracks_blue', 'building_well_red', 'building_castle_red', 'resource_lumber']],
  home: ['furniture', ['shelf_B_large_decorated', 'couch_pillows', 'cabinet_medium_decorated', 'bed_single_A', 'armchair_pillows', 'shelf_A_big',
    'lamp_standing', 'cactus_medium_A', 'table_low', 'rug_oval_A', 'rug_rectangle_stripes_A', 'pictureframe_standing_A', 'book_set', 'book_single', 'pillow_A', 'chair_stool', 'cabinet_small', 'table_medium']],
  training: ['prototype', ['Floor_Prototype', 'Primitive_Wall', 'Cube_Prototype_Large_A', 'Cube_Prototype_Large_B', 'Wall_Target', 'Primitive_Pillar',
    'target_stand_A', 'Barrel_A', 'Barrel_B', 'Pallet_Small_Decorated_A', 'Box_A', 'Box_B', 'Dummy_Base', 'Coin_A', 'Pillar_A', 'target_wall_large_A', 'target_small']],
};

/** the pack file for a piece name (first .glb / .gltf whose base name matches) */
function findPiece(packDir, name) {
  const stack = [packDir];
  while (stack.length) {
    const d = stack.pop();
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) {
        if (!/fbx|obj|textures?$/i.test(f.name)) stack.push(p);
      } else if (f.name === `${name}.gltf` || f.name === `${name}.glb` || f.name === `${name}.gltf.glb`) return p;
    }
  }
  return null;
}

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const manifest = {};
let total = 0;
for (const [theme, [pack, pieces]] of Object.entries(THEMES)) {
  const packDir = join(SRC, PACK[pack]);
  if (!existsSync(packDir)) throw new Error(`missing ${packDir} — git clone https://github.com/KayKit-Game-Assets/${PACK[pack]}`);
  mkdirSync(join(OUT, theme), { recursive: true });
  const ok = [];
  let bytes = 0;
  for (const name of pieces) {
    const src = findPiece(packDir, name);
    if (!src) {
      console.warn(`  (skip) ${theme}/${name} not found in ${PACK[pack]}`);
      continue;
    }
    const doc = await io.read(src);
    await doc.transform(weld(), dedup(), prune(), textureCompress({ targetFormat: 'webp', resize: [256, 256] }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    const out = join(OUT, theme, `${name}.glb`);
    await io.write(out, doc);
    bytes += statSync(out).size;
    ok.push(name);
  }
  total += bytes;
  manifest[theme] = { pack: PACK[pack], pieces: ok, bytes };
  console.log(`[themes] ${theme.padEnd(12)} ${ok.length} pieces · ${(bytes / 1024).toFixed(0)} KB  (${PACK[pack]})`);
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
writeFileSync(
  join(OUT, 'CREDITS.txt'),
  [...new Set(Object.values(PACK))].map((p) => `${p.replace(/-/g, ' ')} by Kay Lousberg (www.kaylousberg.com) — CC0 1.0 (https://github.com/KayKit-Game-Assets/${p})`).join('\n') + '\n',
);
console.log(`[themes] total ${(total / 1e6).toFixed(2)} MB`);

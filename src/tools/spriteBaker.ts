// ============================================================================
// Sprite baker (dev tool, not shipped): renders every themed 3D piece and every character
// into a transparent top-down sprite, so the 2D view (no-WebGL fallback) shows the same
// art as the 3D worlds. Driven by scripts/bake-sprites.mjs through a headless browser:
//   window.bake() → { [atlas]: { [name]: dataURL } }
// Derived from CC0 KayKit models → the sprites are CC0 too.
// ============================================================================
import * as THREE from 'three';
import { cloneCharacter, loadDndAssets, type CharKey } from '../three/assets';
import { loadTheme, placePiece, THEME_IDS, THEMES } from '../three/themes';

const PX = 96;
const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.setSize(PX, PX);
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(-3, 8, 4);
scene.add(sun);

/** steep 3/4 top-down view (reads like a top-down sprite, still shows sides), auto-fitted */
function shoot(obj: THREE.Object3D): string {
  const holder = new THREE.Group();
  holder.add(obj);
  scene.add(holder);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const c = box.getCenter(new THREE.Vector3());
  const r = box.getSize(new THREE.Vector3()).length() / 2 || 1;
  const cam = new THREE.OrthographicCamera(-r, r, r, -r, 0.01, r * 20);
  const dir = new THREE.Vector3(0, Math.sin(THREE.MathUtils.degToRad(62)), Math.cos(THREE.MathUtils.degToRad(62)));
  cam.position.copy(c).addScaledVector(dir, r * 6);
  cam.lookAt(c);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/png');
  scene.remove(holder);
  return url;
}

async function bake(): Promise<Record<string, Record<string, string>>> {
  const out: Record<string, Record<string, string>> = {};
  // characters in an idle pose (shared by every world)
  const a = await loadDndAssets();
  out.chars = {};
  for (const key of Object.keys(a.chars) as CharKey[]) {
    const body = cloneCharacter(a, key, key.startsWith('skel') ? undefined : key);
    const mixer = new THREE.AnimationMixer(body);
    const idle = a.clips.Idle;
    if (idle) {
      mixer.clipAction(idle).play();
      mixer.update(0.4);
    }
    out.chars[key] = shoot(body);
  }
  // the original dungeon pieces
  out.dungeon = {};
  for (const k of ['wall', 'column', 'crates_stacked', 'barrel_large', 'chest_gold', 'chest', 'barrel_small'] as const) out.dungeon[k] = shoot(a.pieces[k].clone(true));
  // every themed world
  for (const id of THEME_IDS) {
    if (id === 'dungeon') continue;
    const t = await loadTheme(id);
    out[id] = {};
    const names = new Set([...(THEMES[id].floor ? [THEMES[id].floor!] : []), ...THEMES[id].walls, ...THEMES[id].decor, ...Object.values(THEMES[id].looks).flat()]);
    for (const n of names) {
      const o = placePiece(t, n, 1);
      if (o) out[id][n] = shoot(o);
    }
  }
  return out;
}

(window as unknown as { bake: typeof bake }).bake = bake;
document.title = 'sprite-baker ready';

// ============================================================================
// Bake the 2D sprite atlases from the 3D packs (create-game-assets skill: one family, one
// camera, one light, fixed cell size, transparent background, contact sheet for review).
//   needs the dev server running (npm run dev / npm run mobile), then: npm run bake:sprites
//   → public/assets/sprites/<atlas>.png + <atlas>.json   (atlas = chars, dungeon, city, …)
// ============================================================================
import { firefox } from 'playwright-core';
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'public/assets/sprites');
const URL = process.env.BAKER_URL ?? 'https://localhost:5173/tools/sprite-baker.html';
const PX = 96;
const COLS = 8;
mkdirSync(OUT, { recursive: true });

const browser = await firefox.launch({ executablePath: process.env.FIREFOX_BIN });
const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
page.on('pageerror', (e) => console.error('[baker page]', e.message));
await page.goto(URL);
await page.waitForFunction(() => document.title === 'sprite-baker ready', null, { timeout: 60000 });
const atlases = await page.evaluate(() => window.bake());
await browser.close();

let total = 0;
for (const [atlas, sprites] of Object.entries(atlases)) {
  const names = Object.keys(sprites);
  const rows = Math.ceil(names.length / COLS);
  const frames = {};
  const tiles = await Promise.all(
    names.map(async (n, i) => {
      const buf = Buffer.from(sprites[n].split(',')[1], 'base64');
      frames[n] = [(i % COLS) * PX, Math.floor(i / COLS) * PX, PX, PX];
      return { input: buf, left: (i % COLS) * PX, top: Math.floor(i / COLS) * PX };
    }),
  );
  const file = join(OUT, `${atlas}.png`);
  await sharp({ create: { width: COLS * PX, height: rows * PX, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(tiles)
    .png({ compressionLevel: 9, palette: true, quality: 90 })
    .toFile(file);
  writeFileSync(join(OUT, `${atlas}.json`), JSON.stringify({ px: PX, frames }));
  const { size } = await import('node:fs').then((fs) => fs.statSync(file));
  total += size;
  console.log(`[sprites] ${atlas.padEnd(12)} ${names.length} sprites · ${(size / 1024).toFixed(0)} KB`);
}
writeFileSync(join(OUT, 'CREDITS.txt'), 'Rendered from KayKit packs by Kay Lousberg (www.kaylousberg.com) — CC0 1.0. See ../themes/CREDITS.txt and ../dnd/CREDITS.txt.\n');
console.log(`[sprites] total ${(total / 1024).toFixed(0)} KB`);

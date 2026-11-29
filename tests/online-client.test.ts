// The REAL client session code against a REAL game server (started here on a free port).
// Regression: the client never sent `genesis: true`, so online games silently ran the old
// hand-written sims (and D&D went to the turn-based room the 3D view cannot draw).
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachGenesis } from '../src/genesis/attach';
import { loadGenesis, type Genesis } from '../src/genesis/engine';
import { genesisSimFor } from '../src/genesis/sim';
import type { GenreId } from '../src/genres/params';
import { helloMessage, openLiveSession } from '../src/net/liveSession';
import { buildSpec } from '../src/z/generator';

const PORT = 18000 + Math.floor(Math.random() * 1000);
let server: ChildProcess;
let G: Genesis;

beforeAll(async () => {
  G = await loadGenesis();
  const { execFileSync } = await import('node:child_process');
  execFileSync('npx', ['esbuild', 'server/game-server.ts', '--bundle', '--platform=node', '--format=esm', '--target=node22', '--packages=external', '--outfile=dist-server/game-server.mjs', '--log-level=warning']);
  server = spawn('node', ['dist-server/game-server.mjs'], { env: { ...process.env, PORT: String(PORT), LEDGER_DIR: mkdtempSync(join(tmpdir(), 'mvrs-')) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((ok) => server.stdout!.on('data', (d) => String(d).includes('[game-server]') && ok()));
  (globalThis as unknown as { location: unknown }).location = { protocol: 'http:', host: `127.0.0.1:${PORT}` };
}, 60000);
afterAll(() => server?.kill());

const specOf = (genre: GenreId) => {
  const s = buildSpec({ seq: 4, playerSeed: 9, timeMs: Date.UTC(2026, 10, 30), player: { xHat: new Array(9).fill(2.3), recent: [] }, force: { genre, topics: ['dog', 'bank_heist'] } });
  attachGenesis(G, s);
  return s;
};

describe('online play with the real client code', () => {
  it('the hello asks for a Genesis room when the game is generated', () => {
    const s = specOf('fps');
    expect(helloMessage(genesisSimFor(s, G), s, { id: 'p-0000001', name: 'x', bot: false, p: {} })).toMatchObject({ genesis: true, genre: 'fps' });
  });

  it.each(['dnd', 'puzzle', 'sandbox', 'battlegrounds'] as GenreId[])('%s: joins a generated room and receives drawable state', async (genre) => {
    const s = specOf(genre);
    const sess = openLiveSession(genesisSimFor(s, G), s, { id: `online-test-${genre}-01`, name: 't', bot: false, p: {} }, 4000);
    const t0 = Date.now();
    while (sess.mode === 'connecting' && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    expect(sess.mode).toBe('online');
    expect(sess.spec?.genome, 'the room runs a generated game').toHaveLength(200);
    expect(sess.spec?.id, 'a new room runs the game this player was offered in their feed').toBe(s.id);
    // an RtState the 3D view can draw — not the turn-based D&D state
    expect(Array.isArray(sess.state?.ents)).toBe(true);
    expect(sess.state!.ents.some((e) => e.kind === 'avatar')).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect(sess.state?.result, 'nobody wins an untouched game in 1.5 s').toBeNull();
    sess.close();
  }, 20000);
});

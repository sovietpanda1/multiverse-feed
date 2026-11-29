// ============================================================================
// Multiverse game server — one process:
//   /api/ledger/...   Central Multiverse State Ledger (shared rules, hash chain)
//   /api/scores/...   async multiplayer: per-spec leaderboards for every genre
//   /ws               live multiplayer rooms for all 13 genres (server-authoritative)
//
// Authority: the server projects each player's local params from THEIR ledger stats with the
// Rust WASM kernel (clients can't claim their own stats). D&D: the turn-based co-op sim at 10 Hz,
// every intent validated (turn ownership, legality). The 12 live genres: the shared real-time
// sim at 20 Hz, analog input sanitized, snapshots ~10 Hz. Empty seats are bots; a leaving
// human's seat is taken over by a bot.
// Build/run: npm run server   (esbuild bundles this file → dist-server/game-server.mjs)
// ============================================================================
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { appendFile, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { applyEvent, initialState, replay, validateEvent, type LedgerEvent, type LedgerState } from '../shared/ledger-rules.mjs';
import { statsToArray, type StatVector } from '../src/core/stats';
import { buildSpec } from '../src/z/generator';
import { validateSpec, type GameSpec } from '../src/z/schema';
import { TOPIC_BY_ID } from '../src/z/topics';
import { makeProjector } from '../src/sim/project';
import { addHero, applyIntent, createCoop, removeHuman, snapshot, tick, type CoopState, type Intent } from '../src/sim/dndcoop';
import { RT_SIMS } from '../src/rt/registry';
import { GENOME_FLOATS, PREF_FLOATS, loadGenesis } from '../src/genesis/engine';
import { writeFile } from 'node:fs/promises';
import { attachGenesis } from '../src/genesis/attach';
import { genesisLeave, genesisSimFor } from '../src/genesis/sim';
import { checkOnlineClaim, decodeLog, genuineGenome, liveOutcome, skippedPerf, STEP, verifySession, type OnlineProof, type RoomResult, type SessionProof } from '../src/genesis/replay';
import { sessionReward } from '../src/genesis/prefs';

/** LEDGER_REQUIRE_PROOF=1 → generated-game sessions without a replay proof are rejected */
const REQUIRE_PROOF = process.env.LEDGER_REQUIRE_PROOF === '1';
import { GENRES } from '../src/genres/params';

// Genesis: the server generates the room's game itself (same Rust/WASM engine as the client)
const genesis = await loadGenesis();
import { applyInput, leaveHuman, snapshotRt, type RtSim, type RtState } from '../src/rt/core';
import type { GenreId } from '../src/genres/params';

const PORT = Number(process.env.PORT ?? 8787);
const DATA = process.env.LEDGER_DIR ?? join(process.cwd(), 'data');
await mkdir(DATA, { recursive: true });
const projector = await makeProjector();

// ---------------------------------------------------------------- ledger
const ledgers = new Map<string, { events: LedgerEvent[]; state: LedgerState }>();
const locks = new Map<string, Promise<unknown>>();
const ledgerFile = (p: string) => join(DATA, `ledger-${p}.jsonl`);
const validId = (p: string) => /^[a-zA-Z0-9-]{8,64}$/.test(p);

async function loadLedger(player: string) {
  const hit = ledgers.get(player);
  if (hit) return hit;
  let events: LedgerEvent[] = [];
  try {
    events = (await readFile(ledgerFile(player), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    /* new player */
  }
  const entry = { events, state: await replay(player, events) };
  ledgers.set(player, entry);
  return entry;
}

function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  locks.set(key, run.catch(() => undefined));
  return run;
}

function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json', 'cross-origin-resource-policy': 'same-origin' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// ---------------------------------------------------------------- global preference model
// What everyone keeps playing, learned with the same Rust NLMS update as each client (pref.rs).
// Clients blend it with their personal model; it is the cold start for new players.
const PREFS_FILE = join(DATA, 'prefs-global.json');
let globalPrefs: number[] = new Array(PREF_FLOATS).fill(0);
try {
  const p = JSON.parse(await readFile(PREFS_FILE, 'utf8'));
  if (Array.isArray(p) && p.length === PREF_FLOATS && p.every(Number.isFinite)) globalPrefs = p;
} catch {
  /* first run */
}
let prefsDirty = false;
setInterval(() => {
  if (!prefsDirty) return;
  prefsDirty = false;
  void writeFile(PREFS_FILE, JSON.stringify(globalPrefs));
}, 5000);

/** each player can move the global model at most this many times per day */
const DAILY_CAP = 300;
const contributions = new Map<string, { day: number; n: number }>();

/**
 * The global model learns ONLY from sessions this server verified itself: an offline session
 * replayed in the VM, an online room it ran, or a short skip whose genome it re-derived.
 */
function learnGlobal(playerId: string, genome: number[] | undefined, reward: number): void {
  if (!genome || genome.length !== GENOME_FLOATS || !Number.isFinite(reward)) return;
  const day = Math.floor(Date.now() / 86_400_000);
  const c = contributions.get(playerId);
  const n = c && c.day === day ? c.n : 0;
  if (n >= DAILY_CAP) return;
  contributions.set(playerId, { day, n: n + 1 });
  globalPrefs = genesis.learn(genome, Math.max(-1, Math.min(1, reward)), globalPrefs).prefs;
  prefsDirty = true;
}

// ---------------------------------------------------------------- online results (receipts)
/** what the server saw each player achieve in its genesis rooms, until the ledger claims it */
const onlineResults = new Map<string, RoomResult & { at: number }>();
const resultKey = (playerId: string, specId: string) => `${playerId}|${specId}`;
setInterval(() => {
  const old = Date.now() - 15 * 60_000;
  for (const [k, v] of onlineResults) if (v.at < old) onlineResults.delete(k);
}, 60_000);

function recordOnline(room: LiveRoom, c: Client, finished: boolean): void {
  if (!room.genesis || onlineResults.has(resultKey(c.playerId, room.spec.id))) return;
  const st = room.st;
  const o = finished ? liveOutcome(st, c.playerId) : { won: false, perf: skippedPerf(st) };
  const elapsed = Math.max(0, st.t - (c.joinedAt ?? 0));
  const r: RoomResult = { specId: room.spec.id, specXp: room.spec.rewards.xp, won: o.won, perf: o.perf, elapsed, finished, timeLimit: st.timeLimit, genome: room.spec.genome };
  onlineResults.set(resultKey(c.playerId, room.spec.id), { ...r, at: Date.now() });
  learnGlobal(c.playerId, room.spec.genome, sessionReward({ elapsed, timeLimit: st.timeLimit, finished, won: o.won, perf: o.perf }));
}

// ---------------------------------------------------------------- async leaderboards
interface Score {
  playerId: string;
  name: string;
  perf: number;
  won: boolean;
  seconds: number;
  at: number;
}
const boards = new Map<string, Score[]>();
const rank = (a: Score, b: Score) => Number(b.won) - Number(a.won) || b.perf - a.perf || a.seconds - b.seconds;

// ---------------------------------------------------------------- http
const http = createServer(async (req, res) => {
  try {
    const url = req.url ?? '';
    let m = url.match(/^\/api\/ledger\/([^/?]+)(\/append)?\/?$/);
    if (m && validId(m[1])) {
      const player = m[1];
      if (req.method === 'GET' && !m[2]) return send(res, 200, await loadLedger(player));
      if (req.method === 'POST' && m[2]) {
        const body = (await readBody(req, 512 * 1024)) as LedgerEvent & { proof?: SessionProof | OnlineProof; verified?: boolean };
        const { proof, ...e } = body;
        delete (e as { verified?: boolean }).verified; // only the server sets this
        return await serialized(player, async () => {
          const entry = await loadLedger(player);
          const err = await validateEvent(entry.state, e);
          if (err) return send(res, 409, { error: err, head: entry.state.head, seq: entry.state.seq });
          // verified session: re-derive the outcome with the same Rust VM (src/genesis/replay.ts)
          if (proof && proof.online === true) {
            // the server ran this room itself: the claim may not exceed what it saw
            let seen: RoomResult | undefined = onlineResults.get(resultKey(player, e.specId));
            if (!seen) {
              // still in the room (the swipe's leave message may arrive after this append)
              const room = [...liveRooms.values()].find((r) => r.genesis && r.spec.id === e.specId && [...r.clients].some((x) => x.playerId === player));
              const cl = room && [...room.clients].find((x) => x.playerId === player);
              if (room && cl) {
                recordOnline(room, cl, !!room.st.result);
                seen = onlineResults.get(resultKey(player, e.specId));
              }
            }
            const err2 = checkOnlineClaim(seen, e);
            if (err2) {
              console.warn(`[ledger] ${player} seq ${e.seq} online claim rejected: ${err2}`);
              return send(res, 409, { error: `unverified online session: ${err2}`, head: entry.state.head, seq: entry.state.seq });
            }
            onlineResults.delete(resultKey(player, e.specId));
            (e as LedgerEvent & { verified?: boolean }).verified = true;
          } else if (proof) {
            const xSeq = Number(proof.xSeq);
            if (!Number.isInteger(xSeq) || xSeq < 0 || xSeq > entry.state.seq) return send(res, 409, { error: 'proof: bad xSeq' });
            let s = initialState(player);
            for (const ev of entry.events.slice(0, xSeq)) s = applyEvent(s, ev);
            const t0 = performance.now();
            const v = verifySession(genesis, proof, e, statsToArray(s.stats as StatVector), (sp, raw) => projector.project(sp, raw), player);
            if (!v.ok) {
              console.warn(`[ledger] ${player} seq ${e.seq} rejected: ${v.error}`);
              return send(res, 409, { error: `unverified session: ${v.error}`, head: entry.state.head, seq: entry.state.seq });
            }
            (e as LedgerEvent & { verified?: boolean }).verified = true;
            const sp = proof.spec;
            learnGlobal(player, sp.genome, sessionReward({ elapsed: v.ticks * STEP, timeLimit: sp.objective.timeLimitSec, finished: proof.ended === 'finished', won: v.won, perf: v.perf }));
            console.log(`[ledger] ${player} seq ${e.seq} verified by replay (${v.ticks} ticks, ${(performance.now() - t0).toFixed(0)} ms)`);
          } else if (REQUIRE_PROOF && GENRES.includes(e.genre as GenreId)) {
            return send(res, 409, { error: 'proof required for generated games' });
          }
          await appendFile(ledgerFile(player), JSON.stringify(e) + '\n');
          entry.events.push(e);
          entry.state = applyEvent(entry.state, e);
          return send(res, 200, { state: entry.state, verified: !!(e as { verified?: boolean }).verified });
        });
      }
      if (req.method === 'DELETE' && !m[2])
        return await serialized(player, async () => {
          ledgers.delete(player);
          await rm(ledgerFile(player), { force: true });
          return send(res, 200, { ok: true });
        });
    }
    if ((url === '/api/prefs' || url === '/api/prefs/') && req.method === 'GET') return send(res, 200, { prefs: globalPrefs });
    if (url === '/api/prefs/skip' && req.method === 'POST') {
      // a game swiped away within 10 s never reaches the ledger — the most important negative signal.
      // Accepted only for a genuine Genesis genome; the reward comes from the log's length, not the client.
      const b = (await readBody(req, 128 * 1024)) as { playerId?: string; proof?: SessionProof };
      const id = String(b.playerId);
      if (!validId(id) || !b.proof?.spec) return send(res, 400, { error: 'bad skip report' });
      const fake = genuineGenome(genesis, b.proof.spec);
      if (fake) return send(res, 409, { error: fake });
      const ticks = decodeLog(Array.isArray(b.proof.log) ? b.proof.log : []).length;
      if (ticks > 10 / STEP + 30) return send(res, 400, { error: 'not a quick skip — commit it to the ledger' });
      const t = ticks * STEP;
      learnGlobal(id, b.proof.spec.genome, sessionReward({ elapsed: t, timeLimit: b.proof.spec.objective.timeLimitSec, finished: false, won: false, perf: 0 }));
      return send(res, 200, { learned: true, seconds: +t.toFixed(1) });
    }
    m = url.match(/^\/api\/scores\/([a-z0-9]{1,16})\/?$/);
    if (m) {
      const board = boards.get(m[1]) ?? [];
      if (req.method === 'GET') return send(res, 200, { top: board.slice(0, 10), count: board.length });
      if (req.method === 'POST') {
        const b = (await readBody(req)) as Partial<Score>;
        if (!validId(String(b.playerId)) || typeof b.perf !== 'number') return send(res, 400, { error: 'bad score' });
        const s: Score = {
          playerId: String(b.playerId), name: String(b.name ?? 'player').slice(0, 20), perf: Math.max(0, Math.min(1, b.perf)),
          won: !!b.won, seconds: Math.max(0, Number(b.seconds) || 0), at: Date.now(),
        };
        const others = board.filter((x) => x.playerId !== s.playerId);
        const mine = board.find((x) => x.playerId === s.playerId);
        const next = [...others, mine && rank(mine, s) <= 0 ? mine : s].sort(rank).slice(0, 200);
        boards.set(m[1], next);
        return send(res, 200, { rank: next.findIndex((x) => x.playerId === s.playerId) + 1, count: next.length, top: next.slice(0, 10) });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 400, { error: String((err as Error)?.message ?? err) });
  }
});

// ---------------------------------------------------------------- live rooms
interface Client {
  ws: WebSocket;
  playerId: string;
  name: string;
  /** room time when this client joined its live room */
  joinedAt?: number;
  room?: Room;
  live?: LiveRoom;
}
interface LiveRoom {
  id: string;
  genesis?: boolean;
  sim: RtSim;
  spec: GameSpec;
  st: RtState;
  clients: Set<Client>;
  events: unknown[];
  endedAt: number;
  /** a fresh generated game waits for its first player to read the how-to card (capped) */
  waitUntil?: number;
}
const liveRooms = new Map<string, LiveRoom>();
interface Room {
  id: string;
  spec: GameSpec;
  st: CoopState;
  clients: Set<Client>;
  lastSend: number;
  endedAt: number;
}
const rooms = new Map<string, Room>();
let roomSeq = 0;

function specFor(topics: [string, string] | undefined, seed: number, genre: GenreId = 'dnd'): GameSpec {
  const ok = topics && TOPIC_BY_ID[topics[0]] && TOPIC_BY_ID[topics[1]] && topics[0] !== topics[1];
  return buildSpec({
    seq: seed, playerSeed: 0x5eed, timeMs: Date.now(), player: { xHat: new Array(9).fill(0.7), recent: [] },
    force: { genre, topics: ok ? topics : ['wizard', 'medieval'] },
  });
}

// ---------------------------------------------------------------- live genre rooms
async function joinLive(c: Client, sim: RtSim, topics?: [string, string]): Promise<void> {
  const open = [...liveRooms.values()].find(
    (r) => r.sim === sim && !r.st.result && r.st.t < r.st.timeLimit * 0.5 && r.clients.size < sim.maxHumans,
  );
  let room = open;
  const init = async (spec: GameSpec) => {
    const { state } = await loadLedger(c.playerId);
    return { id: c.playerId, name: c.name, bot: false, p: projector.project(spec, statsToArray(state.stats as StatVector)) };
  };
  if (!room) {
    const seed = (Date.now() ^ (++roomSeq * 0x9e3779b9)) >>> 0;
    const spec = specFor(topics, seed, sim.genre);
    room = { id: `l${roomSeq}`, sim, spec, st: sim.create(spec, spec.seed, [await init(spec)]), clients: new Set(), events: [], endedAt: 0 };
    liveRooms.set(room.id, room);
  } else sim.join(room.st, await init(room.spec));
  room.clients.add(c);
  c.live = room;
  c.ws.send(JSON.stringify({ t: 'joined', room: room.id, playerId: c.playerId, spec: room.spec, state: snapshotRt(room.st) }));
}

/** a room running a Genesis-generated game: the server evolves the genome, then runs the VM */
async function joinGenesis(c: Client, genre: GenreId, topics?: [string, string], offered?: GameSpec): Promise<void> {
  const open = [...liveRooms.values()].find(
    (r) => r.genesis && r.spec.genre === genre && !r.st.result && r.st.t < r.st.timeLimit * 0.5 && r.clients.size < r.sim.maxHumans,
  );
  let room = open;
  const init = async (spec: GameSpec) => {
    const { state } = await loadLedger(c.playerId);
    return { id: c.playerId, name: c.name, bot: false, p: projector.project(spec, statsToArray(state.stats as StatVector)) };
  };
  if (!room) {
    const seed = (Date.now() ^ (++roomSeq * 0x9e3779b9)) >>> 0;
    // the first player's own feed game, if it is a genuine Genesis output for its spec —
    // so what they saw in the feed is what the room plays; otherwise the server generates one
    let spec: GameSpec;
    if (offered && offered.genre === genre && !validateSpec(offered).length && !genuineGenome(genesis, offered)) spec = structuredClone(offered);
    else {
      spec = specFor(topics, seed, genre);
      attachGenesis(genesis, spec);
    }
    const sim = genesisSimFor(spec, genesis);
    room = { id: `g${roomSeq}`, genesis: true, waitUntil: Date.now() + 6000, sim, spec, st: sim.create(spec, spec.seed, [await init(spec)]), clients: new Set(), events: [], endedAt: 0 };
    liveRooms.set(room.id, room);
  } else room.sim.join(room.st, await init(room.spec));
  room.clients.add(c);
  c.live = room;
  c.joinedAt = room.st.t;
  c.ws.send(JSON.stringify({ t: 'joined', room: room.id, playerId: c.playerId, spec: room.spec, state: snapshotRt(room.st) }));
}

function leaveLive(c: Client): void {
  const room = c.live;
  if (!room) return;
  if (room.genesis && !room.st.result) recordOnline(room, c, false); // swiped away mid-game
  room.clients.delete(c);
  if (room.genesis) genesisLeave(room.st, c.playerId);
  else leaveHuman(room.st, c.playerId);
  c.live = undefined;
  if (!room.clients.size) {
    liveRooms.delete(room.id);
    room.sim.dispose?.(room.st); // the room's VM game lives in WASM memory
  }
}

let liveTick = 0;
setInterval(() => {
  liveTick++;
  for (const room of liveRooms.values()) {
    if (room.waitUntil && Date.now() < room.waitUntil) continue; // reading the how-to card
    room.waitUntil = undefined;
    room.sim.tick(room.st, 0.05);
    room.events.push(...room.st.events.splice(0));
    if (room.genesis && room.st.result) for (const c of room.clients) recordOnline(room, c, true);
    if (liveTick % 2 === 0 || room.st.result) {
      const msg = JSON.stringify({ t: 'state', state: snapshotRt(room.st), events: room.events.splice(0), humans: [...room.clients].map((c) => c.name) });
      for (const c of room.clients) if (c.ws.readyState === c.ws.OPEN) c.ws.send(msg);
    }
    if (room.st.result && !room.endedAt) room.endedAt = Date.now();
    if (room.endedAt && Date.now() - room.endedAt > 15000) {
      for (const c of room.clients) c.live = undefined;
      liveRooms.delete(room.id);
    }
  }
}, 50);

async function heroInitFor(c: Client, spec: GameSpec) {
  const { state } = await loadLedger(c.playerId);
  const p = projector.project(spec, statsToArray(state.stats as StatVector));
  return {
    id: c.playerId, name: c.name, bot: false,
    sc: { str: p.str, dex: p.dex, con: p.con, int: p.int, wis: p.wis, cha: p.cha },
    level: p.level, potions: p.potions, insp: p.inspiration,
  };
}

async function joinRoom(c: Client, topics?: [string, string]): Promise<void> {
  // matchmaking: an open room (still exploring, early, a free human seat) — else a new one
  let room = [...rooms.values()].find(
    (r) => !r.st.result && r.st.mode === 'explore' && r.st.t < 120 && [...r.clients].length < 4,
  );
  if (!room) {
    const seed = (Date.now() ^ (++roomSeq * 0x9e3779b9)) >>> 0;
    const spec = specFor(topics, seed);
    const st = createCoop({
      seed, dungeonSeed: spec.tuning.dungeonSeed, rooms: spec.cast.rooms!, bossName: spec.cast.boss!.name,
      foeNames: [spec.cast.enemies![0].name, spec.cast.enemies![1].name, spec.cast.enemies![2].name],
      tuning: spec.tuning, timeLimit: spec.objective.timeLimitSec, heroes: [await heroInitFor(c, spec)],
    });
    room = { id: `r${roomSeq}`, spec, st, clients: new Set(), lastSend: 0, endedAt: 0 };
    rooms.set(room.id, room);
  } else addHero(room.st, await heroInitFor(c, room.spec));
  room.clients.add(c);
  c.room = room;
  c.ws.send(JSON.stringify({ t: 'joined', room: room.id, heroId: c.playerId, spec: room.spec, state: snapshot(room.st) }));
  broadcast(room, true);
}

function broadcast(room: Room, force = false): void {
  const events = room.st.events.splice(0);
  const now = Date.now();
  if (!force && !events.length && now - room.lastSend < 500) return;
  room.lastSend = now;
  const msg = JSON.stringify({ t: 'state', state: snapshot(room.st), events, humans: [...room.clients].map((c) => c.name) });
  for (const c of room.clients) if (c.ws.readyState === c.ws.OPEN) c.ws.send(msg);
}

function leave(c: Client): void {
  const room = c.room;
  if (!room) return;
  room.clients.delete(c);
  removeHuman(room.st, c.playerId);
  c.room = undefined;
  if (!room.clients.size) rooms.delete(room.id);
  else broadcast(room, true);
}

setInterval(() => {
  for (const room of rooms.values()) {
    tick(room.st, 0.1);
    broadcast(room);
    if (room.st.result && !room.endedAt) room.endedAt = Date.now();
    if (room.endedAt && Date.now() - room.endedAt > 15000) {
      for (const c of room.clients) c.room = undefined;
      rooms.delete(room.id);
    }
  }
}, 100);

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
http.on('upgrade', (req, socket, head) => {
  if (!req.url?.startsWith('/ws')) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
wss.on('connection', (ws) => {
  const c: Client = { ws, playerId: '', name: 'Adventurer' };
  let budget = 45; // messages per second (anti-spam; clients send input ≤ 20/s)
  const refill = setInterval(() => (budget = 45), 1000);
  ws.on('message', async (raw) => {
    if (--budget < 0) return;
    let msg: { t: string; playerId?: string; name?: string; genre?: string; topics?: [string, string]; genesis?: boolean; spec?: GameSpec; intent?: Intent; cmd?: unknown; arg?: unknown };
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.t === 'hello' && !c.playerId && validId(String(msg.playerId))) {
      c.playerId = String(msg.playerId);
      c.name = String(msg.name ?? 'Adventurer').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 16) || 'Adventurer';
      const sim = msg.genre && msg.genre !== 'dnd' ? RT_SIMS[msg.genre as GenreId] : undefined;
      if (msg.genesis === true && (GENRES as readonly string[]).includes(String(msg.genre))) await joinGenesis(c, msg.genre as GenreId, msg.topics, msg.spec);
      else if (sim) await joinLive(c, sim, msg.topics);
      else await joinRoom(c, msg.topics);
    } else if (msg.t === 'ready' && c.live) c.live.waitUntil = undefined; // the card was dismissed: start
    else if (msg.t === 'input' && c.live) applyInput(c.live.st, c.playerId, msg);
    else if (msg.t === 'cmd' && c.live && typeof msg.cmd === 'string') {
      const arg = typeof msg.arg === 'number' && Number.isFinite(msg.arg) ? msg.arg : undefined;
      c.live.sim.command?.(c.live.st, c.playerId, msg.cmd.slice(0, 16), arg);
    } else if (msg.t === 'intent' && c.room && msg.intent) {
      applyIntent(c.room.st, c.playerId, msg.intent); // the sim validates turn ownership + legality
      broadcast(c.room, true); // free walking needs the authoritative cell right away
    } else if (msg.t === 'leave') (leave(c), leaveLive(c));
  });
  ws.on('close', () => {
    clearInterval(refill);
    leave(c);
    leaveLive(c);
  });
});

http.listen(PORT, () => console.log(`[game-server] :${PORT} · ledger ${DATA} · kernel ${projector.kind} · ws /ws`));
void initialState;

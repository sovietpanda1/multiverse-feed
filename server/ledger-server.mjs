// ============================================================================
// Central Multiverse State Ledger — minimal authoritative server (no deps).
//   GET    /api/ledger/:player          → { events, state }
//   POST   /api/ledger/:player/append   → validates with shared rules, appends (JSONL)
//   DELETE /api/ledger/:player          → wipe (dev only)
// Every append is fully re-validated (seq, prevHash, xp formula, deltas, SHA-256).
// ============================================================================
import { createServer } from 'node:http';
import { mkdir, readFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { applyEvent, replay, validateEvent } from '../shared/ledger-rules.mjs';

const PORT = Number(process.env.PORT ?? 8787);
const DATA = process.env.LEDGER_DIR ?? join(process.cwd(), 'data');
await mkdir(DATA, { recursive: true });

/** in-memory cache: player → { events, state } ; per-player promise chain = serialized appends */
const cache = new Map();
const locks = new Map();

const file = (p) => join(DATA, `ledger-${p}.jsonl`);
const validId = (p) => /^[a-zA-Z0-9-]{8,64}$/.test(p);

async function load(player) {
  if (cache.has(player)) return cache.get(player);
  let events = [];
  try {
    events = (await readFile(file(player), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {}
  const entry = { events, state: await replay(player, events) };
  cache.set(player, entry);
  return entry;
}

function serialized(player, fn) {
  const prev = locks.get(player) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  locks.set(player, run.catch(() => {}));
  return run;
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cross-origin-resource-policy': 'same-origin' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new Error('body too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

createServer(async (req, res) => {
  try {
    const m = req.url?.match(/^\/api\/ledger\/([^/?]+)(\/append)?\/?$/);
    if (!m || !validId(m[1])) return send(res, 404, { error: 'not found' });
    const player = m[1];
    if (req.method === 'GET' && !m[2]) {
      const { events, state } = await load(player);
      return send(res, 200, { events, state });
    }
    if (req.method === 'POST' && m[2]) {
      const e = await body(req);
      return await serialized(player, async () => {
        const entry = await load(player);
        const err = await validateEvent(entry.state, e);
        if (err) return send(res, 409, { error: err, head: entry.state.head, seq: entry.state.seq });
        await appendFile(file(player), JSON.stringify(e) + '\n');
        entry.events.push(e);
        entry.state = applyEvent(entry.state, e);
        return send(res, 200, { state: entry.state });
      });
    }
    if (req.method === 'DELETE' && !m[2]) {
      return await serialized(player, async () => {
        cache.delete(player);
        await rm(file(player), { force: true });
        return send(res, 200, { ok: true });
      });
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (err) {
    send(res, 400, { error: String(err?.message ?? err) });
  }
}).listen(PORT, () => console.log(`[ledger] listening on :${PORT}, data in ${DATA}`));

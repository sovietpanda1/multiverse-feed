// ============================================================================
// Multiverse State Ledger — rules shared verbatim by client and server.
// Append-only, hash-chained event log. State = fold(events).
// Plain JS (with .d.mts types) so the Node server can import it untranspiled.
// ============================================================================

export const STAT_KEYS = ['hp', 'damage', 'armor', 'stamina', 'speed', 'agility', 'luck', 'crafting', 'gathering'];
export const BASE_STAT = 10;

export const RULES = Object.freeze({
  /** hard cap on any single stat delta per session (anti-exploit) */
  MAX_DELTA_PER_STAT: 6,
  /** max XP a single session can award */
  MAX_XP: 400,
  /** XP → stat points conversion */
  XP_TO_STAT: 0.08,
  /** diminishing returns: Δ ∝ 1 / (1 + s / DIMINISH_REF) */
  DIMINISH_REF: 150,
});

export const GENESIS_HASH = '0'.repeat(64);

export function initialState(playerId) {
  return {
    playerId,
    seq: 0,
    head: GENESIS_HASH,
    xp: 0,
    games: 0,
    stats: Object.fromEntries(STAT_KEYS.map((k) => [k, BASE_STAT])),
    recent: [],
  };
}

const round2 = (v) => Math.round(v * 100) / 100;

/** XP earned by a session. perf ∈ [0,1]; abandoned sessions pass their partial perf. */
export function sessionXp(specXp, perf, won) {
  const p = Math.max(0, Math.min(1, perf));
  return Math.min(RULES.MAX_XP, Math.round(specXp * (0.25 + 0.75 * p) * (won ? 1.4 : 1)));
}

/**
 * Normalized write-back: the genre's training vector splits the XP budget
 * across stats, each damped by its current magnitude (log-like growth).
 */
export function computeDeltas(stats, xp, trains) {
  const budget = xp * RULES.XP_TO_STAT;
  const total = STAT_KEYS.reduce((a, k) => a + Math.max(0, trains[k] ?? 0), 0) || 1;
  const out = {};
  for (const k of STAT_KEYS) {
    const t = Math.max(0, trains[k] ?? 0) / total;
    if (t <= 0) continue;
    const d = (budget * t) / (1 + (stats[k] ?? BASE_STAT) / RULES.DIMINISH_REF);
    out[k] = round2(Math.min(RULES.MAX_DELTA_PER_STAT, d));
  }
  return out;
}

/** Canonical byte string of an event (fixed key order, hash excluded). */
export function canonical(e) {
  return JSON.stringify([
    e.playerId, e.seq, e.ts, e.prevHash, e.specId, e.genre, e.topics,
    e.won, e.perf, e.durationSec, e.specXp, e.xp,
    STAT_KEYS.map((k) => e.trains[k] ?? 0),
    STAT_KEYS.map((k) => e.deltas[k] ?? 0),
  ]);
}

export async function hashEvent(e) {
  const bytes = new TextEncoder().encode(canonical(e));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Build the next event for a finished session (client side). */
export async function makeEvent(state, s) {
  // XP from the perf exactly as it is stored (rounded) — validateEvent recomputes it from e.perf,
  // so computing it from the unrounded value made some honest sessions fail with "xp mismatch"
  const perf = round2(Math.max(0, Math.min(1, s.perf)));
  const xp = sessionXp(s.specXp, perf, s.won);
  const e = {
    playerId: state.playerId,
    seq: state.seq + 1,
    ts: s.ts ?? Date.now(),
    prevHash: state.head,
    specId: s.specId,
    genre: s.genre,
    topics: s.topics,
    won: !!s.won,
    perf,
    durationSec: round2(s.durationSec),
    specXp: s.specXp,
    xp,
    trains: s.trains,
    deltas: computeDeltas(state.stats, xp, s.trains),
  };
  e.hash = await hashEvent(e);
  return e;
}

/** Full validation — the server runs exactly this before accepting an append. */
export async function validateEvent(state, e) {
  if (e.playerId !== state.playerId) return 'playerId mismatch';
  if (e.seq !== state.seq + 1) return `seq ${e.seq} != ${state.seq + 1}`;
  if (e.prevHash !== state.head) return 'prevHash does not match head';
  if (!(e.perf >= 0 && e.perf <= 1)) return 'perf out of range';
  if (!(e.specXp > 0 && e.specXp <= RULES.MAX_XP)) return 'specXp out of range';
  if (e.xp !== sessionXp(e.specXp, e.perf, e.won)) return 'xp mismatch';
  const expected = computeDeltas(state.stats, e.xp, e.trains);
  for (const k of STAT_KEYS) if ((expected[k] ?? 0) !== (e.deltas[k] ?? 0)) return `delta mismatch on ${k}`;
  if ((await hashEvent(e)) !== e.hash) return 'hash mismatch';
  return null;
}

export function applyEvent(state, e) {
  const stats = { ...state.stats };
  for (const k of STAT_KEYS) stats[k] = round2(stats[k] + (e.deltas[k] ?? 0));
  return {
    ...state,
    seq: e.seq,
    head: e.hash,
    xp: state.xp + e.xp,
    games: state.games + 1,
    stats,
    recent: [{ genre: e.genre, topics: e.topics }, ...state.recent].slice(0, 8),
  };
}

export async function replay(playerId, events) {
  let s = initialState(playerId);
  for (const e of events) {
    const err = await validateEvent(s, e);
    if (err) throw new Error(`ledger replay failed at seq ${e.seq}: ${err}`);
    s = applyEvent(s, e);
  }
  return s;
}

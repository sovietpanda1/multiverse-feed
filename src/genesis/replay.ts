// ============================================================================
// Verified sessions — the ledger no longer has to trust the client's `perf`.
//
// The Genesis VM is deterministic (same WASM bytes, fixed step, PRNG in the state), so a
// session is fully described by: the spec (genome inside) + the player's quantized input per
// tick + which ledger state their stats came from. The server re-checks all three:
//   1. the game is genuine   — it regenerates the genome (genre, seed, difficulty, taste model)
//   2. the stats are genuine — it projects X → Y from ITS ledger at `xSeq` (Rust kernel)
//   3. the result is genuine — it replays the input log in the VM and recomputes won / perf
// Clients send the proof with the ledger append; it is not part of the event hash.
// ============================================================================
import { paramsFor } from '../genres/params';
import type { RtState } from '../rt/core';
import type { GameSpec } from '../z/schema';
import { attachGenesis } from './attach';
import { DEFAULT_BUDGET, budgetOk, type Genesis } from './engine';
import { genesisSimFor } from './sim';

/** the fixed simulation step of every offline session (net/liveSession.ts) */
export const STEP = 1 / 30;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- input quantization
/** one tick of input as integers: mx, my ∈ [−100, 100], flags (a1 | a2<<1 | aim<<2), aim ∈ [0, 65535] */
export type QInput = [number, number, number, number];

export interface RawInput {
  mx: number;
  my: number;
  a1: boolean;
  a2: boolean;
  aim?: number;
}

export function quantize(i: RawInput): QInput {
  const q = (v: number) => Math.max(-100, Math.min(100, Math.round((Number.isFinite(v) ? v : 0) * 100)));
  const hasAim = i.aim !== undefined && Number.isFinite(i.aim);
  const aim = hasAim ? Math.round((((i.aim! % TAU) + TAU) % TAU / TAU) * 65535) : 0;
  return [q(i.mx), q(i.my), (i.a1 ? 1 : 0) | (i.a2 ? 2 : 0) | (hasAim ? 4 : 0), aim];
}

export function dequantize(q: QInput): RawInput {
  return { mx: q[0] / 100, my: q[1] / 100, a1: (q[2] & 1) !== 0, a2: (q[2] & 2) !== 0, ...(q[2] & 4 ? { aim: (q[3] / 65535) * TAU } : {}) };
}

/** run-length encoded log: [count, mx, my, flags, aim] … (players hold the same input for many ticks) */
export function encodeLog(ticks: QInput[]): number[] {
  const out: number[] = [];
  for (const t of ticks) {
    const n = out.length;
    if (n && out[n - 4] === t[0] && out[n - 3] === t[1] && out[n - 2] === t[2] && out[n - 1] === t[3] && out[n - 5] < 65535) out[n - 5]++;
    else out.push(1, t[0], t[1], t[2], t[3]);
  }
  return out;
}

export function decodeLog(log: number[]): QInput[] {
  const out: QInput[] = [];
  for (let i = 0; i + 4 < log.length; i += 5) {
    const n = Math.max(0, Math.min(65535, log[i] | 0));
    for (let k = 0; k < n && out.length < 30 * 900; k++) out.push([log[i + 1] | 0, log[i + 2] | 0, log[i + 3] | 0, log[i + 4] | 0]);
  }
  return out;
}

// ---------------------------------------------------------------- outcome (one formula, client + server)
/** won / perf of a finished live session for one player (genres/live.ts uses the same) */
export function liveOutcome(s: RtState, playerId: string): { won: boolean; perf: number; afk: boolean } {
  const pl = s.players.find((p) => p.id === playerId);
  const top = Math.max(1, ...s.players.map((p) => p.score));
  // AFK protection: bots on your team must not win (and farm XP) for someone who never played.
  // Participation = seconds of real input, tracked by the Genesis adapter (same on client, server, replay).
  const afk = isAfk(s, pl);
  const won = !afk && !!s.result?.won.includes(playerId);
  const perf = afk ? 0 : Math.max(0, Math.min(1, won ? 0.7 + 0.3 * ((pl?.score ?? 0) / top) : 0.6 * ((pl?.score ?? 0) / top)));
  return { won, perf, afk };
}

/** fewer than min(8 s, 20% of the session) of input → away from keyboard */
export function isAfk(s: RtState, pl: RtState['players'][number] | undefined): boolean {
  const active = pl?.data.active;
  if (!pl || pl.bot || active === undefined) return false; // legacy sims don't track participation
  return active < Math.min(8, 0.2 * s.t);
}

/** a swiped-away session: no win, half credit for the time played */
export const skippedPerf = (s: RtState) => Math.min(1, s.t / s.timeLimit) * 0.5;

const round2 = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------- the proof
/** an online session: the server ran the room itself, so it only needs to look up what it saw */
export interface OnlineProof {
  v: 1;
  online: true;
}

export interface SessionProof {
  v: 1;
  online?: false;
  /** the full spec the session ran (genome + the taste model it was generated with) */
  spec: GameSpec;
  /** ledger seq whose stats were projected into this session's multipliers */
  xSeq: number;
  /** RLE input log of the human seat, one entry per STEP */
  log: number[];
  ended: 'finished' | 'skipped';
}

export interface ProjectFn {
  (spec: GameSpec, rawStats: ArrayLike<number>): Record<string, number>;
}

export type Verdict = { ok: true; won: boolean; perf: number; ticks: number } | { ok: false; error: string };

const genomeCache = new Map<string, number[]>();

/** is spec.genome exactly what Genesis generates for this spec? (null = yes, else the reason) */
export function genuineGenome(g: Genesis, spec: GameSpec): string | null {
  if (!spec || !Array.isArray(spec.genome)) return 'no genome';
  const budget = spec.genesis?.budget;
  if (!budgetOk(budget)) return 'unknown search budget';
  const prefs = spec.genesis?.prefs ?? null;
  const key = `${spec.genre}:${spec.seed}:${spec.difficulty}:${budget ? `${budget.pop}/${budget.gens}/${budget.kids}` : 'd'}:${prefs ? prefs.join(',') : '-'}`;
  let genuine = genomeCache.get(key);
  if (!genuine) {
    const probe: GameSpec = structuredClone({ ...spec, genome: undefined, genesis: undefined });
    attachGenesis(g, probe, budget ?? DEFAULT_BUDGET, prefs);
    genuine = probe.genome!;
    genomeCache.set(key, genuine);
    if (genomeCache.size > 500) genomeCache.delete(genomeCache.keys().next().value!);
  }
  if (genuine.length !== spec.genome.length || genuine.some((v, i) => Math.fround(v) !== Math.fround(spec.genome![i]))) return 'genome is not a Genesis output for this spec';
  return null;
}

/** server side: re-derive the session's outcome from first principles */
export function verifySession(
  g: Genesis,
  proof: SessionProof,
  claim: { specId: string; genre: string; won: boolean; perf: number; specXp: number },
  rawStats: ArrayLike<number>,
  project: ProjectFn,
  playerId: string,
): Verdict {
  const spec = proof?.spec;
  if (!spec || proof.v !== 1 || !Array.isArray(spec.genome) || !Array.isArray(proof.log)) return { ok: false, error: 'malformed proof' };
  if (spec.id !== claim.specId || spec.genre !== claim.genre) return { ok: false, error: 'proof is for another game' };
  if (spec.rewards?.xp !== claim.specXp) return { ok: false, error: 'xp does not match the spec' };
  // spec XP is bounded by its difficulty (40 + 60·d + 0.4·synergy ≤ 100)
  if (!(spec.difficulty >= 0 && spec.difficulty <= 1) || spec.rewards.xp > Math.round(40 + 60 * spec.difficulty + 40)) return { ok: false, error: 'spec xp out of bounds' };

  // 1. the genome is what Genesis generates for this spec (no hand-made easy games)
  const fake = genuineGenome(g, spec);
  if (fake) return { ok: false, error: fake };

  // 2. stats from the server's own ledger → the same multipliers the client used
  const p = project(spec, rawStats);
  void paramsFor;

  // 3. replay the input log in the VM
  const sim = genesisSimFor(spec, g);
  const st = sim.create(spec, spec.seed, [{ id: playerId, name: 'replay', bot: false, p }]);
  const ticks = decodeLog(proof.log);
  for (const q of ticks) {
    if (st.result) break;
    st.players[0].input = dequantize(q);
    sim.tick(st, STEP);
    st.events.length = 0;
  }
  sim.dispose?.(st);
  let won = false;
  let perf: number;
  if (proof.ended === 'finished') {
    if (!st.result) return { ok: false, error: 'the replay does not reach the end the client claims' };
    ({ won, perf } = liveOutcome(st, playerId));
  } else perf = skippedPerf(st);
  perf = round2(perf);
  if (won !== claim.won) return { ok: false, error: `replay says won=${won}, client claimed ${claim.won}` };
  if (Math.abs(perf - claim.perf) > 0.011) return { ok: false, error: `replay says perf ${perf}, client claimed ${claim.perf}` };
  return { ok: true, won, perf, ticks: ticks.length };
}

// ---------------------------------------------------------------- online rooms
/** what the server saw a player achieve in an online room */
export interface RoomResult {
  specId: string;
  specXp: number;
  won: boolean;
  perf: number;
  elapsed: number;
  finished: boolean;
  timeLimit: number;
  genome: number[] | undefined;
}

/** an online claim may never exceed what the server saw (the client's view lags slightly behind) */
export function checkOnlineClaim(seen: RoomResult | undefined, claim: { specId: string; won: boolean; perf: number; specXp: number }): string | null {
  if (!seen) return 'no online session of this player for that game';
  if (seen.specId !== claim.specId) return 'online session is for another game';
  if (seen.specXp !== claim.specXp) return 'xp does not match the room';
  if (claim.won && !seen.won) return 'claimed a win the server did not see';
  if (claim.perf > round2(seen.perf) + 0.011) return `claimed perf ${claim.perf}, the server saw ${round2(seen.perf)}`;
  return null;
}

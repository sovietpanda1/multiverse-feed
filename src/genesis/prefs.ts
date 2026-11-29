// ============================================================================
// The feedback loop: which generated games do people actually PLAY?
//   session ends / is swiped away ─► sessionReward() ─► Rust NLMS update (pref.rs)
//      ├─ personal model  (localStorage, this player)
//      └─ global model    (game server, everyone — POST /api/prefs)
//   effective model = personal blended with global by evidence
//      ─► Z-worker ─► Genesis search ranks playable candidates by predicted engagement
// ============================================================================
import { PREF_BIAS, PREF_FLOATS, PREF_SESSIONS, NF, type Genesis } from './engine';

export interface SessionOutcome {
  /** seconds actually played */
  elapsed: number;
  /** the game's time limit */
  timeLimit: number;
  /** played to its end (win or loss) — false = swiped away */
  finished: boolean;
  won: boolean;
  perf: number;
}

/**
 * Engagement reward ∈ [−1, 1].
 *   swiped within 10 s     → −1 … −0.5   (rejected at a glance)
 *   swiped later           → −0.5 … +0.4 (the longer they stayed, the better)
 *   played to the end      → +0.3 … +1   (+perf, +win)
 */
export function sessionReward(o: SessionOutcome): number {
  const e = Math.max(0, o.elapsed);
  let r: number;
  if (!o.finished) r = e < 10 ? -1 + 0.05 * e : -0.5 + 0.9 * Math.min(1, e / Math.max(10, o.timeLimit));
  else r = 0.3 + 0.4 * Math.max(0, Math.min(1, o.perf)) + (o.won ? 0.3 : 0);
  return Math.max(-1, Math.min(1, r));
}

/** global evidence counts at most this much against a player's own sessions */
const GLOBAL_CAP = 20;

/** personal ⊕ global, each weight averaged by how often that mechanic was seen */
export function blend(personal: ArrayLike<number> | null, global: ArrayLike<number> | null): number[] | null {
  if (!personal && !global) return null;
  const P = personal ?? new Array(PREF_FLOATS).fill(0);
  const G = global ?? new Array(PREF_FLOATS).fill(0);
  const out = new Array<number>(PREF_FLOATS).fill(0);
  for (let f = 0; f < NF; f++) {
    const np = P[NF + f];
    const ng = Math.min(GLOBAL_CAP, G[NF + f]);
    out[f] = np + ng > 0 ? (P[f] * np + G[f] * ng) / (np + ng) : 0;
    out[NF + f] = np + ng;
  }
  const sp = P[PREF_SESSIONS];
  const sg = Math.min(GLOBAL_CAP, G[PREF_SESSIONS]);
  out[PREF_BIAS] = sp + sg > 0 ? (P[PREF_BIAS] * sp + G[PREF_BIAS] * sg) / (sp + sg) : 0;
  out[PREF_SESSIONS] = sp + sg;
  return out[PREF_SESSIONS] > 0 ? out : null;
}

const KEY = 'mvrs.prefs.v1';
const valid = (a: unknown): a is number[] => Array.isArray(a) && a.length === PREF_FLOATS && a.every((v) => typeof v === 'number' && Number.isFinite(v));

export class Prefs {
  personal: number[] | null = null;
  global: number[] | null = null;

  constructor(private readonly playerId: string) {}

  /** local profile + (best effort) the server's global model */
  async load(): Promise<void> {
    this.loadLocal();
    await this.fetchGlobal();
  }

  /** synchronous: never delays boot */
  loadLocal(): void {
    try {
      const raw = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem(KEY) ?? 'null') : null;
      if (raw && raw.playerId === this.playerId && valid(raw.prefs)) this.personal = raw.prefs;
    } catch {
      /* fresh */
    }
  }

  /** the server's model of what everyone keeps playing (offline → personal only) */
  async fetchGlobal(): Promise<void> {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch('/api/prefs', { signal: ctl.signal });
      clearTimeout(t);
      if (res.ok) {
        const body = (await res.json()) as { prefs: unknown };
        if (valid(body.prefs)) this.global = body.prefs;
      }
    } catch {
      /* offline: personal only */
    }
  }

  effective(): number[] | null {
    return blend(this.personal, this.global);
  }

  /** learn from one session; returns the reward and what the model predicted before seeing it */
  feedback(g: Genesis, genome: number[], o: SessionOutcome): { reward: number; pred: number } {
    const reward = sessionReward(o);
    const before = this.personal ?? new Array(PREF_FLOATS).fill(0);
    const { prefs, pred } = g.learn(genome, reward, before);
    this.personal = prefs;
    try {
      localStorage.setItem(KEY, JSON.stringify({ playerId: this.playerId, prefs }));
    } catch {
      /* storage full / private mode */
    }
    // the GLOBAL model is learned on the server, only from sessions it verified itself
    // (ledger replays, its own rooms, and proven quick skips — see reportSkip)
    return { reward, pred };
  }
}

/** a game swiped away within 10 s never reaches the ledger — report it with its proof so the
 *  server can verify the genome and learn the (negative) signal for everyone */
export function reportSkip(playerId: string, proof: unknown): void {
  void fetch('/api/prefs/skip', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ playerId, proof }),
  }).catch(() => undefined);
}

/** the strongest likes / dislikes of a model, for UIs */
export function topFeatures(p: ArrayLike<number> | null, names: string[], n = 6): { name: string; w: number; seen: number }[] {
  if (!p) return [];
  const rows = names.map((name, f) => ({ name, w: p[f], seen: p[NF + f] })).filter((r) => r.seen > 0);
  rows.sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  return rows.slice(0, n);
}

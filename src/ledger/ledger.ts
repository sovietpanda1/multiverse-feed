// ============================================================================
// Client side of the Multiverse State Ledger.
//   - authoritative copy on the ledger server when reachable (server/ledger-server.mjs)
//   - offline-first: localStorage mirror, re-synced on boot
// Commits are async and NEVER block the feed / hot swap.
// ============================================================================
import {
  applyEvent,
  initialState,
  makeEvent,
  replay,
  type LedgerEvent,
  type LedgerState,
  type SessionResult,
} from '../../shared/ledger-rules.mjs';

const LS_KEY = 'mvrs.ledger.v1';
const LS_PLAYER = 'mvrs.player.v1';

export type LedgerMode = 'server' | 'local';

export class Ledger {
  private events: LedgerEvent[] = [];
  private _state: LedgerState;
  mode: LedgerMode = 'local';
  private chain: Promise<unknown> = Promise.resolve();

  private constructor(readonly playerId: string) {
    this._state = initialState(playerId);
  }

  get state(): LedgerState {
    return this._state;
  }

  static async open(): Promise<Ledger> {
    let playerId = localStorage.getItem(LS_PLAYER);
    if (!playerId) {
      playerId = crypto.randomUUID();
      localStorage.setItem(LS_PLAYER, playerId);
    }
    const l = new Ledger(playerId);
    const local = l.loadLocal();
    const remote = await l.fetchRemote();
    if (remote) {
      l.mode = 'server';
      // server is authoritative; push local-only tail if the server is behind
      l.events = remote;
      const missing = local.filter((e) => e.seq > (remote.at(-1)?.seq ?? 0));
      l._state = await replay(playerId, remote);
      for (const e of missing) {
        if (e.prevHash !== l._state.head) break;
        if (!(await l.push(e)).ok) break;
        l.events.push(e);
        l._state = applyEvent(l._state, e);
      }
    } else {
      try {
        l._state = await replay(playerId, local);
        l.events = local;
      } catch (err) {
        console.warn('[ledger] local chain invalid, starting fresh', err);
        l.events = [];
      }
    }
    l.saveLocal();
    return l;
  }

  /** Commit a finished session. Resolves with the new state; ordering is preserved. */
  commit(result: SessionResult, proof?: unknown): Promise<{ state: LedgerState; event: LedgerEvent; verified?: boolean }> {
    const run = this.chain.then(async () => {
      const event = await makeEvent(this._state, result);
      this.events.push(event);
      this._state = applyEvent(this._state, event);
      this.saveLocal();
      let verified: boolean | undefined;
      if (this.mode === 'server') {
        const r = await this.push(event, proof);
        if (!r.ok) this.mode = 'local'; // conflict / server down → degrade to local, reconcile on next boot
        verified = r.verified;
      }
      return { state: this._state, event, verified };
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async reset(): Promise<void> {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_PLAYER);
    if (this.mode === 'server') await fetch(`/api/ledger/${this.playerId}`, { method: 'DELETE' }).catch(() => undefined);
  }

  // ------------------------------------------------------------------ io
  private loadLocal(): LedgerEvent[] {
    try {
      const raw = localStorage.getItem(LS_KEY);
      const parsed = raw ? (JSON.parse(raw) as { playerId: string; events: LedgerEvent[] }) : null;
      return parsed && parsed.playerId === this.playerId ? parsed.events : [];
    } catch {
      return [];
    }
  }

  private saveLocal(): void {
    localStorage.setItem(LS_KEY, JSON.stringify({ playerId: this.playerId, events: this.events }));
  }

  private async fetchRemote(): Promise<LedgerEvent[] | null> {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch(`/api/ledger/${this.playerId}`, { signal: ctl.signal });
      clearTimeout(t);
      if (!res.ok) return null;
      const body = (await res.json()) as { events: LedgerEvent[] };
      return body.events;
    } catch {
      return null;
    }
  }

  private async push(e: LedgerEvent, proof?: unknown): Promise<{ ok: boolean; verified?: boolean }> {
    try {
      const res = await fetch(`/api/ledger/${this.playerId}/append`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(proof ? { ...e, proof } : e),
      });
      if (!res.ok) return { ok: false };
      const body = (await res.json().catch(() => ({}))) as { verified?: boolean };
      return { ok: true, verified: body.verified };
    } catch {
      return { ok: false };
    }
  }
}

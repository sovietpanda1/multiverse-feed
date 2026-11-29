// ============================================================================
// Co-op session: one interface, two transports.
//   online  — WebSocket to the game server (/ws); the server owns the state (authoritative),
//             this client sends intents and renders snapshots + events.
//   offline — the SAME sim runs here (no server reachable): your hero + 3 bots.
// ============================================================================
import { applyIntent, createCoop, tick, type CoopState, type GameEvent, type HeroInit, type Intent } from '../sim/dndcoop';
import type { GameSpec } from '../z/schema';

export interface CoopSession {
  mode: 'connecting' | 'online' | 'offline';
  heroId: string;
  spec: GameSpec | null;
  state: CoopState | null;
  humans: string[];
  send(intent: Intent): void;
  update(dt: number): void;
  drain(): GameEvent[];
  close(): void;
}

const NAME_KEY = 'mvrs.name.v1';
export function playerName(): string {
  let n = localStorage.getItem(NAME_KEY);
  if (!n) {
    n = `Hero-${Math.floor(Math.random() * 9000 + 1000)}`;
    localStorage.setItem(NAME_KEY, n);
  }
  return n;
}

function offline(spec: GameSpec, me: HeroInit): CoopSession {
  const st = createCoop({
    seed: spec.seed, dungeonSeed: spec.tuning.dungeonSeed, rooms: spec.cast.rooms!, bossName: spec.cast.boss!.name,
    foeNames: [spec.cast.enemies![0].name, spec.cast.enemies![1].name, spec.cast.enemies![2].name], tuning: spec.tuning,
    timeLimit: spec.objective.timeLimitSec, heroes: [me],
  });
  return {
    mode: 'offline', heroId: me.id, spec, state: st, humans: [me.name],
    send: (it) => applyIntent(st, me.id, it),
    update: (dt) => tick(st, dt),
    drain: () => st.events.splice(0),
    close: () => undefined,
  };
}

/** Try the live server first; fall back to an offline bot party after `timeoutMs`. */
export function openCoopSession(spec: GameSpec, me: HeroInit, timeoutMs = 2500): CoopSession {
  const queue: GameEvent[] = [];
  let fallback: CoopSession | null = null;
  let ws: WebSocket | null = null;
  const s: CoopSession = {
    mode: 'connecting', heroId: me.id, spec: null, state: null, humans: [],
    send(it) {
      if (fallback) return fallback.send(it);
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'intent', intent: it }));
    },
    update(dt) {
      fallback?.update(dt);
    },
    drain() {
      return fallback ? fallback.drain() : queue.splice(0);
    },
    close() {
      fallback?.close();
      try {
        ws?.send(JSON.stringify({ t: 'leave' }));
        ws?.close();
      } catch {
        /* closed */
      }
    },
  };
  const goOffline = () => {
    if (s.mode !== 'connecting') return;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    fallback = offline(spec, me);
    Object.assign(s, { mode: 'offline', spec: fallback.spec, state: fallback.state, humans: fallback.humans });
  };
  const timer = setTimeout(goOffline, timeoutMs);
  try {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => ws!.send(JSON.stringify({ t: 'hello', playerId: me.id, name: me.name, topics: spec.topics }));
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.t === 'joined') {
        clearTimeout(timer);
        Object.assign(s, { mode: 'online', spec: msg.spec, state: msg.state, heroId: msg.heroId });
      } else if (msg.t === 'state' && s.mode === 'online') {
        s.state = msg.state;
        s.humans = msg.humans;
        queue.push(...msg.events);
      }
    };
    ws.onerror = () => goOffline();
    ws.onclose = () => {
      if (s.mode === 'connecting') goOffline();
    };
  } catch {
    goOffline();
  }
  return s;
}

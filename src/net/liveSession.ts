// ============================================================================
// Live session for every real-time genre: one interface, two transports (like coopSession).
//   online  — WebSocket /ws, hello {genre}; the server runs the sim (authoritative) at 20 Hz and
//             broadcasts snapshots ~10 Hz; this client sends analog input + commands.
//   offline — the SAME sim runs locally (you + bots) when no server answers.
// ============================================================================
import { applyInput, type PlayerInit, type PlayerInput, type RtEvent, type RtSim, type RtState } from '../rt/core';
import type { GameSpec } from '../z/schema';
import { dequantize, encodeLog, quantize, type QInput } from '../genesis/replay';

export interface LiveSession {
  mode: 'connecting' | 'online' | 'offline';
  playerId: string;
  spec: GameSpec | null;
  state: RtState | null;
  humans: string[];
  /** seconds since the last authoritative snapshot (online interpolation / prediction) */
  age: number;
  input(inp: PlayerInput): void;
  command(cmd: string, arg?: number): void;
  update(dt: number): void;
  drain(): RtEvent[];
  close(): void;
  /** RLE input log of an offline Genesis session (the proof the server replays), else null */
  inputLog?(): number[] | null;
  /** the player is ready (the how-to card closed): a waiting online room starts */
  ready?(): void;
}

const STEP = 1 / 30;

function offline(sim: RtSim, spec: GameSpec, me: PlayerInit): LiveSession {
  const st = sim.create(spec, spec.seed, [me]);
  let acc = 0;
  const events: RtEvent[] = [];
  // deterministic VM → record exactly the (quantized) input each tick runs with
  const record = !!spec.genome;
  const log: QInput[] = [];
  return {
    mode: 'offline', playerId: me.id, spec, state: st, humans: [me.name], age: 0,
    input: (inp) => applyInput(st, me.id, inp),
    command: (cmd, arg) => sim.command?.(st, me.id, cmd, arg),
    update(dt) {
      // fixed step: identical behaviour to the server at any frame rate
      acc = Math.min(acc + dt, 0.25);
      while (acc >= STEP) {
        acc -= STEP;
        if (record && !st.result) {
          const pl = st.players.find((p) => p.id === me.id);
          if (pl) {
            const q = quantize(pl.input);
            pl.input = dequantize(q);
            log.push(q);
          }
        }
        sim.tick(st, STEP);
        events.push(...st.events.splice(0));
      }
    },
    drain: () => events.splice(0),
    close: () => sim.dispose?.(st),
    inputLog: () => (record ? encodeLog(log) : null),
  };
}

/** the join request: `genesis` routes a generated game to a Genesis room on the server */
export function helloMessage(sim: RtSim, spec: GameSpec, me: PlayerInit) {
  // a generated game also offers its spec: a NEW room then runs exactly this game (the server verifies it)
  return { t: 'hello', genre: sim.genre, playerId: me.id, name: me.name, topics: spec.topics, genesis: !!spec.genome, ...(spec.genome ? { spec } : {}) };
}

export function openLiveSession(sim: RtSim, spec: GameSpec, me: PlayerInit, timeoutMs = 2500): LiveSession {
  const queue: RtEvent[] = [];
  let fallback: LiveSession | null = null;
  let ws: WebSocket | null = null;
  let lastSent = '';
  let sentAt = 0;
  const s: LiveSession = {
    mode: 'connecting', playerId: me.id, spec: null, state: null, humans: [], age: 0,
    input(inp) {
      if (fallback) return fallback.input(inp);
      if (ws?.readyState !== WebSocket.OPEN || s.mode !== 'online') return;
      const r = (v: number) => Math.round(v * 100) / 100;
      const msg = JSON.stringify({ t: 'input', mx: r(inp.mx), my: r(inp.my), a1: inp.a1, a2: inp.a2, ...(inp.aim === undefined ? {} : { aim: r(inp.aim) }) });
      const now = performance.now();
      // send on change, plus a keep-alive (lost packets never leave you running forever)
      if ((msg !== lastSent && now - sentAt > 50) || now - sentAt > 250) {
        ws.send(msg);
        lastSent = msg;
        sentAt = now;
      }
    },
    command(cmd, arg) {
      if (fallback) return fallback.command(cmd, arg);
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'cmd', cmd, arg }));
    },
    update(dt) {
      s.age += dt;
      fallback?.update(dt);
    },
    drain() {
      return fallback ? fallback.drain() : queue.splice(0);
    },
    inputLog() {
      return fallback?.inputLog?.() ?? null;
    },
    ready() {
      if (!fallback && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ready' }));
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
    fallback = offline(sim, spec, me);
    Object.assign(s, { mode: 'offline', spec, state: fallback.state, humans: fallback.humans });
  };
  if (timeoutMs <= 0 || typeof WebSocket === 'undefined') {
    goOffline();
    return s;
  }
  const timer = setTimeout(goOffline, timeoutMs);
  try {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => ws!.send(JSON.stringify(helloMessage(sim, spec, me)));
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.t === 'joined') {
        clearTimeout(timer);
        // a generated game must land in a generated room — anything else (an old server, a legacy
        // room) would be rendered with the wrong rules: play offline instead of hanging
        if (!!spec.genome !== !!msg.spec?.genome) {
          console.warn('[live] server offered a different kind of room — playing offline');
          return goOffline();
        }
        Object.assign(s, { mode: 'online', spec: msg.spec, state: msg.state, playerId: msg.playerId, age: 0 });
      } else if (msg.t === 'state' && s.mode === 'online') {
        s.state = msg.state;
        s.humans = msg.humans;
        s.age = 0;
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

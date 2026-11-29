// Messages between the main thread and the Z-worker (control plane only —
// game data travels through the shared bus memory, not through messages).
import type { GenreId } from '../genres/params';
import type { LlmConfig } from '../z/llm';
import type { PlayerContext } from '../z/synergy';
import type { Era } from '../z/topics';
import type { GameSpec } from '../z/schema';

export interface ForceSpec {
  genre: GenreId;
  topics: [string, string];
  era?: Era;
}

export type WorkerIn =
  | {
      type: 'init';
      memory: WebAssembly.Memory | null;
      playerSeed: number;
      player: PlayerContext;
      llm: LlmConfig;
      force?: ForceSpec;
      /** prefetched-but-unplayed games from the last visit (instant first game) */
      cached?: GameSpec[];
    }
  | { type: 'player'; player: PlayerContext }
  | { type: 'swapped'; freedSlot: number; activeSeq: number }
  | { type: 'force'; force: ForceSpec }
  /** the player's effective preference model (genesis/src/pref.rs layout); null = unsteered */
  | { type: 'prefs'; prefs: number[] | null };

export type LlmStatus = 'online' | 'offline' | 'disabled' | 'generating' | 'done' | 'late' | 'error';

export type WorkerOut =
  | { type: 'ready'; slot: number; seq: number; source: 'deterministic' | 'llm'; compileMs: number }
  | {
      type: 'image';
      seq: number;
      image: ArrayBuffer;
      upgrade?: boolean;
      source: 'deterministic' | 'llm';
      compileMs: number;
    }
  | { type: 'llm'; status: LlmStatus; seq?: number; ms?: number; error?: string }
  | { type: 'log'; msg: string };

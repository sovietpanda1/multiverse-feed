export type StatKey = 'hp' | 'damage' | 'armor' | 'stamina' | 'speed' | 'agility' | 'luck' | 'crafting' | 'gathering';
export type Stats = Record<StatKey, number>;

export interface LedgerState {
  playerId: string;
  seq: number;
  head: string;
  xp: number;
  games: number;
  stats: Stats;
  recent: { genre: string; topics: string[] }[];
}

export interface LedgerEvent {
  playerId: string;
  seq: number;
  ts: number;
  prevHash: string;
  specId: string;
  genre: string;
  topics: string[];
  won: boolean;
  perf: number;
  durationSec: number;
  specXp: number;
  xp: number;
  trains: Partial<Stats>;
  deltas: Partial<Stats>;
  hash: string;
}

export interface SessionResult {
  specId: string;
  genre: string;
  topics: string[];
  won: boolean;
  perf: number;
  durationSec: number;
  specXp: number;
  trains: Partial<Stats>;
  ts?: number;
}

export const STAT_KEYS: StatKey[];
export const BASE_STAT: number;
export const RULES: Readonly<{ MAX_DELTA_PER_STAT: number; MAX_XP: number; XP_TO_STAT: number; DIMINISH_REF: number }>;
export const GENESIS_HASH: string;
export function initialState(playerId: string): LedgerState;
export function sessionXp(specXp: number, perf: number, won: boolean): number;
export function computeDeltas(stats: Stats, xp: number, trains: Partial<Stats>): Partial<Stats>;
export function canonical(e: Omit<LedgerEvent, 'hash'>): string;
export function hashEvent(e: Omit<LedgerEvent, 'hash'>): Promise<string>;
export function makeEvent(state: LedgerState, s: SessionResult): Promise<LedgerEvent>;
export function validateEvent(state: LedgerState, e: LedgerEvent): Promise<string | null>;
export function applyEvent(state: LedgerState, e: LedgerEvent): LedgerState;
export function replay(playerId: string, events: LedgerEvent[]): Promise<LedgerState>;

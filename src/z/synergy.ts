// ============================================================================
// Axis Z — Synergy scoring:  S(Genre_Y, [Topic_1, Topic_2], Time, Player_X)
//
//   S = 100 · P · ( 0.35·GT + 0.15·TT + 0.15·TR + 0.10·ERA + 0.15·FIT + 0.10·NOV )
//
//   GT  genre×topic       mean of MGT-style ratings, (r-1)/4
//   TT  topic×topic       tag & role complementarity          (topics.ts)
//   TR  trend(time)       per-topic seasonal wave + weekly noise
//   ERA era affinity      both topics' affinity for the chosen era
//   FIT player fit        cos(genre.trains, build-shape(x_hat)) mapped to [0,1]
//   NOV novelty           penalises genres/topics seen in the last N games
//   P   penalty           ×0.6 if either rating is 1 (a "never do this" combo)
// ============================================================================
import { STATS, type StatName } from '../core/stats';
import { GENRE_INDEX, GENRE_META, type GenreId } from '../genres/params';
import { clamp, hash32 } from './rng';
import { type Era, type Topic, topicCompat } from './topics';

export interface PlayerContext {
  /** x_hat (length 9) — log-soft-capped stats */
  xHat: number[];
  /** most-recent-first history of played games */
  recent: { genre: GenreId; topics: string[] }[];
}

export interface SynergyBreakdown {
  score: number;
  genreTopic: number;
  topicTopic: number;
  trend: number;
  era: number;
  playerFit: number;
  novelty: number;
}

export const DAY_MS = 86_400_000;

/** Trend ∈ [0,1] of a topic at a given time: each topic has its own hype cycle. */
export function trend(topic: Topic, timeMs: number): number {
  const day = timeMs / DAY_MS;
  const h = hash32(topic.id);
  const period = 9 + (h % 23); // 9..31-day cycle
  const phase = ((h >>> 8) % 1000) / 1000;
  const week = Math.floor(day / 7);
  const noise = (hash32(`${topic.id}:${week}`) % 1000) / 1000;
  return clamp(0.5 + 0.35 * Math.sin(2 * Math.PI * (day / period + phase)) + 0.3 * (noise - 0.5), 0, 1);
}

export function genreTopicFit(genre: GenreId, t: Topic): number {
  return t.fit[GENRE_INDEX[genre]];
}

/** cos(trains, x_hat − mean(x_hat)) mapped to [0,1]; a flat build gives 0.5. */
export function playerFit(genre: GenreId, xHat: number[]): number {
  const mean = xHat.reduce((a, b) => a + b, 0) / xHat.length;
  let dot = 0;
  let nt = 0;
  let ns = 0;
  STATS.forEach((s: StatName, i) => {
    const t = GENRE_META[genre].trains[s] ?? 0;
    const d = (xHat[i] ?? 0) - mean;
    dot += t * d;
    nt += t * t;
    ns += d * d;
  });
  if (ns < 1e-6 || nt < 1e-9) return 0.5;
  return 0.5 + 0.5 * (dot / Math.sqrt(nt * ns));
}

export function novelty(genre: GenreId, t1: Topic, t2: Topic, recent: PlayerContext['recent']): number {
  let pen = 0;
  recent.slice(0, 8).forEach((r, age) => {
    const w = 1 - age / 8; // older games matter less
    if (r.genre === genre) pen += 0.08 * w;
    if (r.topics.includes(t1.id)) pen += 0.15 * w;
    if (r.topics.includes(t2.id)) pen += 0.15 * w;
  });
  return clamp(1 - pen, 0, 1);
}

/**
 * Scorer with per-call caches: trend per topic, player fit per genre, topic×topic
 * compatibility. Same formula as `synergy`, ~50× cheaper when scoring all
 * 13 genres × 136 topic pairs × 3 eras = 5304 candidates per generated game.
 */
export function makeScorer(timeMs: number, player: PlayerContext) {
  const trendC = new Map<string, number>();
  const fitC = new Map<GenreId, number>();
  const compatC = new Map<string, number>();
  const tr = (t: Topic) => trendC.get(t.id) ?? (trendC.set(t.id, trend(t, timeMs)), trendC.get(t.id)!);
  const fitOf = (g: GenreId) => fitC.get(g) ?? (fitC.set(g, playerFit(g, player.xHat)), fitC.get(g)!);
  const compat = (a: Topic, b: Topic) => {
    const k = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    return compatC.get(k) ?? (compatC.set(k, topicCompat(a, b)), compatC.get(k)!);
  };
  return (genre: GenreId, t1: Topic, t2: Topic, era: Era): SynergyBreakdown => {
    const r1 = genreTopicFit(genre, t1);
    const r2 = genreTopicFit(genre, t2);
    const genreTopic = ((r1 - 1) / 4 + (r2 - 1) / 4) / 2;
    const topicTopic = compat(t1, t2);
    const trendV = (tr(t1) + tr(t2)) / 2;
    const eraFit = (t1.era[era] + t2.era[era]) / 2;
    const fit = fitOf(genre);
    const nov = novelty(genre, t1, t2, player.recent);
    const penalty = Math.min(r1, r2) <= 1 ? 0.6 : 1;
    const score =
      100 * penalty * (0.35 * genreTopic + 0.15 * topicTopic + 0.15 * trendV + 0.1 * eraFit + 0.15 * fit + 0.1 * nov);
    return { score, genreTopic, topicTopic, trend: trendV, era: eraFit, playerFit: fit, novelty: nov };
  };
}

export function synergy(
  genre: GenreId,
  t1: Topic,
  t2: Topic,
  era: Era,
  timeMs: number,
  player: PlayerContext,
): SynergyBreakdown {
  return makeScorer(timeMs, player)(genre, t1, t2, era);
}

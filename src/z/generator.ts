// ============================================================================
// Axis Z — deterministic rules engine.
//   (seed, Time, Player_X, history) → candidate search → GameSpec
// Same inputs ⇒ byte-identical spec. Runs in < 1 ms, so the feed never waits.
// ============================================================================
import { STATS, X_HAT_0, type StatName } from '../core/stats';
import { GENRE_INDEX, GENRE_META, RUNTIME_GENRES, paramsFor, type GenreId } from '../genres/params';
import { clamp, hash32, pick, rng } from './rng';
import { BOSSES, MINIONS, SOLDIERS } from '../genres/dnd5e';
import { SPEC_VERSION, type BaseMod, type Cast, type DiffMod, type EnemyDef, type EventDef, type GameSpec, type RoomDef, type StationDef } from './schema';
import { makeScorer, synergy, type PlayerContext, type SynergyBreakdown } from './synergy';
import { ERAS, TOPICS, TOPIC_BY_ID, type Era, type Glyphed, type Topic } from './topics';

export interface GenerateInput {
  seq: number;
  playerSeed: number;
  timeMs: number;
  player: PlayerContext;
  genres?: readonly GenreId[];
  /** force a combination (debug / "dog + bank heist" demo) */
  force?: { genre: GenreId; topics: [string, string]; era?: Era };
}

export interface Candidate {
  genre: GenreId;
  t1: Topic;
  t2: Topic;
  era: Era;
  syn: SynergyBreakdown;
}

/** Enumerate every (genre, {t1,t2}, era), score it, sample with a softmax (τ = 6). */
export function chooseCandidate(input: GenerateInput, r: () => number): Candidate {
  if (input.force) {
    const { genre, topics, era = 'present' } = input.force;
    const t1 = TOPIC_BY_ID[topics[0]];
    const t2 = TOPIC_BY_ID[topics[1]];
    if (!t1 || !t2) throw new Error(`unknown topic in ${topics.join('+')}`);
    return { genre, t1, t2, era, syn: synergy(genre, t1, t2, era, input.timeMs, input.player) };
  }
  const genres = input.genres ?? RUNTIME_GENRES;
  const score = makeScorer(input.timeMs, input.player);
  const cands: Candidate[] = [];
  for (const genre of genres)
    for (let i = 0; i < TOPICS.length; i++)
      for (let j = i + 1; j < TOPICS.length; j++)
        for (const era of ERAS) {
          const syn = score(genre, TOPICS[i], TOPICS[j], era);
          cands.push({ genre, t1: TOPICS[i], t2: TOPICS[j], era, syn });
        }
  // Two-stage sampling (diversity, like a recommendation feed):
  //   1. the GENRE, by its best candidate — not by how many good topic pairs it has (otherwise
  //      genres that pair with many topics, e.g. tycoon/simulation, take most of the feed) —
  //      with a strong penalty for genres seen in the last few games
  //   2. topics × era within that genre, by synergy
  const tau = 6;
  const recent = input.player.recent;
  const best = new Map<GenreId, number>();
  for (const c of cands) best.set(c.genre, Math.max(best.get(c.genre) ?? -1e9, c.syn.score));
  const glist = [...best.keys()];
  const gScore = glist.map((g) => {
    let rep = 0;
    recent.slice(0, GENRE_MEMORY).forEach((x, age) => x.genre === g && (rep += 1 - age / GENRE_MEMORY));
    return best.get(g)! + GENRE_TAU * Math.log(GENRE_REPEAT) * rep;
  });
  const genre = glist[softmaxPick(gScore, GENRE_TAU, r)];
  const inG = cands.filter((c) => c.genre === genre);
  return inG[softmaxPick(inG.map((c) => c.syn.score), tau, r)];
}

/** how many recent games a genre repeat is remembered, and the weight multiplier per repeat */
export const GENRE_MEMORY = 5;
export const GENRE_REPEAT = 0.12;
/** genre-stage temperature: a 17-point synergy gap is ×4 in probability, not ×17 (τ = 6 within a genre) */
export const GENRE_TAU = 12;

function softmaxPick(scores: number[], tau: number, r: () => number): number {
  const max = Math.max(...scores);
  const w = scores.map((s) => Math.exp((s - max) / tau));
  let x = r() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) {
    x -= w[i];
    if (x <= 0) return i;
  }
  return w.length - 1;
}

/** The "hero" topic is the subject (who you play); the other is the activity/setting. */
function orderTopics(genre: GenreId, a: Topic, b: Topic): [Topic, Topic] {
  if (a.role === 'subject' && b.role !== 'subject') return [a, b];
  if (b.role === 'subject' && a.role !== 'subject') return [b, a];
  return a.fit[GENRE_INDEX[genre]] >= b.fit[GENRE_INDEX[genre]] ? [a, b] : [b, a];
}

// ---------------------------------------------------------------- colour helpers
function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]: number[]): string {
  return '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
}
function mix(a: string, b: string, t: number): string {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  return rgbToHex(A.map((v, i) => v + (B[i] - v) * t));
}
const ERA_TINT: Record<Era, string> = { past: '#704214', present: '#202430', future: '#00303f' };

// ---------------------------------------------------------------- mods
/** Deterministic synergy weights: the theme's stat resonance reshapes the X→Y mapping. */
function themeMods(genre: GenreId, t1: Topic, t2: Topic): { base: BaseMod[]; diff: DiffMod[] } {
  const aff = (s: StatName) => ((t1.stat[s] ?? 0) + (t2.stat[s] ?? 0)) / 2;
  const base: BaseMod[] = [];
  for (const p of paramsFor(genre))
    for (const s of STATS) {
      const a = aff(s);
      if (a > 0 && (p.base[s] ?? 0) > 0) base.push({ param: p.key, stat: s, delta: +(0.4 * a).toFixed(3) });
    }
  base.sort((x, y) => y.delta - x.delta || (x.param + x.stat < y.param + y.stat ? -1 : 1));
  const heroTop = STATS.reduce((m, s) => ((t1.stat[s] ?? 0) > (t1.stat[m] ?? 0) ? s : m), STATS[0]);
  const low = STATS.reduce((m, s) => (aff(s) < aff(m) ? s : m), STATS[0]);
  const host = paramsFor(genre).reduce((m, p) => ((p.base[heroTop] ?? 0) > (m.base[heroTop] ?? 0) ? p : m));
  const diff: DiffMod[] =
    heroTop !== low && (host.base[heroTop] ?? 0) > 0 ? [{ param: host.key, a: heroTop, b: low, delta: 0.25 }] : [];
  return { base: base.slice(0, 4), diff };
}

// ---------------------------------------------------------------- genre content
const ENEMY_TIERS = [
  { hp: 22, speed: 70, damage: 6, radius: 14, weight: 0.55 },
  { hp: 12, speed: 125, damage: 4, radius: 11, weight: 0.3 },
  { hp: 60, speed: 45, damage: 12, radius: 19, weight: 0.15 },
];
const FALLBACK_GLYPHS = ['⭐', '💎', '🍀', '🔷', '🔶', '❤️', '🍄', '🌙'];

function uniqueGlyphs(pool: Glyphed[], n: number): Glyphed[] {
  const out: Glyphed[] = [];
  const seen = new Set<string>();
  for (const g of pool) if (!seen.has(g.glyph) && out.length < n) (seen.add(g.glyph), out.push(g));
  for (const f of FALLBACK_GLYPHS) if (out.length < n && !seen.has(f)) (seen.add(f), out.push({ name: 'Gem', glyph: f }));
  return out;
}

function enemies(t1: Topic, t2: Topic, d: number, n: number): EnemyDef[] {
  const foes = [t2.foes[0], t2.foes[1], t1.foes[0], t2.foes[2] ?? t1.foes[1]];
  const f = 0.7 + 1.1 * d;
  return foes.slice(0, n).map((g, i) => {
    const t = ENEMY_TIERS[i % 3];
    return {
      ...g,
      hp: Math.round(t.hp * f),
      speed: Math.round(t.speed * (0.9 + 0.3 * d)),
      damage: Math.round(t.damage * f),
      radius: t.radius,
      weight: t.weight,
    };
  });
}

function boss(t2: Topic, d: number, name?: string, glyph?: string): EnemyDef {
  const b = t2.foes[t2.foes.length - 1];
  const f = 0.7 + 1.1 * d;
  return { name: name ?? `Mega ${b.name}`, glyph: glyph ?? b.glyph, hp: Math.round(420 * f), speed: 58, damage: Math.round(16 * f), radius: 32, weight: 0 };
}

function stations(list: Glyphed[], d: number): StationDef[] {
  const rates = [1.0, 0.6, 0.35, 0.2];
  const values = [1, 2.5, 6, 15];
  const costs = [0, 25, 90, 260];
  return list.map((g, i) => ({ ...g, rate: rates[i % 4], unitValue: values[i % 4], cost: Math.round(costs[i % 4] * (1 + 0.5 * d)) }));
}

const APPROACHES: RoomDef['favours'][] = ['fight', 'sneak', 'persuade', 'search'];

interface GenreContent {
  cast: Cast;
  tuning: Record<string, number>;
  objective: GameSpec['objective'];
}

/** Per-genre deterministic content: what to fight/build/collect, and every balance number. */
function genreContent(genre: GenreId, t1: Topic, t2: Topic, d: number, r: () => number): GenreContent {
  const crime = t2.tags.includes('crime') || t2.tags.includes('food') || t2.tags.includes('nature') || t2.tags.includes('sport');
  const epic = t2.tags.includes('fantasy') || t2.tags.includes('history');
  const rd = (v: number) => Math.round(v);
  switch (genre) {
    case 'fps': {
      const target = 16 + rd(12 * d);
      return {
        cast: { enemies: enemies(t1, t2, d, 3), boss: boss(t2, d), loot: [t1.loot[0]] },
        tuning: { waveInterval: +(3.2 - 1.4 * d).toFixed(2), spawnPerWave: 2 + rd(2 * d), bossAt: 28 },
        objective: epic
          ? { type: 'defeat_boss', target: 1, timeLimitSec: 75, label: 'Take down the boss' }
          : { type: 'kills', target, timeLimitSec: 75, label: `Eliminate ${target} targets` },
      };
    }
    case 'tps': {
      const target = 16 + rd(10 * d);
      return {
        cast: { enemies: enemies(t1, t2, d, 3), boss: boss(t2, d), loot: [t1.loot[0]] },
        tuning: { enemyFire: +(1.3 - 0.6 * d).toFixed(2), maxEnemies: 5 + rd(3 * d), waveInterval: +(3 - 1.4 * d).toFixed(2) },
        objective: { type: 'kills', target, timeLimitSec: 80, label: `Pin down ${target} enemies from cover` },
      };
    }
    case 'arpg': {
      const packs = 4 + rd(2 * d);
      return {
        cast: { enemies: enemies(t1, t2, d, 3), boss: boss(t2, d), loot: uniqueGlyphs([...t2.loot, ...t1.loot], 3) },
        tuning: { packs, packSize: 3 + rd(3 * d) },
        objective: { type: 'defeat_boss', target: 1, timeLimitSec: 100, label: `Clear ${packs} packs, slay the boss` },
      };
    }
    case 'rpg':
      return {
        cast: { enemies: enemies(t1, t2, d, 3), boss: boss(t2, d), allies: [t2.hero], loot: [{ name: 'Potion', glyph: '🧪' }] },
        tuning: { encounters: 3, hpMult: 3.4, dmgMult: 2.0 },
        objective: { type: 'clear_encounters', target: 3, timeLimitSec: 180, label: 'Win 3 battles' },
      };
    case 'rts':
      return {
        cast: {
          enemies: enemies(t1, t2, d, 3),
          boss: boss(t2, d, `${t2.name} HQ`, t2.stations[0].glyph),
          allies: [t1.hero, t2.hero, { name: `${t1.adj[0]} Titan`, glyph: t1.stations[0].glyph }],
          resource: t1.loot[0],
          stations: stations([t1.stations[0]], d),
        },
        tuning: { enemySpawn: +(3.6 - 1.6 * d).toFixed(2), enemyBaseHp: rd(700 + 800 * d), aiStrength: +(1 + 0.7 * d).toFixed(2) },
        objective: { type: 'destroy_base', target: 1, timeLimitSec: 120, label: `Destroy the ${t2.name} HQ` },
      };
    case 'roguelike': {
      const loot = [t2.loot[0], t1.loot[0]];
      let objective: GameSpec['objective'];
      if (crime) {
        const target = 12 + rd(10 * d);
        objective = { type: 'collect', target, timeLimitSec: 80, label: `Grab ${target} × ${loot[0].name}` };
      } else if (epic) objective = { type: 'defeat_boss', target: 1, timeLimitSec: 90, label: 'Defeat the boss' };
      else objective = { type: 'survive', target: 60, timeLimitSec: 60, label: 'Survive 60 seconds' };
      return {
        cast: { enemies: enemies(t1, t2, d, 3), boss: boss(t2, d), loot },
        tuning: { waveInterval: +(6 - 2.5 * d).toFixed(2), spawnPerWave: 3 + rd(4 * d) },
        objective,
      };
    }
    case 'tycoon':
    case 'simulation': {
      const currency = t2.loot[0];
      const events: EventDef[] = [
        { text: `A ${t1.foes[0].name} leaves behind a stash of ${currency.name}!`, kind: 'bonus', magnitude: 0.25 },
        { text: `${t2.hero.name} backs your ${t1.name.toLowerCase()} venture!`, kind: 'bonus', magnitude: 0.35 },
        { text: `${t2.foes[0].name} raid! Some stock is lost.`, kind: 'penalty', magnitude: 0.15 },
      ];
      const st = stations([t2.stations[0], t1.stations[0], t2.stations[1], t1.stations[1]], d);
      if (genre === 'tycoon') {
        const target = rd((600 + 1400 * d) / 50) * 50;
        return {
          cast: { stations: st, resource: currency, events },
          tuning: { eventInterval: 14 },
          objective: { type: 'reach_money', target, timeLimitSec: 90, label: `Earn ${target} before time runs out` },
        };
      }
      return {
        cast: { stations: st, resource: currency, events },
        tuning: { decay: +(1.1 + 1.3 * d).toFixed(2), eventInterval: 15, buildTarget: 100 },
        objective: { type: 'build', target: 100, timeLimitSec: 90, label: `Complete the ${st[3].name} & keep the colony alive` },
      };
    }
    case 'puzzle': {
      const target = rd((2200 + 2600 * d) / 100) * 100;
      return {
        cast: { loot: uniqueGlyphs([...t1.loot, ...t2.loot, t1.hero, t2.hero, ...t2.foes], 5) },
        tuning: { cols: 7, rows: 8 },
        objective: { type: 'score', target, timeLimitSec: 60, label: `Score ${target} by matching 3+` },
      };
    }
    case 'sandbox': {
      const cells = 10 + rd(6 * d);
      return {
        cast: {
          stations: stations(uniqueGlyphs([t1.stations[0], t2.stations[0], t1.stations[1], t2.stations[1], ...t1.stations, ...t2.stations], 4), d),
          loot: uniqueGlyphs([t2.loot[0], t1.loot[0], ...t2.loot, ...t1.loot], 2),
        },
        tuning: { blueprint: cells, blueprintSeed: Math.floor(r() * 1e9) },
        objective: { type: 'build', target: cells, timeLimitSec: 80, label: `Build the ${t2.noun[0]} blueprint (${cells} blocks)` },
      };
    }
    case 'battlegrounds':
      return {
        cast: { enemies: enemies(t1, t2, d, 3), loot: [{ name: 'Supply Drop', glyph: '📦' }, t1.loot[0]] },
        tuning: { bots: 9 + rd(4 * d), crates: 8, botAccuracy: +(0.6 + 0.35 * d).toFixed(2) },
        objective: { type: 'last_standing', target: 1, timeLimitSec: 100, label: 'Be the last one standing' },
      };
    case 'sport': {
      const target = 3 + rd(2 * d);
      const ball = [t1, t2].some((t) => t.id === 'soccer') ? { name: 'Ball', glyph: '⚽' } : t1.loot[0];
      return {
        cast: { enemies: enemies(t1, t2, d, 2), loot: [ball], resource: { name: 'Trophy', glyph: '🏆' } },
        tuning: { shots: 6, wallSpeed: rd(60 + 110 * d), keeperSpeed: rd(280 + 260 * d) },
        objective: { type: 'goals', target, timeLimitSec: 75, label: `Score ${target} goals` },
      };
    }
    case 'dnd': {
      // SRD 5.1 templates re-skinned by our topics; tiers scale with difficulty
      const foes = enemies(t1, t2, d, 3);
      const bs = boss(t2, d);
      const loot = [t2.loot[0], t1.loot[0]];
      const pickT = (arr: string[]) => Math.floor(r() * arr.length);
      const rooms: RoomDef[] = Array.from({ length: 5 }, (_, i) => {
        const last = i === 4;
        const foe = last ? bs : foes[i % 3];
        const favours = last ? 'fight' : i === 0 ? 'search' : APPROACHES[Math.floor(r() * 4)];
        const text =
          favours === 'fight' ? `A ${foe.name} blocks the way, guarding the ${loot[0].name}.`
          : favours === 'sneak' ? `Something sleeps here. A ${foe.name}… tread softly.`
          : favours === 'persuade' ? `A ${foe.name} eyes you warily. Maybe words will work.`
          : `Dust and silence. Something glints: a hidden ${loot[i % 2].name}?`;
        return {
          title: last ? `Lair of the ${bs.name}` : `${pick(r, t2.adj)} ${pick(r, t2.noun)}`,
          text,
          glyph: favours === 'search' ? loot[i % 2].glyph : foe.glyph,
          dc: 10 + rd(4 * d) + Math.floor(i / 2),
          favours,
        };
      });
      return {
        cast: { rooms, enemies: foes, boss: bs, loot },
        tuning: {
          dungeonSeed: Math.floor(r() * 2 ** 31),
          minion: pickT(MINIONS),
          soldier: pickT(SOLDIERS),
          boss: d > 0.6 ? 1 + pickT(BOSSES.slice(1)) : 0, // ogre (CR2) for gentler runs, CR3 otherwise
          trapDc: 11 + rd(3 * d),
          trapDamage: 0, // dice from trapDice
        },
        objective: { type: 'defeat_boss', target: 1, timeLimitSec: 600, label: `Delve the dungeon, slay the ${bs.name}` },
      };
    }
  }
}

export function buildSpec(input: GenerateInput): GameSpec {
  const seed = hash32(`${input.playerSeed}:${input.seq}`);
  const r = rng(seed);
  const cand = chooseCandidate(input, r);
  const { genre, era, syn } = cand;
  const [t1, t2] = orderTopics(genre, cand.t1, cand.t2);

  const meanXHat = input.player.xHat.reduce((a, b) => a + b, 0) / Math.max(1, input.player.xHat.length);
  const power = clamp((meanXHat - X_HAT_0) / 3, 0, 1);
  const difficulty = +clamp(0.2 + 0.45 * power + 0.25 * r(), 0.1, 0.95).toFixed(3);

  const hero = t1.hero;
  const titles = [
    `${pick(r, t1.adj)} ${pick(r, t2.noun)}`,
    `${t1.name}: ${pick(r, t2.adj)} ${pick(r, t2.noun)}`,
    `The ${pick(r, t1.noun)} ${pick(r, t2.noun)}`,
    `${pick(r, t2.adj)} ${pick(r, t1.noun)}`,
  ];
  const title = pick(r, titles);
  const eraWord = era === 'past' ? 'retro' : era === 'future' ? 'futuristic' : 'modern';
  const pitch = `${hero.name} meets ${t2.name.toLowerCase()} in a ${eraWord} ${GENRE_META[genre].name} micro-game.`;
  const bg = mix(mix(t1.color, t2.color, 0.5), ERA_TINT[era], 0.82);
  const content = genreContent(genre, t1, t2, difficulty, r);

  const spec: GameSpec = {
    specVersion: SPEC_VERSION,
    id: '',
    seq: input.seq,
    seed,
    genre,
    topics: [t1.id, t2.id],
    era,
    title,
    pitch,
    narrative: {
      intro: `${hero.name} has one shot at the ${pick(r, t2.noun).toLowerCase()}.`,
      win: `Legendary! The ${t1.name.toLowerCase()} pulled it off.`,
      lose: `Not this time — the ${t2.name.toLowerCase()} won.`,
    },
    theme: { bg, fg: '#f4f1ea', accent: t1.color, accent2: t2.color },
    hero,
    objective: content.objective,
    difficulty,
    synergy: { ...syn, score: +syn.score.toFixed(2) },
    cast: content.cast,
    tuning: content.tuning,
    mods: themeMods(genre, t1, t2),
    rewards: { xp: Math.round(40 + 60 * difficulty + 0.4 * syn.score), trains: { ...GENRE_META[genre].trains } },
    source: 'deterministic',
  };
  spec.id = hash32(JSON.stringify({ ...spec, id: '' })).toString(16).padStart(8, '0');
  return spec;
}

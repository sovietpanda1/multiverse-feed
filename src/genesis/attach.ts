// Spec (Z: genre × topics × era, difficulty) → Genesis search → spec.genome + spec.genesis.
import { GENRE_INDEX } from '../genres/params';
import type { GameSpec } from '../z/schema';
import { DEFAULT_BUDGET, decodeGenome, type Budget, type Genesis, type SearchReport } from './engine';
import { archNames, objectiveText } from './sim';
import type { ObjectiveType } from '../z/schema';

const OBJECTIVE: Record<string, ObjectiveType> = {
  score: 'score', kill: 'kills', survive: 'survive', resource: 'reach_money', destroy: 'defeat_boss', last_standing: 'last_standing', build: 'build',
};

/** `prefs` = the player's preference model (src/genesis/prefs.ts) — null keeps the search unsteered */
export function attachGenesis(g: Genesis, spec: GameSpec, budget: Budget = DEFAULT_BUDGET, prefs: ArrayLike<number> | null = null): SearchReport {
  g.setPrefs(prefs);
  const { genome, report } = g.generate(GENRE_INDEX[spec.genre], spec.seed, spec.difficulty, budget);
  const best = report.candidates[report.best];
  spec.genome = genome.map((v) => Math.fround(v));
  spec.genesis = {
    engine: 'genesis-wasm',
    ms: +report.ms.toFixed(1),
    evaluated: report.candidates.length,
    generations: report.generations,
    kticks: report.kticks,
    fitness: +best.fitness.toFixed(3),
    valid: best.valid,
    winSkilled: best.winSkilled,
    winNovice: best.winNovice,
    winIdle: best.winIdle,
    duration: +best.duration.toFixed(3),
    tension: +best.tension.toFixed(3),
    pref: +best.pref.toFixed(3),
    ...(prefs ? { prefs: Array.from(prefs, (v) => Math.fround(v)) } : {}),
    ...(budget !== DEFAULT_BUDGET ? { budget: { ...budget } } : {}),
    lineage: report.candidates.map((c) => [c.id, c.parent, c.gen, Math.round(c.fitness * 1000), c.valid ? 1 : 0]),
  };
  // the objective shown in the feed is the generated game's, not the template's
  const view = decodeGenome(genome);
  spec.objective = { type: OBJECTIVE[view.win], target: Math.max(1, Math.round(view.winN)), timeLimitSec: Math.round(view.time), label: objectiveText(view, archNames(spec, view)) };
  return report;
}

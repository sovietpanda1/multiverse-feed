// Every real-time / live genre sim (D&D co-op has its own turn-based sim in sim/dndcoop.ts).
import type { GenreId } from '../genres/params';
import type { RtSim } from './core';
import { arpgSim, battlegroundsSim, fpsSim, roguelikeSim, tpsSim } from './sims/action';
import { puzzleSim, rpgSim } from './sims/board';
import { rtsSim, sandboxSim, simulationSim, sportSim, tycoonSim } from './sims/world';

export const RT_SIMS: Partial<Record<GenreId, RtSim>> = {
  roguelike: roguelikeSim,
  arpg: arpgSim,
  battlegrounds: battlegroundsSim,
  fps: fpsSim,
  tps: tpsSim,
  sport: sportSim,
  rts: rtsSim,
  tycoon: tycoonSim,
  simulation: simulationSim,
  sandbox: sandboxSim,
  puzzle: puzzleSim,
  rpg: rpgSim,
};

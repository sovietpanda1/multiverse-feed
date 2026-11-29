// ============================================================================
// Genesis — JS binding of the Rust/WASM game-generation engine (genesis/).
//   generate()  genre prior → bot playtests → evolution → best genome + full search trace
//   Game        the Rust VM running a genome (live play, server rooms, lab preview)
// Same bytes everywhere: Z-worker, main thread, Node game server, tests, lab.
// ============================================================================
import { GENESIS_B64 } from '../generated/genesis-wasm';

/** codes shared with genesis/src/genome.rs */
export const LAYOUTS = ['arena', 'scatter', 'rooms', 'field', 'lanes'] as const;
export const CAMERAS = ['topdown', 'third', 'first', 'overview'] as const;
export const MODES = ['coop', 'ffa', 'teams'] as const;
export const ROLES = ['foe', 'boss', 'pickup', 'resource', 'structure', 'ally', 'hazard', 'ball', 'goal', 'lair', 'crate', 'target'] as const;
export const BEHAVS = ['chase', 'wander', 'flee', 'static', 'shooter', 'patrol', 'guard'] as const;
export const PLACES = ['edge', 'random', 'center', 'far', 'near'] as const;
export const ABILITIES = ['shoot', 'melee', 'nova', 'dash', 'heal', 'build', 'kick', 'summon', 'harvest', 'undo'] as const;
export const TRIGGERS = ['auto', 'a1', 'a2'] as const;
export const WHENS = ['touch', 'kill', 'every', 'hold', 'ball_in', 'lost', 'deliver', 'chain'] as const;
export const THENS = ['score', 'res', 'hurt', 'heal', 'spawn', 'haste', 'win', 'lose', 'consume', 'upgrade', 'claim', 'carry'] as const;
export const WINS = ['score', 'kill', 'survive', 'resource', 'destroy', 'last_standing', 'build', 'solve'] as const;
export const LOOKS = [
  'fighter', 'rogue', 'wizard', 'cleric', 'skel_minion', 'skel_warrior', 'skel_rogue', 'skel_mage',
  'bolt', 'arrow', 'potion', 'crate', 'chest', 'ball', 'barrel', 'column', 'block', 'building', 'gem',
] as const;
export const KINDS = ['avatar', 'mob', 'proj', 'pickup', 'prop', 'unit', 'building', 'ball'] as const;

/** preference-model features (genesis/src/pref.rs, same order) */
export const FEATURES: string[] = [
  ...ABILITIES.map((x) => `ability:${x}`), ...ROLES.map((x) => `entity:${x}`), ...BEHAVS.map((x) => `behaviour:${x}`),
  ...WHENS.map((x) => `when:${x}`), ...THENS.map((x) => `then:${x}`), ...WINS.map((x) => `win:${x}`), ...MODES.map((x) => `mode:${x}`),
  ...CAMERAS.map((x) => `camera:${x}`), ...LAYOUTS.map((x) => `map:${x}`), 'd20 dice', 'closing zone', 'debt loses', 'grid puzzle',
];
export const NF = FEATURES.length; // 73
/** weights[NF] · counts[NF] · bias · sessions */
export const PREF_FLOATS = 2 * NF + 2;
export const PREF_BIAS = 2 * NF;
export const PREF_SESSIONS = 2 * NF + 1;

export const GENOME_FLOATS = 200;
const HDR = 32;
const AB_OFF = HDR;
const ARCH_OFF = AB_OFF + 3 * 6;
const RULE_OFF = ARCH_OFF + 6 * 15;
export const ENT_STRIDE = 16;
export const PLAYER_STRIDE = 14;
const REPORT_HDR = 8;
const CAND_STRIDE = 15;
const MAX_CANDS = 64;

export interface AbilityGene { kind: (typeof ABILITIES)[number]; trig: (typeof TRIGGERS)[number]; cd: number; power: number; range: number; cost: number }
export interface ArchGene {
  role: (typeof ROLES)[number]; behav: (typeof BEHAVS)[number]; look: (typeof LOOKS)[number]; place: (typeof PLACES)[number];
  hp: number; speed: number; dmg: number; radius: number; value: number; init: number; every: number; per: number; growth: number; cap: number; fireCd: number;
}
export interface RuleGene { when: (typeof WHENS)[number]; a: number; then: (typeof THENS)[number]; b: number; n: number; t: number }
export interface GenomeView {
  genre: number; layout: (typeof LAYOUTS)[number]; w: number; h: number; density: number; camera: (typeof CAMERAS)[number];
  mode: (typeof MODES)[number]; seats: number; hp: number; speed: number; look: number;
  abilities: AbilityGene[]; archs: ArchGene[]; rules: RuleGene[];
  nRes: number; resStart: number; win: (typeof WINS)[number]; winA: number; winN: number; time: number; respawn: number;
  difficulty: number; zone: number; dice: boolean; loseOnDebt: boolean; id: number; parent: number;
  /** grid puzzle: one cell per step, crates are pushed, the level is generated from the genome */
  grid: boolean;
}

const pick = <T extends readonly string[]>(xs: T, v: number): T[number] => xs[Math.max(0, Math.min(xs.length - 1, Math.round(v)))];

/** decode the flat genome (pure — no engine needed) */
export function decodeGenome(v: ArrayLike<number>): GenomeView {
  const nAb = v[13];
  const nArch = v[14];
  const nRule = v[15];
  const abilities: AbilityGene[] = [];
  for (let i = 0; i < nAb; i++) {
    const o = AB_OFF + i * 6;
    abilities.push({ kind: pick(ABILITIES, v[o]), trig: pick(TRIGGERS, v[o + 1]), cd: v[o + 2], power: v[o + 3], range: v[o + 4], cost: v[o + 5] });
  }
  const archs: ArchGene[] = [];
  for (let i = 0; i < nArch; i++) {
    const o = ARCH_OFF + i * 15;
    archs.push({
      role: pick(ROLES, v[o]), behav: pick(BEHAVS, v[o + 1]), look: pick(LOOKS, v[o + 2]), place: pick(PLACES, v[o + 3]),
      hp: v[o + 4], speed: v[o + 5], dmg: v[o + 6], radius: v[o + 7], value: v[o + 8], init: v[o + 9], every: v[o + 10],
      per: v[o + 11], growth: v[o + 12], cap: v[o + 13], fireCd: v[o + 14],
    });
  }
  const rules: RuleGene[] = [];
  for (let i = 0; i < nRule; i++) {
    const o = RULE_OFF + i * 6;
    rules.push({ when: pick(WHENS, v[o]), a: v[o + 1], then: pick(THENS, v[o + 2]), b: v[o + 3], n: v[o + 4], t: v[o + 5] });
  }
  return {
    genre: v[2], layout: pick(LAYOUTS, v[3]), w: v[4], h: v[5], density: v[6], camera: pick(CAMERAS, v[7]), mode: pick(MODES, v[8]),
    seats: v[9], hp: v[10], speed: v[11], look: v[12], abilities, archs, rules, nRes: v[16], resStart: v[17], win: pick(WINS, v[18]),
    winA: v[19], winN: v[20], time: v[21], respawn: v[22], difficulty: v[23], zone: v[24], dice: v[25] === 1, loseOnDebt: v[26] === 1,
    id: (v[27] & 0xffff) | ((v[28] & 0xffff) << 16), parent: (v[29] & 0xffff) | ((v[30] & 0xffff) << 16),
    grid: v[31] === 1,
  };
}

export interface CandidateReport {
  id: number; parent: number; gen: number; fitness: number; winSkilled: number; winNovice: number; winIdle: number;
  duration: number; tension: number; density: number; gap: number; valid: boolean; genome: number[];
  /** predicted player engagement from the preference model (0 = untrained) */
  pref: number;
}
export interface SearchReport {
  candidates: CandidateReport[];
  best: number;
  kticks: number;
  generations: number;
  ms: number;
}

/** the X → Y multipliers the VM applies to a human seat */
export interface SeatMul { hp: number; dmg: number; speed: number; rate: number; crit: number; armor: number; res: number; reach: number }

interface Exports {
  memory: WebAssembly.Memory;
  genesis_version(): number;
  io_genome(): number;
  io_params(): number;
  io_ents(): number;
  io_players(): number;
  io_hud(): number;
  io_events(): number;
  io_map(): number;
  io_report(): number;
  generate(genre: number, seed: number, difficulty: number, pop: number, gens: number, kids: number): number;
  game_new(seed: number, humans: number): number;
  game_free(h: number): void;
  game_join(h: number): number;
  game_leave(h: number, p: number): void;
  game_input(h: number, p: number, mx: number, my: number, a1: number, a2: number, aim: number, hasAim: number): void;
  game_tick(h: number, dt: number): number;
  game_export(h: number, viewer: number): number;
  game_map(h: number): number;
  playtest(seed: number, agent: number): number;
  mutate_genome(seed: number): number;
  io_prefs(): number;
  io_features(): number;
  pref_len(): number;
  pref_predict(): number;
  pref_update(reward: number): number;
}

export interface Budget {
  pop: number;
  gens: number;
  kids: number;
}
export const DEFAULT_BUDGET: Budget = { pop: 8, gens: 2, kids: 6 };
/** the first game while the player is waiting: ~3× cheaper search, same validity rules */
export const FAST_BUDGET: Budget = { pop: 5, gens: 1, kids: 3 };
/** the only budgets a spec may claim (the server regenerates with it — no arbitrary CPU requests) */
export const BUDGETS = [DEFAULT_BUDGET, FAST_BUDGET];
export const budgetOk = (b: Budget | undefined) => !b || BUDGETS.some((x) => x.pop === b.pop && x.gens === b.gens && x.kids === b.kids);

export class Genesis {
  private constructor(private readonly x: Exports) {}

  static async load(): Promise<Genesis> {
    const bin = typeof atob === 'function' ? Uint8Array.from(atob(GENESIS_B64), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(GENESIS_B64, 'base64'));
    const { instance } = await WebAssembly.instantiate(bin as Uint8Array<ArrayBuffer>, {});
    const g = new Genesis(instance.exports as unknown as Exports);
    if (g.x.genesis_version() !== 1) throw new Error('genesis ABI mismatch');
    if (g.x.pref_len() !== NF) throw new Error(`genesis: preference features ${g.x.pref_len()} ≠ ${NF}`);
    return g;
  }

  get version(): number {
    return this.x.genesis_version();
  }
  get bytes(): number {
    return this.x.memory.buffer.byteLength;
  }
  private f32(ptr: number, len: number): Float32Array {
    return new Float32Array(this.x.memory.buffer, ptr, len);
  }

  setGenome(genome: ArrayLike<number>): void {
    this.f32(this.x.io_genome(), GENOME_FLOATS).set(Array.from(genome).slice(0, GENOME_FLOATS));
  }
  getGenome(): number[] {
    return Array.from(this.f32(this.x.io_genome(), GENOME_FLOATS));
  }

  // ---------------------------------------------------------------- preference model (pref.rs)
  /** the model the next generate() is steered by (empty / zeros = unsteered) */
  setPrefs(p: ArrayLike<number> | null): void {
    const io = this.f32(this.x.io_prefs(), PREF_FLOATS);
    io.fill(0);
    if (p) io.set(Array.from(p).slice(0, PREF_FLOATS));
  }
  getPrefs(): number[] {
    return Array.from(this.f32(this.x.io_prefs(), PREF_FLOATS));
  }
  /** predicted engagement of a genome under a model */
  predict(genome: ArrayLike<number>, p: ArrayLike<number>): number {
    this.setPrefs(p);
    this.setGenome(genome);
    return this.x.pref_predict();
  }
  /** binary mechanic features of a genome */
  features(genome: ArrayLike<number>): number[] {
    this.setGenome(genome);
    this.x.pref_predict();
    return Array.from(this.f32(this.x.io_features(), NF));
  }
  /** one session of feedback → the updated model (and the prediction made before learning) */
  learn(genome: ArrayLike<number>, reward: number, p: ArrayLike<number>): { prefs: number[]; pred: number } {
    this.setPrefs(p);
    this.setGenome(genome);
    const pred = this.x.pref_update(reward);
    return { prefs: this.getPrefs(), pred };
  }

  /** run the evolutionary search for one game */
  generate(genre: number, seed: number, difficulty: number, budget = DEFAULT_BUDGET): { genome: number[]; report: SearchReport } {
    const t0 = performance.now();
    const n = this.x.generate(genre, seed >>> 0, difficulty, budget.pop, budget.gens, budget.kids);
    const ms = performance.now() - t0;
    const r = this.f32(this.x.io_report(), REPORT_HDR + MAX_CANDS * CAND_STRIDE + MAX_CANDS * GENOME_FLOATS);
    const candidates: CandidateReport[] = [];
    for (let i = 0; i < n; i++) {
      const o = REPORT_HDR + i * CAND_STRIDE;
      const go = REPORT_HDR + MAX_CANDS * CAND_STRIDE + i * GENOME_FLOATS;
      candidates.push({
        id: r[o] | (r[o + 1] << 16), parent: r[o + 2] | (r[o + 3] << 16), gen: r[o + 4], fitness: r[o + 5], winSkilled: r[o + 6], winNovice: r[o + 7],
        winIdle: r[o + 8], duration: r[o + 9], tension: r[o + 10], density: r[o + 11], gap: r[o + 12], valid: r[o + 13] === 1, pref: r[o + 14],
        genome: Array.from(r.subarray(go, go + GENOME_FLOATS)),
      });
    }
    return { genome: this.getGenome(), report: { candidates, best: r[1], kticks: r[2], generations: r[3], ms } };
  }

  /** one headless playtest of a genome (lab) */
  playtest(genome: ArrayLike<number>, seed: number, agent: 1 | 2 | 3): { won: boolean; t: number; progress: number; minHp: number; density: number; ticks: number } {
    this.setGenome(genome);
    const ticks = this.x.playtest(seed >>> 0, agent);
    const h = this.f32(this.x.io_hud(), 32);
    return { won: h[24] === 1, t: h[25], progress: h[26], minHp: h[27], density: h[28], ticks };
  }

  mutate(genome: ArrayLike<number>, seed: number): number[] {
    this.setGenome(genome);
    this.x.mutate_genome(seed >>> 0);
    return this.getGenome();
  }

  newGame(genome: ArrayLike<number>, seed: number, humans: SeatMul[]): GenesisGame {
    this.setGenome(genome);
    const p = this.f32(this.x.io_params(), 32);
    p.fill(0);
    humans.slice(0, 4).forEach((m, i) => p.set([m.hp, m.dmg, m.speed, m.rate, m.crit, m.armor, m.res, m.reach], i * 8));
    const h = this.x.game_new(seed >>> 0, humans.length);
    if (!h) throw new Error('genesis: invalid genome');
    return new GenesisGame(this.x, h, decodeGenome(genome));
  }
}

export interface GameFrame {
  n: number;
  ents: Float32Array; // ENT_STRIDE per entity: id kind look team owner x y yaw r hp maxhp scale level arch alive speed
  players: Float32Array; // PLAYER_STRIDE: ent team bank bot score out deadT bankScore bankRes0 kills cd0 cd1 carriedArch chain
  hud: Float32Array; // [29] optimal pushes, [30] optimal steps (grid) · t time over winner progress score res0 res1 res2 kills built zoneR nPlayers nBanks bank w h wave cd2 nEvents hits kills picks rules
  events: Float32Array; // 5 per event
}

export class GenesisGame {
  constructor(private readonly x: Exports, readonly handle: number, readonly genome: GenomeView) {}
  join(m?: SeatMul): number {
    const p = new Float32Array(this.x.memory.buffer, this.x.io_params(), 8);
    if (m) p.set([m.hp, m.dmg, m.speed, m.rate, m.crit, m.armor, m.res, m.reach]);
    else p.fill(0);
    return this.x.game_join(this.handle);
  }
  leave(p: number): void {
    this.x.game_leave(this.handle, p);
  }
  input(p: number, mx: number, my: number, a1: boolean, a2: boolean, aim?: number): void {
    this.x.game_input(this.handle, p, mx, my, a1 ? 1 : 0, a2 ? 1 : 0, aim ?? 0, aim === undefined ? 0 : 1);
  }
  tick(dt: number): boolean {
    return this.x.game_tick(this.handle, dt) === 1;
  }
  /** views are only valid until the next call into the engine — copy what you keep */
  frame(viewer = 0): GameFrame {
    const n = this.x.game_export(this.handle, viewer);
    const buf = this.x.memory.buffer;
    const hud = new Float32Array(buf, this.x.io_hud(), 32);
    return {
      n,
      ents: new Float32Array(buf, this.x.io_ents(), n * ENT_STRIDE),
      players: new Float32Array(buf, this.x.io_players(), Math.round(hud[12]) * PLAYER_STRIDE),
      hud,
      events: new Float32Array(buf, this.x.io_events(), Math.round(hud[19]) * 5),
    };
  }
  map(): Uint8Array {
    const n = this.x.game_map(this.handle);
    return new Uint8Array(this.x.memory.buffer, this.x.io_map(), n).slice();
  }
  free(): void {
    this.x.game_free(this.handle);
  }
}

// ---------------------------------------------------------------- shared instance
let shared: Promise<Genesis> | null = null;
let ready: Genesis | null = null;
export function loadGenesis(): Promise<Genesis> {
  shared ??= Genesis.load().then((g) => (ready = g));
  return shared;
}
/** the loaded engine (after loadGenesis() resolved) */
export function genesisSync(): Genesis | null {
  return ready;
}

/** human-readable genome (lab + spec pitch) */
export function describeGenome(g: GenomeView, names: string[] = []): string[] {
  const nm = (i: number) => names[i] ?? `${g.archs[i]?.role ?? '?'}#${i}`;
  const out: string[] = [];
  out.push(`${g.mode.toUpperCase()} · ${g.seats} seat${g.seats > 1 ? 's' : ''} · ${g.camera} camera · ${g.grid ? 'GRID PUZZLE' : `${g.layout} map`} ${g.w}×${g.h} · ${Math.round(g.time)}s`);
  const winTxt: Record<string, string> = {
    score: `reach ${g.winN} score`, kill: `defeat ${g.winN} × ${nm(g.winA)}`, survive: `survive ${Math.round(g.winN)}s`,
    resource: `bank ${g.winN} resources`, destroy: `destroy ${nm(g.winA)}`, last_standing: 'be the last one standing', build: `build ${g.winN} structures`,
    solve: 'push every crate onto a target (the level is generated and solver-verified)',
  };
  out.push(`WIN: ${winTxt[g.win]}${g.loseOnDebt ? ' · LOSE if resources < 0' : ''}${g.zone ? ` · zone closes in ${Math.round(g.zone)}s` : ''}${g.dice ? ' · d20 rolls' : ''}`);
  for (const a of g.abilities) out.push(`ABILITY ${a.trig.toUpperCase()}: ${a.kind}${a.power ? ` ${a.power.toFixed(0)}` : ''} · cd ${a.cd.toFixed(2)}s${a.cost ? ` · cost ${a.cost}` : ''}`);
  g.archs.forEach((a, i) =>
    out.push(`ARCH ${nm(i)}: ${a.role}/${a.behav} hp ${a.hp.toFixed(0)}${a.dmg ? ` dmg ${a.dmg.toFixed(0)}` : ''} · ${a.init ? `${a.init.toFixed(0)} at start` : ''}${a.every ? ` +${a.per.toFixed(1)} every ${a.every.toFixed(1)}s` : ''} @${a.place}`),
  );
  for (const r of g.rules) {
    const owned = r.a < g.archs.length && (g.archs[r.a].role === 'structure' || g.archs[r.a].role === 'goal');
    const cond =
      r.when === 'every' ? `every ${r.t.toFixed(1)}s${owned ? ` per owned ${nm(r.a)}` : ''}`
      : r.when === 'hold' ? `hold ${nm(r.a)} ${r.t.toFixed(1)}s`
      : r.when === 'deliver' ? `deliver ${r.t >= 255 ? 'anything' : nm(r.t)} to ${nm(r.a)}`
      : r.when === 'chain' ? `combo ${nm(r.a)} (again within ${r.t.toFixed(1)}s)`
      : `${r.when} ${nm(r.a)}`;
    const eff =
      r.then === 'spawn' ? `spawn ${r.n} ${nm(r.b)}`
      : r.then === 'res' ? `resource ${r.n > 0 ? '+' : ''}${r.n}`
      : r.then === 'carry' ? 'pick it up'
      : r.then === 'claim' ? 'it becomes yours'
      : r.when === 'chain' ? `score +${r.n} × chain`
      : `${r.then}${r.n ? ` ${r.n}` : ''}`;
    out.push(`RULE: ${cond} → ${eff}`);
  }
  return out;
}

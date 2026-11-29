// ============================================================================
// Architecture Lab — the real pipeline, observable. Nothing here is a mock:
//   X     sliders → bus.writeX → Rust SIMD kernel prepare_x / compute_d (on the bus memory)
//   Y     compileBlocks(spec) → kernel.project → y_k → Genesis seat channels
//   Z     the synergy scorer over all 5,304 candidates + buildSpec (the worker's code)
//   G     Genesis (Rust/WASM): evolutionary search, playtests, mutation
//   VM    the Genesis VM running the selected genome
//   BUS   a real WasmBus + the real Z-worker prefetching 4 slots (genomes included)
// The lab uses the bus's ECS region as kernel scratch (it never creates an ECS world).
// ============================================================================
import './lab.css';
import { WasmBus } from '../bus/bus';
import { jsKernel, loadWasmKernel, simdSupported, type Kernel } from '../bus/kernel';
import { ADDR, BLOCK, BLOCK_FLOATS, SLOT_COUNT, SlotState } from '../bus/layout';
import { N_STATS, NP, STATS, STAT_LABELS, baseStats, statsToArray, type StatVector } from '../core/stats';
import { attachGenesis } from '../genesis/attach';
import { seatMul } from '../genesis/channels';
import { ENT_STRIDE, KINDS, decodeGenome, describeGenome, loadGenesis, type Genesis, type GenesisGame, type SearchReport } from '../genesis/engine';
import { archNames, objectiveText } from '../genesis/sim';
import { FEATURES, PREF_FLOATS, PREF_BIAS, PREF_SESSIONS } from '../genesis/engine';
import { sessionReward, topFeatures } from '../genesis/prefs';
import { GENRES, GENRE_META, paramsFor, type GenreId } from '../genres/params';
import type { WorkerIn, WorkerOut } from '../workers/protocol';
import { compileBlocks } from '../z/compiler';
import { buildSpec } from '../z/generator';
import { defaultLlmConfig } from '../z/llm';
import { hash32 } from '../z/rng';
import type { GameSpec } from '../z/schema';
import { makeScorer } from '../z/synergy';
import { ERAS, TOPICS, TOPIC_BY_ID } from '../z/topics';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const kv = (rows: [string, string][]) => rows.map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join('');

// ---------------------------------------------------------------- pipeline strip
const NODES = [
  { id: 'x', k: 'X', t: 'Player vector', c: 'var(--x)' },
  { id: 'kernel', k: 'Rust SIMD', t: 'Kernel D(x), B⊙D', c: 'var(--x)' },
  { id: 'y', k: 'Y', t: 'Local params y_k', c: 'var(--y)' },
  { id: 'z', k: 'Z-worker', t: 'Synergy search', c: 'var(--z)' },
  { id: 'genesis', k: 'Rust/WASM', t: 'Genesis evolve', c: 'var(--g)' },
  { id: 'ring', k: 'Shared bus', t: 'Ring 4 slots', c: 'var(--r)' },
  { id: 'vm', k: 'Rust/WASM', t: 'Genesis VM', c: 'var(--vm)' },
] as const;
type NodeId = (typeof NODES)[number]['id'];
function buildPipeline(): void {
  $('pipeline').innerHTML = NODES.map(
    (n, i) => `${i ? '<div class="arrow">▶</div>' : ''}<div class="node" id="n-${n.id}" style="--c:${n.c}"><div class="k">${n.k}</div><div class="t">${n.t}</div><div class="v" id="nv-${n.id}">…</div></div>`,
  ).join('');
}
const pulseTimers = new Map<string, number>();
function pulse(id: NodeId, value?: string): void {
  const el = $(`n-${id}`);
  if (value !== undefined) $(`nv-${id}`).textContent = value;
  el.classList.add('pulse');
  clearTimeout(pulseTimers.get(id));
  pulseTimers.set(id, window.setTimeout(() => el.classList.remove('pulse'), 450));
}

// ---------------------------------------------------------------- state
let bus: WasmBus;
let kernel: Kernel;
let G: Genesis;
let worker: Worker;
const stats: StatVector = baseStats();
let specSeq = 0;
let spec: GameSpec;
let report: SearchReport | null = null;
let selected = -1; // candidate index in report
let genome: number[] | null = null;
/** the lab's own taste model (starts empty; "Load my feed profile" copies the real one) */
let taste: number[] = new Array(PREF_FLOATS).fill(0);
const playerSeed = hash32('architecture-lab');
const SCRATCH_BLOCKS = ADDR.ECS;
const SCRATCH_OUT = ADDR.ECS + 0x8000;

// ================================================================ X
function buildSliders(): void {
  $('x-sliders').innerHTML = STATS.map(
    (s) => `<label for="sl-${s}">${STAT_LABELS[s]}</label><input type="range" id="sl-${s}" min="0" max="100" step="1" />
      <span class="n" id="sv-${s}"></span><div class="hatbar"><i id="sh-${s}"></i></div>`,
  ).join('');
  for (const s of STATS) {
    const el = $<HTMLInputElement>(`sl-${s}`);
    el.value = String(toSlider(stats[s]));
    el.addEventListener('input', () => {
      stats[s] = fromSlider(Number(el.value));
      onX();
    });
  }
}
// log-scale slider: 0 … 2000
const toSlider = (v: number) => Math.round((Math.log1p(v) / Math.log1p(2000)) * 100);
const fromSlider = (t: number) => Math.round(Math.expm1((t / 100) * Math.log1p(2000)));

function onX(): void {
  const t0 = performance.now();
  bus.writeX(statsToArray(stats), kernel);
  const ms = performance.now() - t0;
  for (const s of STATS) {
    $(`sv-${s}`).textContent = String(stats[s]);
    $(`sh-${s}`).style.width = `${Math.min(100, (bus.xHat[STATS.indexOf(s)] / 7.6) * 100)}%`;
  }
  drawD();
  pulse('x', `Σs ${STATS.reduce((a, s) => a + stats[s], 0)}`);
  pulse('kernel', `x̂+D ${(ms * 1000).toFixed(0)} µs`);
  $('x-meta').textContent = `X_VERSION ${Atomics.load(bus.ctrl, 4)}`;
  project();
  renderZ();
  worker?.postMessage({ type: 'player', player: { xHat: Array.from(bus.xHat.subarray(0, N_STATS)), recent: [] } } satisfies WorkerIn);
}

function drawD(): void {
  const c = $<HTMLCanvasElement>('d-heat');
  const g = c.getContext('2d')!;
  const n = N_STATS;
  const cell = c.width / n;
  let max = 1e-6;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) max = Math.max(max, Math.abs(bus.d[i * NP + j]));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const v = bus.d[i * NP + j] / max;
      g.fillStyle = v >= 0 ? `rgba(106,168,255,${Math.abs(v)})` : `rgba(255,122,144,${Math.abs(v)})`;
      g.clearRect(j * cell, i * cell, cell, cell);
      g.fillRect(j * cell + 0.5, i * cell + 0.5, cell - 1, cell - 1);
    }
  g.fillStyle = '#ffffff55';
  g.font = '9px system-ui';
  STATS.forEach((s, i) => g.fillText(STAT_LABELS[s].slice(0, 3), i * cell + 2, 10));
  if (max < 1e-4) {
    g.fillStyle = '#9aa0ad';
    g.font = '12px system-ui';
    g.textAlign = 'center';
    g.fillText('all stats equal → D(x) = 0', c.width / 2, c.height / 2 - 6);
    g.fillText('move a slider to shape the build', c.width / 2, c.height / 2 + 12);
    g.textAlign = 'left';
  }
}

// ================================================================ Y
function project(): void {
  const genre = spec.genre;
  const defs = paramsFor(genre);
  const blocks = compileBlocks(spec);
  bus.f32.set(blocks, SCRATCH_BLOCKS >> 2);
  const K = defs.length;
  // time the WASM kernel over many runs (one run is below timer resolution)
  const N = 2000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) kernel.project(SCRATCH_BLOCKS, K, ADDR.X_HAT, ADDR.D, SCRATCH_OUT);
  const us = ((performance.now() - t0) / N) * 1000;
  const y = bus.f32.subarray(SCRATCH_OUT >> 2, (SCRATCH_OUT >> 2) + K);
  const p: Record<string, number> = {};
  $('y-list').innerHTML = defs
    .map((d, k) => {
      p[d.key] = y[k];
      const lo = Math.min(d.lo, d.hi);
      const hi = Math.max(d.lo, d.hi);
      const t = (y[k] - lo) / (hi - lo || 1);
      const s0 = d.lo + (d.hi - d.lo) * d.start;
      const t0 = (s0 - lo) / (hi - lo || 1);
      return `<div class="bar"><span class="lbl" title="${esc(d.key)}">${esc(d.label)}</span><div class="track"><i style="width:${(t * 100).toFixed(1)}%"></i><b style="left:${(t0 * 100).toFixed(1)}%" title="fresh player"></b></div><span class="n">${fmt(y[k], d.integer ? 0 : 2)}</span></div>`;
    })
    .join('');
  const m = seatMul(defs, p);
  $('y-chan').innerHTML = (Object.keys(m) as (keyof typeof m)[])
    .map((k) => `<span class="chip ${k === 'crit' || k === 'armor' ? '' : m[k] > 1.001 ? 'on' : m[k] < 0.999 ? 'off' : ''}">${k} ${k === 'crit' || k === 'armor' ? `${(m[k] * 100).toFixed(0)}%` : `×${fmt(m[k])}`}</span>`)
    .join('');
  $('k-timing').innerHTML = kv([
    ['kernel', kernel.kind],
    ['bus', bus.shared ? 'SharedArrayBuffer' : 'local'],
    ['project()', `${us.toFixed(2)} µs · K=${K}`],
    ['block bytes', `${K * BLOCK_FLOATS * 4} B`],
    ['bias k0', fmt(blocks[BLOCK.BIAS], 3)],
  ]);
  pulse('y', `${K} params · ${us.toFixed(1)} µs`);
}

// ================================================================ Z
function makeSpec(force?: { genre: GenreId; topics: [string, string] }): GameSpec {
  return buildSpec({ seq: specSeq, playerSeed, timeMs: Date.now(), player: { xHat: Array.from(bus.xHat.subarray(0, N_STATS)), recent: [] }, force });
}

function renderZ(): void {
  const t0 = performance.now();
  const score = makeScorer(Date.now(), { xHat: Array.from(bus.xHat.subarray(0, N_STATS)), recent: [] });
  const all: { g: GenreId; a: string; b: string; e: string; s: number }[] = [];
  for (const g of GENRES)
    for (let i = 0; i < TOPICS.length; i++)
      for (let j = i + 1; j < TOPICS.length; j++)
        for (const e of ERAS) all.push({ g, a: TOPICS[i].id, b: TOPICS[j].id, e, s: score(g, TOPICS[i], TOPICS[j], e).score });
  all.sort((x, y) => y.s - x.s);
  const ms = performance.now() - t0;
  const pick = (r: (typeof all)[number]) => r.g === spec.genre && [r.a, r.b].sort().join() === [...spec.topics].sort().join() && r.e === spec.era;
  $('z-top').innerHTML =
    `<tr><th>#</th><th>genre</th><th>topics</th><th>era</th><th class="n">S</th></tr>` +
    all
      .slice(0, 10)
      .map((r, i) => `<tr class="${pick(r) ? 'pick' : ''}"><td>${i + 1}</td><td>${GENRE_META[r.g].name}</td><td>${TOPIC_BY_ID[r.a].name} + ${TOPIC_BY_ID[r.b].name}</td><td>${r.e}</td><td class="n">${r.s.toFixed(1)}</td></tr>`)
      .join('');
  const syn = spec.synergy;
  $('z-chosen').innerHTML = `<div class="title">${esc(spec.title)}</div>
    <div>${GENRE_META[spec.genre].name} · ${spec.topics.map((t) => TOPIC_BY_ID[t]?.name ?? t).join(' + ')} · ${spec.era} · difficulty ${fmt(spec.difficulty)}</div>
    <div class="meta">seq ${spec.seq} · S ${fmt(syn.score, 1)} (genre ${fmt(syn.genreTopic)} · pair ${fmt(syn.topicTopic)} · trend ${fmt(syn.trend)} · fit ${fmt(syn.playerFit)} · novelty ${fmt(syn.novelty)}) · scored ${all.length.toLocaleString()} in ${ms.toFixed(0)} ms</div>`;
  pulse('z', `${all.length} cands · ${ms.toFixed(0)} ms`);
}

function nextSpec(force?: { genre: GenreId; topics: [string, string] }): void {
  specSeq++;
  spec = makeSpec(force);
  $<HTMLSelectElement>('y-genre').value = spec.genre;
  renderZ();
  project();
  void runGenesis();
}

// ================================================================ Genesis
async function runGenesis(): Promise<void> {
  const btn = $<HTMLButtonElement>('g-run');
  btn.disabled = true;
  btn.textContent = 'Evolving…';
  $('nv-genesis').textContent = 'evolving…';
  await new Promise((r) => setTimeout(r, 30));
  report = attachGenesis(G, spec, undefined, taste[PREF_SESSIONS] > 0 ? taste : null);
  selected = report.best;
  btn.disabled = false;
  btn.textContent = 'Generate ▸';
  pulse('genesis', `${report.candidates.length} games · ${report.ms.toFixed(0)} ms`);
  showCandidate(selected);
  drawPlot();
}

function showCandidate(i: number): void {
  if (!report) return;
  const c = report.candidates[i];
  genome = c.genome;
  const g = decodeGenome(genome);
  const names = archNames(spec, g);
  $('g-title').textContent = `${i === report.best ? '★ chosen' : 'candidate'} #${c.id.toString(16)} · gen ${c.gen}${c.parent ? ` · parent #${c.parent.toString(16)}` : ' · from prior'}`;
  const m = (label: string, v: number, max = 1, txt?: string) =>
    `<div class="bar"><span class="lbl">${label}</span><div class="track"><i style="width:${Math.max(0, Math.min(1, v / max)) * 100}%;background:var(--g)"></i></div><span class="n">${txt ?? fmt(v)}</span></div>`;
  $('g-metrics').innerHTML =
    m('fitness', c.fitness) + m('win · skilled', c.winSkilled) + m('win · novice', c.winNovice) + m('win · idle', c.winIdle) +
    m('skill gap', c.gap, 1.5) + m('duration / limit', c.duration) + m('tension', c.tension) + m('events / s', c.density, 10, fmt(c.density, 1)) +
    m('your taste (pred.)', (c.pref + 1) / 2, 1, `${c.pref >= 0 ? '+' : ''}${fmt(c.pref)}`);
  $('g-stats').innerHTML = kv([
    ['verdict', c.valid ? 'valid ✓' : 'rejected ✗'],
    ['objective', objectiveText(g, names)],
    ['search', `${report.candidates.length} genomes · ${report.generations} generations`],
    ['playtest ticks', `${report.kticks}k`],
    ['wall time', `${report.ms.toFixed(0)} ms`],
  ]);
  renderTaste();
  $('g-genome').innerHTML = describeGenome(g, names)
    .map((l) => {
      const cls = l.startsWith('WIN') ? 'w' : l.startsWith('ABILITY') ? 'a' : l.startsWith('RULE') ? 'r' : l.startsWith('ARCH') ? 'h' : '';
      return `<li class="${cls}">${esc(l)}</li>`;
    })
    .join('');
  restartVm();
  drawPlot();
}

let dots: { x: number; y: number; i: number }[] = [];
function drawPlot(): void {
  const c = $<HTMLCanvasElement>('g-plot');
  const g = c.getContext('2d')!;
  const W = c.width;
  const H = c.height;
  g.clearRect(0, 0, W, H);
  if (!report) {
    g.fillStyle = '#9aa0ad';
    g.font = '13px system-ui';
    g.textAlign = 'center';
    g.fillText('This game was evolved by the Z-worker for its ring slot.', W / 2, H / 2 - 8);
    g.fillText('Press Generate to watch a search for this spec here.', W / 2, H / 2 + 12);
    g.textAlign = 'left';
    return;
  }
  const pad = { l: 34, r: 12, t: 12, b: 24 };
  const gens = report.generations + 1;
  const colW = (W - pad.l - pad.r) / gens;
  const byGen: number[][] = Array.from({ length: gens }, () => []);
  report.candidates.forEach((c2, i) => byGen[c2.gen]?.push(i));
  dots = [];
  const yOf = (f: number) => pad.t + (1 - f) * (H - pad.t - pad.b);
  // grid
  g.strokeStyle = '#ffffff12';
  g.fillStyle = '#9aa0ad';
  g.font = '10px system-ui';
  for (let f = 0; f <= 1.001; f += 0.25) {
    g.beginPath();
    g.moveTo(pad.l, yOf(f));
    g.lineTo(W - pad.r, yOf(f));
    g.stroke();
    g.fillText(f.toFixed(2), 4, yOf(f) + 3);
  }
  byGen.forEach((list, gi) => {
    g.fillText(gi === 0 ? 'prior' : `gen ${gi}`, pad.l + gi * colW + colW / 2 - 14, H - 6);
    list.forEach((i, k) => dots.push({ x: pad.l + gi * colW + ((k + 0.5) / list.length) * colW, y: yOf(report!.candidates[i].fitness), i }));
  });
  const pos = new Map(report.candidates.map((c2, i) => [c2.id, dots.find((d) => d.i === i)!]));
  // lineage
  g.strokeStyle = '#ffffff30';
  for (const d of dots) {
    const p = pos.get(report.candidates[d.i].parent);
    if (!p) continue;
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.lineTo(d.x, d.y);
    g.stroke();
  }
  for (const d of dots) {
    const c2 = report.candidates[d.i];
    g.beginPath();
    g.arc(d.x, d.y, d.i === report.best ? 7 : 5, 0, Math.PI * 2);
    g.fillStyle = d.i === report.best ? '#ffd166' : c2.valid ? '#3ddc97' : '#ff6b6b';
    g.fill();
    if (d.i === selected) {
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.stroke();
      g.lineWidth = 1;
    }
  }
}

function plotClick(e: MouseEvent): void {
  const c = $<HTMLCanvasElement>('g-plot');
  const r = c.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * c.width;
  const y = ((e.clientY - r.top) / r.height) * c.height;
  let best: (typeof dots)[number] | undefined;
  let bd = 14;
  for (const d of dots) {
    const dd = Math.hypot(d.x - x, d.y - y);
    if (dd < bd) (bd = dd), (best = d);
  }
  if (best) {
    selected = best.i;
    showCandidate(best.i);
  }
}

function playtest(agent: 1 | 2 | 3): void {
  if (!genome) return;
  const t0 = performance.now();
  const r = G.playtest(genome, (Math.random() * 1e9) >>> 0, agent);
  const ms = performance.now() - t0;
  $('g-pt').textContent = `${['', 'skilled', 'novice', 'idle'][agent]}: ${r.won ? 'WON' : 'lost'} at ${r.t.toFixed(1)}s · progress ${(r.progress * 100).toFixed(0)}% · min hp ${(r.minHp * 100).toFixed(0)}% · ${r.ticks} ticks in ${ms.toFixed(1)} ms`;
  pulse('genesis', `playtest ${ms.toFixed(0)} ms`);
}

function mutate(): void {
  if (!genome) return;
  genome = G.mutate(genome, (Math.random() * 1e9) >>> 0);
  const g = decodeGenome(genome);
  $('g-title').textContent = `mutant #${g.id.toString(16)} of #${g.parent.toString(16)} (not yet playtested)`;
  $('g-genome').innerHTML = describeGenome(g, archNames(spec, g)).map((l) => `<li>${esc(l)}</li>`).join('');
  restartVm();
  playtest(1);
}

// ================================================================ taste (preference model)
function renderTaste(msg = ''): void {
  const n = taste[PREF_SESSIONS];
  const pred = genome ? G.predict(genome, taste) : 0;
  $('t-sum').innerHTML = kv([
    ['sessions learned', String(n)],
    ['bias (likes games overall)', `${taste[PREF_BIAS] >= 0 ? '+' : ''}${fmt(taste[PREF_BIAS])}`],
    ['this game, predicted', n ? `${pred >= 0 ? '+' : ''}${fmt(pred)}` : 'no data yet'],
  ]);
  const top = topFeatures(taste, FEATURES, 10);
  $('t-top').innerHTML = top.length
    ? top
        .map((r) => `<div class="bar"><span class="lbl">${esc(r.name)}</span><div class="track"><i style="left:${r.w < 0 ? 50 + r.w * 50 : 50}%;width:${Math.abs(r.w) * 50}%;background:${r.w < 0 ? 'var(--bad)' : 'var(--g)'}"></i><b style="left:50%"></b></div><span class="n">${r.w >= 0 ? '+' : ''}${fmt(r.w)} · ${r.seen}</span></div>`)
        .join('')
    : '<span class="meta">Rate a few games to see what the model learns.</span>';
  $('t-msg').textContent = msg;
}

function rate(liked: boolean): void {
  if (!genome) return;
  const reward = liked
    ? sessionReward({ elapsed: 55, timeLimit: 60, finished: true, won: true, perf: 0.8 })
    : sessionReward({ elapsed: 3, timeLimit: 60, finished: false, won: false, perf: 0 });
  const r = G.learn(genome, reward, taste);
  taste = r.prefs;
  renderTaste(`learned ${reward >= 0 ? '+' : ''}${reward.toFixed(2)} (expected ${r.pred >= 0 ? '+' : ''}${r.pred.toFixed(2)}) — press Generate`);
  pulse('genesis', `taste ${taste[PREF_SESSIONS]} sessions`);
}

// ================================================================ VM preview
let game: GenesisGame | null = null;
let vmMap: Uint8Array | null = null;
let vmAcc = 0;
let vmLast = 0;
let vmTickUs = 0;
let vmEvents = 0;
let vmEvRate = 0;
let vmOver = false;
const keys = new Set<string>();
let drag: { x: number; y: number; ox: number; oy: number } | null = null;

function restartVm(): void {
  if (!genome) return;
  game?.free();
  const me = $<HTMLInputElement>('vm-me').checked;
  const defs = paramsFor(spec.genre);
  const y = bus.f32.subarray(SCRATCH_OUT >> 2, (SCRATCH_OUT >> 2) + defs.length);
  const p = Object.fromEntries(defs.map((d, k) => [d.key, y[k]]));
  game = G.newGame(genome, (Math.random() * 1e9) >>> 0, me ? [seatMul(defs, p)] : []);
  vmMap = game.map();
  vmOver = false;
  vmEvents = 0;
}

function vmLoop(now: number): void {
  requestAnimationFrame(vmLoop);
  if (!game) return;
  const dt = Math.min(0.1, (now - (vmLast || now)) / 1000);
  vmLast = now;
  const me = $<HTMLInputElement>('vm-me').checked;
  if (me) {
    let mx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    let my = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    if (drag) {
      const dx = drag.x - drag.ox;
      const dy = drag.y - drag.oy;
      const l = Math.hypot(dx, dy);
      if (l > 6) (mx = dx / Math.max(l, 40)), (my = dy / Math.max(l, 40));
    }
    game.input(0, mx, my, keys.has('Space') || (!!drag && Math.hypot(drag.x - drag.ox, drag.y - drag.oy) < 6), keys.has('ShiftLeft') || keys.has('ShiftRight'));
  }
  vmAcc += dt;
  let ticks = 0;
  const t0 = performance.now();
  while (vmAcc >= 1 / 30 && ticks < 4) {
    vmAcc -= 1 / 30;
    if (!vmOver) vmOver = game.tick(1 / 30);
    ticks++;
    vmEvents += game.frame(0).events.length / 5;
  }
  if (ticks) vmTickUs = vmTickUs * 0.9 + (((performance.now() - t0) / ticks) * 1000) * 0.1;
  vmEvRate = vmEvRate * 0.98 + (vmEvents / Math.max(dt, 1e-3)) * 0.02;
  vmEvents = 0;
  const f = game.frame(0);
  if (Math.floor(now / 500) !== Math.floor((now - dt * 1000) / 500)) vmMap = game.map();
  drawVm(f);
  if (ticks) pulse('vm', `${f.n} ents · ${vmTickUs.toFixed(0)} µs/tick`);
}

const TEAM = ['#6aa8ff', '#ff7a90', '#ffd166', '#3ddc97', '#b48cff', '#59d0e8', '#ffa94d', '#e599f7', '#a9e34b', '#ffffff'];
function drawVm(f: ReturnType<GenesisGame['frame']>): void {
  const c = $<HTMLCanvasElement>('vm');
  const g = c.getContext('2d')!;
  const v = game!.genome;
  const s = Math.min(c.width / v.w, c.height / v.h);
  const ox = (c.width - v.w * s) / 2;
  const oy = (c.height - v.h * s) / 2;
  g.fillStyle = '#0e1118';
  g.fillRect(0, 0, c.width, c.height);
  if (vmMap)
    for (let y = 0; y < v.h; y++)
      for (let x = 0; x < v.w; x++) {
        const m = vmMap[y * v.w + x];
        if (!m) continue;
        g.fillStyle = m === 1 ? '#2a3040' : '#3b4a66';
        g.fillRect(ox + x * s, oy + y * s, s - 0.5, s - 0.5);
      }
  const h = f.hud;
  if (h[11] > 0) {
    g.strokeStyle = '#59d0e8aa';
    g.setLineDash([6, 4]);
    g.beginPath();
    g.arc(ox + (v.w / 2) * s, oy + (v.h / 2) * s, h[11] * s, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
  }
  const e = f.ents;
  for (let i = 0; i < f.n; i++) {
    const o = i * ENT_STRIDE;
    const kind = KINDS[e[o + 1]];
    const alive = e[o + 14] === 1;
    const x = ox + e[o + 5] * s;
    const y = oy + e[o + 6] * s;
    const r = Math.max(2, e[o + 8] * s);
    const team = e[o + 3];
    g.globalAlpha = alive ? 1 : 0.25;
    switch (kind) {
      case 'avatar': g.fillStyle = TEAM[team % TEAM.length]; break;
      case 'mob': g.fillStyle = v.archs[e[o + 13]]?.role === 'hazard' ? '#ffa94d' : '#ff5a6a'; break;
      case 'proj': g.fillStyle = team === 9 ? '#ff9aa8' : '#fff'; break;
      case 'pickup': g.fillStyle = '#ffd166'; break;
      case 'prop': g.fillStyle = '#59d0e8'; break;
      case 'unit': g.fillStyle = TEAM[team % TEAM.length]; break;
      case 'building': g.fillStyle = team === 9 ? '#ff5a6a' : TEAM[team % TEAM.length]; break;
      case 'ball': g.fillStyle = '#ffffff'; break;
    }
    const role = v.archs[e[o + 13]]?.role;
    if (role === 'target') {
      g.strokeStyle = '#ffd166';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, s * 0.32, 0, Math.PI * 2);
      g.stroke();
      g.lineWidth = 1;
      continue;
    }
    if (role === 'crate') {
      g.fillStyle = '#c08552';
      g.fillRect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8);
      g.strokeStyle = '#5b3a1e';
      g.strokeRect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8);
      continue;
    }
    if (kind === 'building') g.fillRect(x - r, y - r, r * 2, r * 2);
    else {
      g.beginPath();
      g.arc(x, y, kind === 'proj' ? 2 : r, 0, Math.PI * 2);
      g.fill();
    }
    if (kind === 'avatar' && alive) {
      const yaw = e[o + 7];
      g.strokeStyle = '#000a';
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.sin(yaw) * r * 1.4, y + Math.cos(yaw) * r * 1.4);
      g.stroke();
    }
    const hp = e[o + 9] / Math.max(1, e[o + 10]);
    if (alive && hp < 1 && (kind === 'avatar' || kind === 'mob' || kind === 'building' || kind === 'unit')) {
      g.fillStyle = '#0008';
      g.fillRect(x - r, y - r - 5, r * 2, 3);
      g.fillStyle = hp < 0.3 ? '#ff6b6b' : '#3ddc97';
      g.fillRect(x - r, y - r - 5, r * 2 * hp, 3);
    }
  }
  g.globalAlpha = 1;
  const winner = h[3];
  $('vm-stats').innerHTML = kv([
    ['time', `${h[0].toFixed(1)} / ${h[1].toFixed(0)} s`],
    ['objective', `${(h[4] * 100).toFixed(0)}%`],
    ['entities', String(f.n)],
    ['tick', `${vmTickUs.toFixed(0)} µs`],
    ['events / s', vmEvRate.toFixed(1)],
    ['banks', `${h[13]} · score ${h[5].toFixed(0)} · res ${h[6].toFixed(0)}`],
    ...(v.grid ? ([['level (solver)', `${h[29]} pushes · ${h[30]} steps optimal`]] as [string, string][]) : []),
    ['result', h[2] === 1 ? (winner < 0 ? 'no winner' : `bank ${winner} wins`) : 'running'],
  ]);
}

// ================================================================ ring (real worker + bus)
const ringSpecs = new Map<number, GameSpec>();
function startWorker(): void {
  worker = new Worker(new URL('../workers/z-worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<WorkerOut>) => {
    const m = e.data;
    if (m.type === 'image') {
      const r = bus.commitImage(new Uint8Array(m.image), m.upgrade ? m.seq : undefined);
      if (r) cacheRing(r.slot);
      log(`seq ${m.seq} → slot (local bus) · ${m.compileMs.toFixed(0)} ms`);
    } else if (m.type === 'ready') {
      cacheRing(m.slot);
      log(`seq ${m.seq} → slot ${m.slot} READY · spec + blocks + genome in ${m.compileMs.toFixed(0)} ms`);
    } else if (m.type === 'log') log(m.msg);
    else if (m.type === 'llm' && m.status !== 'disabled') log(`llm ${m.status}${m.seq !== undefined ? ` seq ${m.seq}` : ''}`);
    renderRing();
  };
  const llm = defaultLlmConfig(import.meta.env as unknown as Record<string, string>);
  worker.postMessage({
    type: 'init', memory: bus.shared ? bus.memory : null, playerSeed: hash32('lab-ring'),
    player: { xHat: Array.from(bus.xHat.subarray(0, N_STATS)), recent: [] }, llm,
  } satisfies WorkerIn);
}

function cacheRing(slot: number): void {
  try {
    const sp = JSON.parse(bus.readSpecJSON(slot)) as GameSpec;
    ringSpecs.set(slot, sp);
    pulse('ring', `slot ${slot} ← seq ${sp.seq}`);
    pulse('genesis', sp.genesis ? `${sp.genesis.evaluated} games · ${sp.genesis.ms.toFixed(0)} ms` : 'no genome');
  } catch {
    /* slot mid-write */
  }
}

function log(msg: string): void {
  const ol = $('r-log');
  const li = document.createElement('li');
  li.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  ol.prepend(li);
  while (ol.children.length > 40) ol.lastChild?.remove();
}

const STATE_NAME = ['EMPTY', 'WRITING', 'READY', 'ACTIVE'];
function renderRing(): void {
  $('ring').innerHTML = Array.from({ length: SLOT_COUNT }, (_, i) => {
    const s = bus.slotState(i);
    const sp = s === SlotState.EMPTY ? undefined : ringSpecs.get(i);
    const gs = sp?.genesis;
    return `<div class="slot s${s}"><div class="st">${i} · ${STATE_NAME[s]}</div>${
      sp
        ? `<div class="ttl">${esc(sp.title)}</div><div>${GENRE_META[sp.genre].name} · seq ${sp.seq}</div>
           <div class="meta">${gs ? `🧬 fit ${gs.fitness.toFixed(2)} · ${gs.evaluated} games · ${gs.ms.toFixed(0)} ms` : 'no genome'}</div>
           <div class="meta">${sp.source}</div>`
        : '<div class="meta">—</div>'
    }</div>`;
  }).join('');
  $('r-ctrl').innerHTML = kv([
    ['HEAD (produced)', String(bus.head())],
    ['TAIL (consumed)', String(bus.tail())],
    ['ACTIVE slot', String(bus.active())],
    ['SWAPS', String(Atomics.load(bus.ctrl, 5))],
    ['memory', `${bus.memory.buffer.byteLength / 1024} KiB ${bus.shared ? 'shared' : 'local'}`],
  ]);
}

function swipe(): void {
  const prev = bus.active();
  const t0 = performance.now();
  const slot = bus.swapToNext();
  if (slot < 0) {
    log('swipe: next slot not READY yet (Genesis still evolving)');
    return;
  }
  const hdr = bus.header(slot);
  const sp = ringSpecs.get(slot);
  const us = (performance.now() - t0) * 1000;
  worker.postMessage({ type: 'swapped', freedSlot: prev, activeSeq: hdr.seq } satisfies WorkerIn);
  log(`swipe → slot ${slot} (seq ${hdr.seq}) · pointer swap ${us.toFixed(0)} µs`);
  pulse('ring', `swap ${us.toFixed(0)} µs`);
  if (sp?.genome) {
    // play the swapped-in game in the VM panel, exactly as the feed would
    spec = sp;
    $<HTMLSelectElement>('y-genre').value = sp.genre;
    renderZ();
    project();
    report = null;
    genome = sp.genome;
    const g = decodeGenome(sp.genome);
    $('g-title').textContent = `from the ring: seq ${sp.seq} · fitness ${sp.genesis?.fitness.toFixed(2)}`;
    $('g-genome').innerHTML = describeGenome(g, archNames(sp, g)).map((l) => `<li>${esc(l)}</li>`).join('');
    $('g-metrics').innerHTML = '';
    $('g-stats').innerHTML = sp.genesis ? kv([['evaluated', String(sp.genesis.evaluated)], ['evolve time', `${sp.genesis.ms} ms`], ['valid', String(sp.genesis.valid)]]) : '';
    drawPlot();
    restartVm();
  }
  renderRing();
}

// ================================================================ boot
async function boot(): Promise<void> {
  buildPipeline();
  bus = WasmBus.create();
  try {
    kernel = simdSupported() ? await loadWasmKernel(bus.memory, bus.shared) : jsKernel(bus.memory);
  } catch {
    kernel = jsKernel(bus.memory);
  }
  G = await loadGenesis();
  $('chips').innerHTML = [
    [`bus: ${bus.shared ? 'shared' : 'local'}`, bus.shared],
    [`kernel: ${kernel.kind}`, kernel.kind === 'wasm-simd'],
    [`genesis: Rust/WASM v${G.version}`, true],
    [`isolated: ${String(crossOriginIsolated)}`, crossOriginIsolated],
  ]
    .map(([t, ok]) => `<span class="chip ${ok ? 'on' : 'off'}">${t}</span>`)
    .join('');
  const sel = $<HTMLSelectElement>('y-genre');
  sel.innerHTML = GENRES.map((g) => `<option value="${g}">${GENRE_META[g].name}</option>`).join('');
  sel.addEventListener('change', () => nextSpec({ genre: sel.value as GenreId, topics: spec.topics }));
  buildSliders();
  bus.writeX(statsToArray(stats), kernel);
  spec = makeSpec();
  sel.value = spec.genre;
  onX();
  startWorker();
  await runGenesis();

  $('z-roll').addEventListener('click', () => nextSpec());
  $('t-like').addEventListener('click', () => rate(true));
  $('t-skip').addEventListener('click', () => rate(false));
  $('t-reset').addEventListener('click', () => ((taste = new Array(PREF_FLOATS).fill(0)), renderTaste('reset')));
  $('t-load').addEventListener('click', () => {
    try {
      const raw = JSON.parse(localStorage.getItem('mvrs.prefs.v1') ?? 'null');
      if (raw?.prefs?.length === PREF_FLOATS) {
        taste = raw.prefs;
        renderTaste('loaded your feed profile');
      } else renderTaste('no feed profile yet — play a few games in the feed');
    } catch {
      renderTaste('could not read the profile');
    }
  });
  $('g-run').addEventListener('click', () => void runGenesis());
  $('g-mutate').addEventListener('click', mutate);
  $('g-pt1').addEventListener('click', () => playtest(1));
  $('g-pt2').addEventListener('click', () => playtest(2));
  $('g-pt3').addEventListener('click', () => playtest(3));
  $('g-plot').addEventListener('click', plotClick);
  $('vm-restart').addEventListener('click', restartVm);
  $('vm-me').addEventListener('change', restartVm);
  $('r-swap').addEventListener('click', swipe);
  let auto = 0;
  $<HTMLInputElement>('r-auto').addEventListener('change', (e) => {
    clearInterval(auto);
    if ((e.target as HTMLInputElement).checked) auto = window.setInterval(swipe, 4000);
  });
  addEventListener('keydown', (e) => {
    if ($<HTMLInputElement>('vm-me').checked && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  const vm = $<HTMLCanvasElement>('vm');
  vm.addEventListener('pointerdown', (e) => {
    vm.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, ox: e.clientX, oy: e.clientY };
  });
  vm.addEventListener('pointermove', (e) => drag && ((drag.x = e.clientX), (drag.y = e.clientY)));
  vm.addEventListener('pointerup', () => (drag = null));
  setInterval(renderRing, 500);
  requestAnimationFrame(vmLoop);
  (window as unknown as { lab: unknown }).lab = { bus, kernel, G, get spec() { return spec; }, get report() { return report; } };
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#ff6b6b;padding:16px">${esc(String(err?.stack ?? err))}</pre>`);
});

// ============================================================================
// HUD — DOM panels around the game card: X vector, debug (D(x) heatmap, y_k,
// ring state, timings, LLM), info card, result overlay. Updated at low rate.
// ============================================================================
import { N_STATS, NP, STATS, STAT_LABELS, xHatScalar } from '../core/stats';
import { SLOT_COUNT, SlotState } from '../bus/layout';
import { GENRE_META, type LocalParamDef } from '../genres/params';
import type { GameResult } from '../genres/runtime';
import type { GameSpec } from '../z/schema';
import { TOPIC_BY_ID } from '../z/topics';
import type { LedgerEvent, LedgerState } from '../../shared/ledger-rules.mjs';
import type { Fx } from '../fx/fx';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class Hud {
  private logLines: string[] = [];
  private dCanvas = $<HTMLCanvasElement>('d-heat');

  setBoot(info: { busMode: string; kernel: string; ledger: string; player: string }): void {
    $('bus-mode').textContent = info.busMode;
    $('kernel-kind').textContent = info.kernel;
    $('ledger-mode').textContent = info.ledger;
    $('player-id').textContent = info.player.slice(0, 8);
  }

  setStats(state: LedgerState, deltas?: Partial<Record<string, number>>): void {
    const max = Math.max(40, ...STATS.map((s) => state.stats[s]));
    $('stats').innerHTML = STATS.map((s) => {
      const v = state.stats[s];
      const d = deltas?.[s];
      return `<div class="stat"><span class="k">${STAT_LABELS[s]}</span>
        <span class="bar"><i style="width:${(100 * v) / max}%"></i></span>
        <span class="v">${v.toFixed(1)}</span>
        <span class="xh">x̂ ${xHatScalar(v).toFixed(2)}</span>
        <span class="delta">${d ? `+${d}` : ''}</span></div>`;
    }).join('');
    $('xp').textContent = `${state.xp} XP · ${state.games} games · seq ${state.seq}`;
  }

  setLedgerMode(m: string): void {
    $('ledger-mode').textContent = m;
  }

  setSpec(spec: GameSpec, source: string): void {
    // letterbox bars on tall phones take the game's own colours
    $('stage').style.background = `linear-gradient(${spec.theme.bg}, #07080c)`;
    const [a, b] = spec.topics.map((t) => TOPIC_BY_ID[t]);
    const syn = spec.synergy;
    const bar = (label: string, v: number) =>
      `<div class="syn"><span>${label}</span><span class="bar"><i style="width:${Math.round(v * 100)}%"></i></span></div>`;
    $('info').innerHTML = `
      <div class="chips"><b class="chip genre">${GENRE_META[spec.genre].name}</b>
        <span class="chip">${a.hero.glyph} ${a.name}</span><span class="chip">+ ${b.name}</span>
        <span class="chip">${spec.era}</span><span class="chip src-${source}">${source === 'llm' ? '✨ ' + esc(spec.llmModel ?? 'LLM') : '⚙ deterministic'}</span></div>
      <div class="pitch">${esc(spec.pitch)}</div>
      <div class="score">synergy <b>${syn.score.toFixed(1)}</b> · difficulty ${(spec.difficulty * 100).toFixed(0)}% · ${spec.rewards.xp} XP</div>`;
    $('synergy').innerHTML = `<div class="kv"><span>S(Y, T1, T2, time, X)</span><code>${syn.score.toFixed(2)}</code></div>
      ${bar('genre×topic', syn.genreTopic)}${bar('topic×topic', syn.topicTopic)}${bar('trend', syn.trend)}
      ${bar('era', syn.era)}${bar('player fit', syn.playerFit)}${bar('novelty', syn.novelty)}`;
  }

  setParams(defs: LocalParamDef[], y: Float32Array, p: Record<string, number>): void {
    $('params').innerHTML = defs
      .map((d, k) => {
        const frac = (y[k] - d.lo) / (d.hi - d.lo);
        const v = p[d.key];
        return `<div class="param"><span class="k">${d.label}</span><span class="bar"><i style="width:${Math.round(
          frac * 100,
        )}%"></i></span><span class="v">${Number.isInteger(v) ? v : v.toFixed(2)}</span></div>`;
      })
      .join('');
  }

  /** D(x) heatmap: red = row stat above column stat, blue = below. */
  drawD(d: Float32Array): void {
    const c = this.dCanvas;
    const g = c.getContext('2d')!;
    const cell = c.width / N_STATS;
    let max = 0.01;
    for (let i = 0; i < N_STATS; i++) for (let j = 0; j < N_STATS; j++) max = Math.max(max, Math.abs(d[i * NP + j]));
    for (let i = 0; i < N_STATS; i++)
      for (let j = 0; j < N_STATS; j++) {
        const v = d[i * NP + j] / max;
        g.fillStyle = v >= 0 ? `rgba(255,107,107,${v})` : `rgba(80,160,255,${-v})`;
        g.clearRect(j * cell, i * cell, cell, cell);
        g.fillRect(j * cell, i * cell, cell, cell);
      }
    $('d-max').textContent = `|D|max ${max.toFixed(2)}`;
  }

  setRing(states: SlotState[], active: number, specs: (GameSpec | null)[], sources: string[]): void {
    const names = ['empty', 'writing', 'ready', 'ACTIVE'];
    $('ring').innerHTML = Array.from({ length: SLOT_COUNT }, (_, i) => {
      const s = specs[i];
      return `<div class="slot st-${states[i]} ${i === active ? 'active' : ''}">
        <b>#${i}</b> ${names[states[i]]} ${s ? `· ${s.seq} · ${esc(s.title.slice(0, 20))} ${sources[i] === 'llm' ? '✨' : ''}` : ''}</div>`;
    }).join('');
  }

  setTiming(t: { swapMs?: number; projectMs?: number; compileMs?: number; fps?: number }): void {
    if (t.swapMs !== undefined) $('t-swap').textContent = `${t.swapMs.toFixed(3)} ms`;
    if (t.projectMs !== undefined) $('t-project').textContent = `${(t.projectMs * 1000).toFixed(2)} µs avg`;
    if (t.compileMs !== undefined) $('t-compile').textContent = `${t.compileMs.toFixed(2)} ms`;
    if (t.fps !== undefined) $('t-fps').textContent = `${t.fps.toFixed(0)}`;
  }

  setCoverage(all: readonly string[], played: Map<string, number>): void {
    $('coverage').innerHTML = all
      .map((g) => `<span class="chip ${played.has(g) ? 'on' : ''}">${GENRE_META[g as keyof typeof GENRE_META].name}${played.has(g) ? ` ×${played.get(g)}` : ''}</span>`)
      .join('');
  }

  /** Settings (game-feel + audio-design accessibility): volumes, shake %, reduce flash, haptics. */
  bindSettings(fx: Fx): void {
    const el = $('settings');
    const sfx = fx.sfx;
    const range = (id: string, label: string, v: number) =>
      `<label class="set"><span>${label}</span><input id="${id}" type="range" min="0" max="100" value="${Math.round(v * 100)}"></label>`;
    const check = (id: string, label: string, v: boolean) =>
      `<label class="set"><span>${label}</span><input id="${id}" type="checkbox" ${v ? 'checked' : ''}></label>`;
    el.innerHTML =
      (sfx ? range('s-master', '🔊 Master', sfx.settings.master) + range('s-music', '🎵 Music', sfx.settings.music) + range('s-sfx', '💥 Effects', sfx.settings.sfx) : '') +
      range('s-shake', '📳 Screen shake', fx.settings.shake) +
      check('s-flash', '⚡ Reduce flashing', fx.settings.reduceFlash) +
      check('s-haptic', '📲 Vibration', fx.settings.haptics);
    const num = (id: string) => Number(($(id) as HTMLInputElement).value) / 100;
    el.addEventListener('input', () => {
      if (sfx) {
        sfx.settings = { master: num('s-master'), music: num('s-music'), sfx: num('s-sfx') };
        sfx.saveSettings();
      }
      fx.settings = {
        shake: num('s-shake'),
        reduceFlash: ($('s-flash') as HTMLInputElement).checked,
        haptics: ($('s-haptic') as HTMLInputElement).checked,
      };
      fx.saveSettings();
    });
    el.addEventListener('change', () => sfx?.play('click'));
  }

  setLlm(text: string): void {
    $('llm').textContent = text;
  }

  log(msg: string): void {
    this.logLines.unshift(`${new Date().toLocaleTimeString()} ${msg}`);
    this.logLines.length = Math.min(this.logLines.length, 40);
    $('log').textContent = this.logLines.join('\n');
  }

  showResult(spec: GameSpec, r: GameResult): void {
    const el = $('result');
    el.className = `result show ${r.won ? 'won' : 'lost'}`;
    el.innerHTML = `<div class="big">${r.won ? '🏆 Victory' : '💀 Defeat'}</div>
      <div>${esc(r.summary)}</div>
      <div class="perf">performance ${(r.perf * 100).toFixed(0)}%</div>
      <div id="result-deltas" class="deltas">writing to ledger…</div>
      <div class="hint">swipe ↑ / scroll / ↓ key for the next game</div>`;
    void spec;
  }

  showDeltas(e: LedgerEvent): void {
    const el = document.getElementById('result-deltas');
    if (!el) return;
    el.innerHTML =
      `+${e.xp} XP → ` +
      Object.entries(e.deltas)
        .filter(([, v]) => v)
        .map(([k, v]) => `<span>${STAT_LABELS[k as keyof typeof STAT_LABELS]} +${v}</span>`)
        .join(' ');
  }

  showRank(rank: number, count: number, top: { name: string; perf: number; won: boolean }[]): void {
    const el = document.getElementById('result');
    if (!el || !el.classList.contains('show')) return;
    el.insertAdjacentHTML(
      'beforeend',
      `<div class="rank">🏅 #${rank} of ${count} on this game<br><small>${top
        .slice(0, 3)
        .map((t, i) => `${i + 1}. ${esc(t.name)} ${t.won ? '🏆' : `${Math.round(t.perf * 100)}%`}`)
        .join(' · ')}</small></div>`,
    );
  }

  hideResult(): void {
    $('result').className = 'result';
  }

  toast(msg: string): void {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout((t as unknown as { _h: number })._h);
    (t as unknown as { _h: number })._h = window.setTimeout(() => t.classList.remove('show'), 1800);
  }
}

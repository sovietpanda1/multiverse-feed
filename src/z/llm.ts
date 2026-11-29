// ============================================================================
// Local LLM (Gemma 4 E4B) — Asynchronous Z-axis enrichment compiler.
// NEVER on the hot path: called from the Z-worker on already-queued slots.
//
// Constrained decoding:
//   Ollama     POST /api/chat                { format: <JSON Schema> }
//   llama.cpp  POST /v1/chat/completions     { response_format: { type: 'json_schema', json_schema: { schema } } }
// Both convert the schema into a GBNF grammar and mask logits per token, so a 4B
// model can only ever emit a structurally valid enrichment object.
// ============================================================================
import { GENRE_META, paramsFor } from '../genres/params';
import { STATS, STAT_LABELS } from '../core/stats';
import { TOPIC_BY_ID } from './topics';
import { enrichmentSchema, type GameSpec } from './schema';

export type LlmBackend = 'ollama' | 'llamacpp' | 'off';

export interface LlmConfig {
  backend: LlmBackend;
  model: string;
  /** same-origin base path (proxied by Vite → avoids CORS/COEP issues) */
  baseUrl: string;
  timeoutMs: number;
  temperature: number;
}

export function defaultLlmConfig(env: Record<string, string | undefined> = {}): LlmConfig {
  const backend = (env.VITE_LLM_BACKEND as LlmBackend) || 'ollama';
  return {
    backend,
    model: env.VITE_LLM_MODEL || 'gemma4:e4b',
    baseUrl: env.VITE_LLM_URL || (backend === 'llamacpp' ? '/llm/llamacpp' : '/llm/ollama'),
    timeoutMs: Number(env.VITE_LLM_TIMEOUT_MS || 60000),
    temperature: Number(env.VITE_LLM_TEMPERATURE || 0.8),
  };
}

export function buildPrompt(spec: GameSpec): { system: string; user: string } {
  const [a, b] = spec.topics.map((t) => TOPIC_BY_ID[t]);
  const params = paramsFor(spec.genre)
    .map((p) => `${p.key} (${p.label}; driven by ${Object.keys(p.base).join(', ')})`)
    .join('\n  ');
  const system = [
    'You are the Z-axis content compiler of a vertical feed of 60-second micro-games.',
    'You receive a deterministic draft and return ONLY a JSON object matching the schema.',
    'Rules: names are 1-3 words, witty and on-theme; every glyph is exactly ONE emoji;',
    'texts are short, punchy, family-friendly; fuse BOTH topics into one fantasy.',
    'baseMods/diffMods are small synergy nudges (-0.5..0.5) to how player stats map into this game:',
    'baseMods.stat makes that stat matter more (+) or less (-) for the param;',
    'diffMods (a,b) rewards builds where stat a is much higher than stat b.',
    `Stats: ${STATS.map((s) => `${s}=${STAT_LABELS[s]}`).join(', ')}.`,
  ].join('\n');
  const draft: Record<string, unknown> = {
    title: spec.title,
    pitch: spec.pitch,
    hero: spec.hero,
    objective: spec.objective.label,
  };
  const c = spec.cast;
  const g = (x: { name: string; glyph: string }) => ({ name: x.name, glyph: x.glyph });
  if (c.enemies) draft.enemies = c.enemies.map(g);
  if (c.boss) draft.boss = g(c.boss);
  if (c.loot) draft.loot = c.loot.map(g);
  if (c.stations) draft.stations = c.stations.map(g);
  if (c.allies) draft.allies = c.allies.map(g);
  if (c.resource) draft.resource = g(c.resource);
  if (c.events) draft.events = c.events.map((e) => ({ text: e.text, kind: e.kind }));
  if (c.rooms) draft.rooms = c.rooms.map((r) => ({ title: r.title, text: r.text, glyph: r.glyph }));
  const user = [
    `Genre: ${GENRE_META[spec.genre].name}. Era: ${spec.era}.`,
    `Topic 1 (hero): ${a.name}. Topic 2: ${b.name}.  → a game about ${a.name.toLowerCase()} doing ${b.name.toLowerCase()}.`,
    `Local params of this genre:\n  ${params}`,
    `Draft (improve it, keep list lengths and the order/kind of events):`,
    JSON.stringify(draft),
  ].join('\n');
  return { system, user };
}

async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fn(ctl.signal);
  } finally {
    clearTimeout(t);
  }
}

/** Liveness probe (cheap). */
export async function llmAvailable(cfg: LlmConfig): Promise<boolean> {
  if (cfg.backend === 'off') return false;
  try {
    return await withTimeout(2500, async (signal) => {
      const url = cfg.backend === 'ollama' ? `${cfg.baseUrl}/api/tags` : `${cfg.baseUrl}/health`;
      const res = await fetch(url, { signal });
      if (!res.ok) return false;
      if (cfg.backend === 'ollama') {
        const tags = (await res.json()) as { models?: { name: string }[] };
        const names = (tags.models ?? []).map((m) => m.name);
        return names.some((n) => n === cfg.model || n.startsWith(cfg.model + ':') || n.split(':')[0] === cfg.model);
      }
      return true;
    });
  } catch {
    return false;
  }
}

/** One constrained generation → parsed (still unvalidated) enrichment object. */
export async function enrich(cfg: LlmConfig, spec: GameSpec): Promise<unknown> {
  const schema = enrichmentSchema(spec.genre);
  const { system, user } = buildPrompt(spec);
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  return withTimeout(cfg.timeoutMs, async (signal) => {
    let text: string;
    if (cfg.backend === 'ollama') {
      const res = await fetch(`${cfg.baseUrl}/api/chat`, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          stream: false,
          format: schema,
          keep_alive: '30m',
          options: { temperature: cfg.temperature, seed: spec.seed, num_predict: 900 },
        }),
      });
      if (!res.ok) throw new Error(`ollama ${res.status}: ${await res.text()}`);
      text = ((await res.json()) as { message: { content: string } }).message.content;
    } else {
      const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: cfg.temperature,
          seed: spec.seed,
          max_tokens: 900,
          response_format: { type: 'json_schema', json_schema: { name: 'enrichment', schema, strict: true } },
        }),
      });
      if (!res.ok) throw new Error(`llama.cpp ${res.status}: ${await res.text()}`);
      text = ((await res.json()) as { choices: { message: { content: string } }[] }).choices[0].message.content;
    }
    return JSON.parse(text);
  });
}

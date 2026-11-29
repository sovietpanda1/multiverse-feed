import { describe, expect, it } from 'vitest';
import {
  RULES,
  applyEvent,
  computeDeltas,
  initialState,
  makeEvent,
  replay,
  validateEvent,
  type LedgerEvent,
  type LedgerState,
} from '../shared/ledger-rules.mjs';

const session = (over: Partial<Parameters<typeof makeEvent>[1]> = {}) => ({
  specId: 'abc',
  genre: 'roguelike',
  topics: ['dog', 'bank_heist'],
  won: true,
  perf: 1,
  durationSec: 42,
  specXp: 100,
  trains: { damage: 0.3, agility: 0.25, hp: 0.2, luck: 0.15, stamina: 0.1 },
  ts: 1,
  ...over,
});

async function chain(n: number): Promise<{ state: LedgerState; events: LedgerEvent[] }> {
  let state = initialState('player-0001');
  const events: LedgerEvent[] = [];
  for (let i = 0; i < n; i++) {
    const e = await makeEvent(state, session({ perf: (i % 5) / 4, won: i % 2 === 0 }));
    expect(await validateEvent(state, e)).toBeNull();
    state = applyEvent(state, e);
    events.push(e);
  }
  return { state, events };
}

describe('Multiverse State Ledger', () => {
  it('builds a valid hash chain and replays to the same state', async () => {
    const { state, events } = await chain(12);
    const replayed = await replay('player-0001', events);
    expect(replayed).toEqual(state);
    expect(state.games).toBe(12);
    expect(state.stats.damage).toBeGreaterThan(10);
    expect(state.stats.crafting).toBe(10); // roguelike does not train crafting
  });

  it('detects tampering (inflated deltas, broken links, forged hash)', async () => {
    const { events } = await chain(3);
    const forged = structuredClone(events);
    forged[1].deltas.damage = 999;
    await expect(replay('player-0001', forged)).rejects.toThrow(/delta mismatch/);

    const relinked = structuredClone(events);
    relinked[2].prevHash = 'f'.repeat(64);
    await expect(replay('player-0001', relinked)).rejects.toThrow(/prevHash/);

    const rehashed = structuredClone(events);
    rehashed[0].durationSec = 1;
    await expect(replay('player-0001', rehashed)).rejects.toThrow(/hash mismatch/);
  });

  it('write-back is capped and has diminishing returns', () => {
    const trains = { damage: 1 };
    const low = computeDeltas({ ...initialState('p').stats, damage: 10 }, 400, trains).damage!;
    const high = computeDeltas({ ...initialState('p').stats, damage: 3000 }, 400, trains).damage!;
    expect(low).toBeLessThanOrEqual(RULES.MAX_DELTA_PER_STAT);
    expect(high).toBeLessThan(low);
  });
});

describe('ledger rules: rounding', () => {
  it('xp is computed from the stored (rounded) perf — every perf validates', async () => {
    const { initialState: init, makeEvent: make, validateEvent: validate } = await import('../shared/ledger-rules.mjs');
    const s0 = init('player-round-0001');
    for (let i = 0; i < 400; i++) {
      const perf = i / 400 + 0.00123;
      const e = await make(s0, { specId: 'x', genre: 'fps', topics: ['a', 'b'], won: i % 2 === 0, perf, durationSec: 30, specXp: 137, trains: { damage: 1 } });
      expect(await validate(s0, e)).toBeNull();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { WasmBus } from '../src/bus/bus';
import { SLOT_COUNT, SlotState } from '../src/bus/layout';
import { composeSlotImage } from '../src/z/compiler';
import { buildSpec } from '../src/z/generator';
import type { GameSpec } from '../src/z/schema';

const player = { xHat: new Array(9).fill(Math.log1p(1)), recent: [] };
const spec = (seq: number) => buildSpec({ seq, playerSeed: 9, timeMs: 1.7e12, player });

describe('SPSC ring of game slots', () => {
  it('fills 1 active + 3 prefetched, refuses a 5th, swaps by pointer and recycles', () => {
    const bus = WasmBus.create();
    for (let i = 0; i < SLOT_COUNT; i++) expect(bus.commitImage(composeSlotImage(spec(i)))).toEqual({ slot: i, seq: i });
    expect(bus.commitImage(composeSlotImage(spec(4)))).toBeNull(); // full

    expect(bus.swapToNext()).toBe(0);
    expect(bus.slotState(0)).toBe(SlotState.ACTIVE);
    expect(bus.commitImage(composeSlotImage(spec(4)))).toBeNull(); // active slot is not writable

    expect(bus.swapToNext()).toBe(1);
    expect(bus.slotState(0)).toBe(SlotState.EMPTY); // previous active freed
    expect(bus.commitImage(composeSlotImage(spec(4)))).toEqual({ slot: 0, seq: 4 });
  });

  it('LLM upgrade replaces a READY slot in place but never an ACTIVE one', () => {
    const bus = WasmBus.create();
    for (let i = 0; i < SLOT_COUNT; i++) bus.commitImage(composeSlotImage(spec(i)));
    bus.swapToNext(); // seq 0 active

    const up = { ...spec(2), title: 'Upgraded!', source: 'llm' } as GameSpec;
    expect(bus.commitImage(composeSlotImage(up), 2)).toEqual({ slot: 2, seq: 2 });
    expect(JSON.parse(bus.readSpecJSON(2)).title).toBe('Upgraded!');
    expect(bus.header(2).source).toBe('llm');

    expect(bus.commitImage(composeSlotImage({ ...spec(0), title: 'late' }), 0)).toBeNull(); // already playing
    expect(bus.commitImage(composeSlotImage({ ...spec(1), title: 'wrong seq' }), 5)).toBeNull();
  });

  it('slot header + spec round-trip through the shared memory', () => {
    const bus = WasmBus.create();
    const s = spec(0);
    bus.commitImage(composeSlotImage(s));
    const h = bus.header(0);
    expect(h.seq).toBe(0);
    expect(h.k).toBeGreaterThan(0);
    expect(h.synergy).toBeCloseTo(s.synergy.score, 2);
    expect(JSON.parse(bus.readSpecJSON(0))).toEqual(s);
  });
});

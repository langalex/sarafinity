import { describe, expect, it } from 'vite-plus/test';
import { createObjectIdFactory } from './object-id-factory.ts';
import { SceneStore, layerId, objectId, type PenStroke } from '../scene/index.ts';

function stroke(id: string): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

/** A fixed clock, so the ids a test mints are deterministic. */
function clockAt(ms: number): () => number {
  return () => ms;
}

describe('createObjectIdFactory', () => {
  it('mints a 26-character Crockford base32 id', () => {
    const mint = createObjectIdFactory({ clock: clockAt(0) });
    // ULID shape: 26 chars, alphabet is Crockford base32 (no I, L, O, U).
    expect(mint()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('encodes the timestamp per the ULID spec', () => {
    // The canonical example from the ULID spec: 1469918176385 ms →
    // 01ARYZ6S41. Pinning it proves the first ten characters are a real ULID
    // timestamp and not merely a value that happens to sort, which is what any
    // independent reader (or a future migration) relies on.
    const mint = createObjectIdFactory({ clock: clockAt(1_469_918_176_385), random: () => 0 });
    expect(String(mint()).slice(0, 10)).toBe('01ARYZ6S41');
  });

  it('sorts lexicographically in creation order', () => {
    // The renderer ties paints on `id` by code unit (render/tile-draw-plan.ts),
    // so an id that only sorts by time makes paint order stable across devices.
    // The timestamp occupies the leading characters.
    const early = createObjectIdFactory({ clock: clockAt(1_000) })();
    const late = createObjectIdFactory({ clock: clockAt(2_000) })();
    expect(early < late).toBe(true);
  });

  it('sorts in creation order for ids minted within the same millisecond', () => {
    const mint = createObjectIdFactory({ clock: clockAt(5_000) });
    const first = mint();
    const second = mint();
    const third = mint();
    expect(first < second).toBe(true);
    expect(second < third).toBe(true);
  });

  it('never hands out the same id twice', () => {
    const mint = createObjectIdFactory({ clock: clockAt(0) });
    const ids = new Set(Array.from({ length: 2_000 }, () => mint()));
    expect(ids.size).toBe(2_000);
  });

  it('does not collide with an id a loaded document already uses', () => {
    // A document opened from disk holds ids minted in an earlier session,
    // possibly on another device or in another tab. A ULID has random bits, so
    // re-issuing one is astronomically unlikely; this pins the shape a reader
    // must accept and shows the factory does not consult the store at all.
    const store = new SceneStore();
    store.add(stroke('01ARZ3NDEKTSV4RRFFQ69G5FAV'));

    const mint = createObjectIdFactory({ clock: clockAt(0) });
    const id = mint();

    expect(id).not.toBe('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(() => store.add(stroke(id))).not.toThrow();
  });

  it('mints the same id for the same clock and random source, so a test can pin it', () => {
    const random = (): number => 0.5;
    const first = createObjectIdFactory({ clock: clockAt(1_700_000_000_000), random })();
    const second = createObjectIdFactory({ clock: clockAt(1_700_000_000_000), random })();
    expect(first).toBe(second);
  });

  it('rejects a clock that returned a non-integer millisecond value', () => {
    // A mis-wired clock is a programming error, and a truncated timestamp would
    // silently break the sort order rather than making the mistake obvious.
    const mint = createObjectIdFactory({ clock: () => 1.5 });
    expect(() => mint()).toThrow(/millisecond/);
  });
});

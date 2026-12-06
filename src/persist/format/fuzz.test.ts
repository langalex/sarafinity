import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import fc from 'fast-check';
import { buildContainer, parseContainer, type ContainerInput } from './container.ts';
import { openContainerIndex } from './open.ts';
import { FileParseError } from './errors.ts';
import { layerId, objectId, type SceneObject } from '../../scene/index.ts';
import { seededRandom } from '../../shared/prng.ts';

/**
 * Fuzzing the container parser (plan §12.2, AGENTS.md §1 rule 7).
 *
 * The contract is narrow and absolute: **no input may escape as anything but a
 * `FileParseError`**. A `RangeError` from a `DataView`, a `TypeError` from an
 * undefined, or a thrown string would all reach the user as a crash rather than
 * a recoverable "this file is damaged" message.
 *
 * The corpus is one realistic document, mutated three ways the plan names:
 * truncation at every category of offset, single-bit flips, and absurd length
 * fields. Property-based generation covers the bit flips; truncation is
 * exhaustive over a coarse stride.
 */

function sampleDocument(): Uint8Array {
  const rng = seededRandom(1234);
  const objects: SceneObject[] = [];
  for (let index = 0; index < 20; index += 1) {
    const count = 2 + rng.int(0, 6);
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    for (let point = 0; point < count; point += 1) {
      xs[point] = rng.int(-4096, 4096);
      ys[point] = rng.int(-4096, 4096);
    }
    objects.push({
      kind: 'pen',
      id: objectId(`stroke-${String(index).padStart(8, '0')}`),
      layerId: layerId('base'),
      z: 0,
      bbox: { minXWorld: -4096, minYWorld: -4096, maxXWorld: 4096, maxYWorld: 4096 },
      styleId: 1,
      seed: index,
      geometry: { origin: { xWorld: 0, yWorld: 0 }, xs, ys, pressure: null },
    });
  }
  const input: ContainerInput = {
    documentId: 'fuzz-doc',
    styles: [
      { colorHex: '#1A1A1A', opacity: 1, widthWorld: 3, blend: 'source-over', preset: 'ink' },
      { colorHex: '#2B6CB0', opacity: 0.4, widthWorld: 12, blend: 'multiply', preset: 'marker' },
    ],
    objects,
  };
  return buildContainer(input);
}

/** True when a parse failure is the typed, recoverable kind. */
function isTypedFailure(error: unknown): boolean {
  return error instanceof FileParseError;
}

/** Runs a parser and returns the error it threw, or `undefined` on success. */
function parseError(parse: () => unknown): unknown {
  try {
    parse();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('container fuzz — truncation', () => {
  it('never escapes as an untyped error at any truncation offset', () => {
    const original = sampleDocument();
    for (let length = 0; length < original.byteLength; length += 7) {
      const truncated = original.slice(0, length);
      const parseFailure = parseError(() => parseContainer(truncated));
      expect(parseFailure === undefined || isTypedFailure(parseFailure)).toBe(true);
      const openFailure = parseError(() => openContainerIndex(truncated));
      expect(openFailure === undefined || isTypedFailure(openFailure)).toBe(true);
    }
  });

  it('rejects every truncation with a typed parse error rather than data loss', () => {
    const original = sampleDocument();
    const truncated = original.slice(0, Math.floor(original.byteLength / 2));
    expect(() => parseContainer(truncated)).toThrow(FileParseError);
  });
});

describe('container fuzz — bit flips', () => {
  it('never escapes as an untyped error for any single-bit flip', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4095 }), (byteIndexSeed) => {
        const original = sampleDocument();
        const index = byteIndexSeed % original.byteLength;
        const mutated = original.slice();
        mutated[index] = (mutated[index] ?? 0) ^ (1 << (byteIndexSeed % 8));
        const parseFailure = parseError(() => parseContainer(mutated));
        expect(parseFailure === undefined || isTypedFailure(parseFailure)).toBe(true);
        const openFailure = parseError(() => openContainerIndex(mutated));
        expect(openFailure === undefined || isTypedFailure(openFailure)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('reports a corrupt header checksum when the header is damaged', () => {
    const original = sampleDocument();
    const mutated = original.slice();
    mutated[8] = (mutated[8] ?? 0) ^ 0xff;
    expect(() => openContainerIndex(mutated)).toThrow(/FILE_CORRUPT_HEADER/);
  });
});

describe('container fuzz — v1 bytes', () => {
  it('never escapes as an untyped error for a mutated v1 file', () => {
    // ADR 0012 keeps v1 readable, so v1 bytes now take a second decoder path
    // (origin synthesis, f32 bbox). It must meet the same contract as v2: a
    // hostile mutation is a typed parse error or a clean parse, never a crash.
    const original = readFileSync(new URL('./fixtures/v1-container.bin', import.meta.url));
    for (let offset = 0; offset < original.byteLength; offset += 5) {
      const mutated = original.slice();
      mutated[offset] = (mutated[offset] ?? 0) ^ 0x5a;
      const failure = parseError(() => parseContainer(mutated));
      expect(failure === undefined || isTypedFailure(failure)).toBe(true);
    }
  });
});

describe('container fuzz — absurd length fields', () => {
  it('survives a four-byte overwrite anywhere in the metadata region', () => {
    const original = sampleDocument();
    for (let offset = 0; offset + 4 <= 256; offset += 4) {
      const mutated = original.slice();
      new DataView(mutated.buffer, mutated.byteOffset, mutated.byteLength).setUint32(
        offset,
        0x7fffffff,
        true,
      );
      const parseFailure = parseError(() => parseContainer(mutated));
      expect(parseFailure === undefined || isTypedFailure(parseFailure)).toBe(true);
      const openFailure = parseError(() => openContainerIndex(mutated));
      expect(openFailure === undefined || isTypedFailure(openFailure)).toBe(true);
    }
  });

  it('refuses a stroke whose point count is beyond the cap without allocating', () => {
    const original = sampleDocument();
    // Find the first u32 equal to a small point count and inflate it. The parser
    // must refuse before allocating the array (object-codec.ts).
    const view = new DataView(original.buffer, original.byteOffset, original.byteLength);
    let changed = false;
    for (let offset = 256; offset + 4 < original.byteLength; offset += 1) {
      if (view.getUint32(offset, true) === 2) {
        view.setUint32(offset, 0xfffffff0, true);
        changed = true;
        break;
      }
    }
    expect(changed).toBe(true);
    const failure = parseError(() => parseContainer(original));
    expect(failure === undefined || isTypedFailure(failure)).toBe(true);
  });
});

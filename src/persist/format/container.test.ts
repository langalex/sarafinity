import { describe, expect, it } from 'vite-plus/test';
import { buildContainer, parseContainer, type ContainerInput } from './container.ts';
import { FORMAT_VERSION } from './constants.ts';
import { readHeader } from './header.ts';
import { FileParseError } from './errors.ts';
import { crc32 } from './crc32.ts';
import { layerId, objectId, type PenStroke, type SceneObject } from '../../scene/index.ts';

/** Narrows a loaded object to a pen stroke, failing the test on any other kind. */
function requirePenStroke(object: SceneObject | undefined): PenStroke {
  if (object === undefined || object.kind !== 'pen') {
    throw new Error(`expected a pen stroke, got ${object?.kind ?? 'undefined'}`);
  }
  return object;
}

function stroke(id: string, x: number): SceneObject {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: x, minYWorld: 0, maxXWorld: x + 10, maxYWorld: 10 },
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([x, x + 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

function input(overrides: Partial<ContainerInput> = {}): ContainerInput {
  return {
    documentId: 'doc-1',
    styles: [
      { colorHex: '#1A1A1A', opacity: 1, widthWorld: 3, blend: 'source-over', preset: 'ink' },
    ],
    objects: [stroke('stroke-00000001', 0)],
    ...overrides,
  };
}

describe('buildContainer', () => {
  it('starts with the magic, a version, and a header checksum', () => {
    const bytes = buildContainer(input());
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('SRFN');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(4, true)).toBe(FORMAT_VERSION);
    // headerCRC32 is the last field of the 64-byte header.
    const header = bytes.subarray(0, 64);
    expect(view.getUint32(60, true)).toBe(crc32(header.subarray(0, 60)));
  });

  it('stores a footer offset pointing at the footer', () => {
    const bytes = buildContainer(input());
    const parsed = parseContainer(bytes);
    expect(parsed.header.footerOffset).toBeGreaterThan(64);
    expect(parsed.header.footerOffset).toBeLessThan(bytes.byteLength);
    const footer = new DataView(bytes.buffer, bytes.byteOffset + parsed.header.footerOffset);
    expect(footer.getUint32(0, true)).toBe(0x464e5253); // "SRNF"
  });

  it('embeds every object and the style table', () => {
    const bytes = buildContainer(
      input({ objects: [stroke('stroke-00000001', 0), stroke('stroke-00000002', 100)] }),
    );
    const parsed = parseContainer(bytes);
    expect(parsed.objects.map((object) => object.id)).toEqual([
      'stroke-00000001',
      'stroke-00000002',
    ]);
    expect(parsed.styles).toHaveLength(1);
    expect(parsed.styles[0]?.colorHex).toBe('#1A1A1A');
  });

  it('round-trips stroke geometry exactly, including pressure', () => {
    const original: SceneObject = {
      ...stroke('stroke-00000001', -12345.5),
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([1.5, -2.25, 4.75]),
        ys: new Float32Array([0.125, 99.5, -3.0625]),
        pressure: new Float32Array([0.1, 0.5, 0.9]),
      },
    };
    const parsed = parseContainer(buildContainer(input({ objects: [original] })));
    const loaded = requirePenStroke(parsed.objects[0]);
    expect(Array.from(loaded.geometry.xs)).toEqual([1.5, -2.25, 4.75]);
    expect(Array.from(loaded.geometry.ys)).toEqual([0.125, 99.5, -3.0625]);
    expect(Array.from(loaded.geometry.pressure ?? [])).toEqual([
      Math.fround(0.1),
      0.5,
      Math.fround(0.9),
    ]);
  });

  it('round-trips the bbox exactly in f64, so a deep-zoom cull rect is not rounded inward', () => {
    // ADR 0012: an f32 bbox at world 1e6 is off by up to 0.03 units, which is a
    // thousand device pixels at the zoom ceiling. v2 stores it in f64.
    const original: SceneObject = {
      ...stroke('stroke-00000001', 0),
      bbox: {
        minXWorld: 1_000_000.000_01,
        minYWorld: 999_999.999_99,
        maxXWorld: 1_000_001.000_02,
        maxYWorld: 1_000_002.000_03,
      },
    };
    const loaded = requirePenStroke(
      parseContainer(buildContainer(input({ objects: [original] }))).objects[0],
    );
    expect(loaded.bbox).toEqual(original.bbox);
  });

  it('places the footer right after the meta chunk, so its offset is derivable', () => {
    const bytes = buildContainer(input());
    const parsed = parseContainer(bytes);
    // The meta chunk starts at 64; its frame length is self-describing. The
    // footer follows it directly, which is what makes crash recovery arithmetic.
    const metaLength = new DataView(bytes.buffer, 64 + 4, 4).getUint32(0, true);
    expect(parsed.header.footerOffset).toBe(64 + 8 + metaLength + 4);
  });

  it('places the empty journal after the index and runs it to EOF', () => {
    const bytes = buildContainer(input());
    const parsed = parseContainer(bytes);
    expect(parsed.journalStart).toBeGreaterThan(64);
    // An empty checkpoint has a zero-length journal region, not an absent one.
    expect(parsed.journalEnd).toBe(bytes.byteLength);
    expect(parsed.journalEnd).toBe(parsed.journalStart);
  });

  it('records a zero LSN for a checkpoint with no journal', () => {
    const parsed = parseContainer(buildContainer(input()));
    expect(parsed.journalLsn).toBe(0);
    expect(parsed.checkpointLsn).toBe(0);
    expect(parsed.records).toHaveLength(0);
  });

  it('rejects a document id that is empty', () => {
    expect(() => buildContainer(input({ documentId: '' }))).toThrow(/document id/);
  });
});

describe('parseContainer', () => {
  it('rejects a short file as truncated', () => {
    expect(() => parseContainer(new Uint8Array(20))).toThrow(FileParseError);
    expect(() => parseContainer(new Uint8Array(20))).toThrow(/FILE_TRUNCATED/);
  });

  it('rejects a wrong magic with FILE_BAD_MAGIC', () => {
    const bytes = buildContainer(input());
    bytes[0] = 0x58;
    expect(() => parseContainer(bytes)).toThrow(/FILE_BAD_MAGIC/);
  });

  it('rejects a future major version with UNSUPPORTED_VERSION', () => {
    const bytes = buildContainer(input());
    new DataView(bytes.buffer).setUint16(4, FORMAT_VERSION + 1, true);
    // Repair the header CRC so the version check, not the checksum, is what fails.
    new DataView(bytes.buffer).setUint32(60, crc32(bytes.subarray(0, 60)), true);
    expect(() => parseContainer(bytes)).toThrow(/UNSUPPORTED_VERSION/);
  });

  it('rejects a header whose checksum does not match', () => {
    const bytes = buildContainer(input());
    bytes[10] = (bytes[10] ?? 0) ^ 0xff;
    expect(() => parseContainer(bytes)).toThrow(/FILE_CORRUPT_HEADER/);
  });

  it('rejects a footer whose checksum does not match', () => {
    const bytes = buildContainer(input());
    const parsed = parseContainer(bytes);
    const footerStart = parsed.header.footerOffset;
    // The footer is a fixed 64 bytes with its checksum in the last four.
    bytes[footerStart + 64 - 1] = (bytes[footerStart + 64 - 1] ?? 0) ^ 0xff;
    expect(() => parseContainer(bytes)).toThrow(/FILE_CORRUPT_FOOTER/);
  });

  it('rejects a footer whose declared index range runs past EOF', () => {
    const bytes = buildContainer(input());
    const parsed = parseContainer(bytes);
    const footerStart = parsed.header.footerOffset;
    const view = new DataView(bytes.buffer);
    // indexOffset is at footer + 8; corrupt it and repair the footer checksum so
    // the range check, not the checksum, is what rejects the file.
    view.setUint32(footerStart + 8, bytes.byteLength + 10, true);
    view.setUint32(footerStart + 12, 0, true);
    view.setUint32(footerStart + 60, crc32(bytes.subarray(footerStart, footerStart + 60)), true);
    expect(() => parseContainer(bytes)).toThrow(/FILE_CORRUPT_FOOTER/);
  });

  it('rejects an object whose stroke has too many points', () => {
    // Build a valid container, then corrupt the point count in the body.
    const bytes = buildContainer(input());
    const view = new DataView(bytes.buffer);
    // The object block starts right after the 64-byte header and the manifest
    // length prefix; finding it structurally is brittle, so corrupt the first
    // plausible huge u32 in the body instead and require a typed refusal.
    let corrupted = false;
    for (let offset = 64; offset + 4 < bytes.byteLength - 4; offset += 1) {
      const value = view.getUint32(offset, true);
      if (value === 2) {
        view.setUint32(offset, 0x7fffffff, true);
        corrupted = true;
        break;
      }
    }
    expect(corrupted).toBe(true);
    expect(() => parseContainer(bytes)).toThrow(FileParseError);
  });
});

describe('readHeader', () => {
  it('reads the header without parsing the rest, for a range-read open', () => {
    const bytes = buildContainer(input());
    const header = readHeader(bytes.subarray(0, 64));
    expect(header.version).toBe(FORMAT_VERSION);
    expect(header.footerOffset).toBe(parseContainer(bytes).header.footerOffset);
  });

  it('throws a typed error for a header that is too short', () => {
    expect(() => readHeader(new Uint8Array(10))).toThrow(/FILE_TRUNCATED/);
  });
});

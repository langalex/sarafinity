import { describe, expect, it } from 'vite-plus/test';
import { DEFAULT_STYLE_ID, SceneStore, StyleTable, layerId, objectId } from '../scene/index.ts';
import type { PenStroke } from '../scene/index.ts';
import { buildContainer, parseContainer } from './format/container.ts';
import { containerInputFromScene, loadSceneFromContainer } from './snapshot.ts';

function stroke(id: string, xWorld: number): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: xWorld, minYWorld: 0, maxXWorld: xWorld + 10, maxYWorld: 10 },
    styleId: DEFAULT_STYLE_ID,
    seed: 0,
    geometry: {
      xs: new Float32Array([xWorld, xWorld + 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

function sceneWith(strokes: readonly PenStroke[]): { store: SceneStore; styles: StyleTable } {
  const store = new SceneStore();
  const styles = new StyleTable();
  styles.intern({
    colorHex: '#1A1A1A',
    opacity: 1,
    widthWorld: 3,
    blend: 'source-over',
    preset: 'ink',
  });
  for (const item of strokes) {
    store.add(item);
  }
  return { store, styles };
}

describe('containerInputFromScene', () => {
  it('carries every object and every style row', () => {
    const { store, styles } = sceneWith([stroke('a', 0), stroke('b', 100)]);
    const input = containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 });
    expect(input.documentId).toBe('doc');
    expect(input.objects).toHaveLength(2);
    expect(input.styles).toHaveLength(1);
    expect(input.styles[0]?.colorHex).toBe('#1A1A1A');
  });

  it('rejects a scene holding a style id the table cannot resolve', () => {
    const { store, styles } = sceneWith([{ ...stroke('a', 0), styleId: 99 }]);
    expect(() =>
      containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 }),
    ).toThrow(/style 99/);
  });
});

describe('loadSceneFromContainer', () => {
  it('rebuilds a store whose revision reflects the load', () => {
    const { store, styles } = sceneWith([stroke('a', 0), stroke('b', 50)]);
    const bytes = buildContainer(
      containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 }),
    );
    const parsed = parseContainer(bytes);
    const loaded = loadSceneFromContainer(parsed);
    expect(loaded.store.count()).toBe(2);
    expect(loaded.store.get(objectId('a'))?.id).toBe('a');
    // The style table must contain the row the strokes reference, or the
    // rasterizer reports a missing style and draws nothing.
    expect(loaded.styles.get(DEFAULT_STYLE_ID)?.colorHex).toBe('#1A1A1A');
  });

  it('applies journal records for a remove op over the checkpoint', () => {
    const { store, styles } = sceneWith([stroke('a', 0), stroke('b', 50)]);
    const base = containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 });
    const bytes = buildContainer({
      ...base,
      records: [{ sequence: 1, op: { kind: 'remove', id: objectId('a') } }],
      checkpointLsn: 0,
      journalLsn: 1,
    });
    const loaded = loadSceneFromContainer(parseContainer(bytes));
    expect(loaded.store.get(objectId('a'))).toBeUndefined();
    expect(loaded.store.get(objectId('b'))?.id).toBe('b');
    expect(loaded.replayedRecords).toBe(1);
  });

  it('skips journal records at or below the checkpoint LSN', () => {
    const { store, styles } = sceneWith([stroke('b', 50)]);
    const base = containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 });
    const bytes = buildContainer({
      ...base,
      records: [
        { sequence: 1, op: { kind: 'add', object: stroke('a', 0) } },
        { sequence: 2, op: { kind: 'add', object: stroke('c', 100) } },
      ],
      checkpointLsn: 1,
      journalLsn: 2,
    });
    const loaded = loadSceneFromContainer(parseContainer(bytes));
    // Seq 1 is at the checkpoint and must not be re-applied (idempotent replay).
    expect(loaded.store.count()).toBe(2);
    expect(loaded.replayedRecords).toBe(1);
  });

  it('restores the style table exactly, so a reloaded stroke keeps its colour', () => {
    const store = new SceneStore();
    const styles = new StyleTable();
    const blue = styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    store.add({ ...stroke('a', 0), styleId: blue });
    const bytes = buildContainer(
      containerInputFromScene({ documentId: 'doc', store, styles, checkpointLsn: 0 }),
    );
    const loaded = loadSceneFromContainer(parseContainer(bytes));
    const spec = loaded.styles.get(blue);
    // The manifest stores opacity as float32 (a document-scale value, not money);
    // compare at float32 precision rather than demanding the decimal the user
    // typed survive a binary round-trip.
    expect(spec?.colorHex).toBe('#2B6CB0');
    expect(spec?.opacity).toBeCloseTo(0.4, 6);
    expect(spec?.widthWorld).toBe(12);
    expect(spec?.blend).toBe('multiply');
    expect(spec?.preset).toBe('marker');
  });
});

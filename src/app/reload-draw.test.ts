import { describe, expect, it } from 'vite-plus/test';
import { attachDocument } from './document-session.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';
import type { CameraState } from '../camera/index.ts';
import type { TileKey } from '../render/index.ts';
import type { PenSample } from '../tools/index.ts';
import type { IoClient } from '../persist/index.ts';
import { DocumentStore } from '../persist/index.ts';
import { SceneStore, StyleTable, layerId, objectId, type PenStroke } from '../scene/index.ts';
import { InMemorySettingsStorage, ToolSettingsStore } from '../tool-settings/index.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom + camera.centerWorldX;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom + camera.centerWorldY;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();

  private file(name: string): Uint8Array {
    const bytes = this.files.get(name);
    if (bytes === undefined) {
      throw new Error(`no file ${name}`);
    }
    return bytes;
  }
  async open(document: { name: string }): Promise<number> {
    if (!this.files.has(document.name)) {
      this.files.set(document.name, new Uint8Array(0));
    }
    return this.file(document.name).byteLength;
  }
  async read(document: { name: string }, offset: number, length: number): Promise<Uint8Array> {
    return this.file(document.name).slice(offset, offset + length);
  }
  async append(document: { name: string }, bytes: Uint8Array): Promise<number> {
    const current = this.files.get(document.name) ?? new Uint8Array(0);
    const next = new Uint8Array(current.byteLength + bytes.byteLength);
    next.set(current);
    next.set(bytes, current.byteLength);
    this.files.set(document.name, next);
    return next.byteLength;
  }
  async writeAt(): Promise<number> {
    return 0;
  }
  async truncate(document: { name: string }, length: number): Promise<number> {
    const next = new Uint8Array(length);
    next.set(this.file(document.name).subarray(0, length));
    this.files.set(document.name, next);
    return next.byteLength;
  }
  async close(): Promise<void> {}
  async exists(document: { name: string }): Promise<boolean> {
    return this.files.has(document.name);
  }
  async delete(document: { name: string }): Promise<void> {
    this.files.delete(document.name);
  }
  async list(): Promise<readonly string[]> {
    return [...this.files.keys()];
  }
  async persist(): Promise<boolean> {
    return true;
  }
  async estimate(): Promise<{ usageBytes: number; quotaBytes: number }> {
    return { usageBytes: 0, quotaBytes: 0 };
  }
  dispose(): void {}
}

/**
 * A stroke persisted by an earlier session.
 *
 * The id is the *legacy* counter form the previous build minted — a ULID
 * factory must neither re-issue it nor care about its shape, because a document
 * written by that build still has to open. The other reload tests use a
 * current-shape id, minted by the same factory the app uses.
 */
function persistedStroke(): PenStroke {
  return {
    kind: 'pen',
    id: objectId('stroke-00000001'),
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

/** A session whose rasterized tiles are discarded, as the app's would be cached. */
function session(): DrawingSession {
  return createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer: { rasterize: (_tile: TileKey) => ({}) },
    onTile: () => undefined,
  });
}

/**
 * A session with an editable settings store, so a test can change the pen's
 * colour *after* the document has been created and checkpointed.
 */
function sessionWithSettings(): { drawing: DrawingSession; settings: ToolSettingsStore } {
  const settings = new ToolSettingsStore(new InMemorySettingsStorage());
  const drawing = createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer: { rasterize: (_tile: TileKey) => ({}) },
    onTile: () => undefined,
    settings,
  });
  return { drawing, settings };
}

/** Chooses the blue marker at 12 px, the style the reported bug lost. */
function pickBlue(settings: ToolSettingsStore): void {
  settings.setColor('pen', '#2B6CB0');
  settings.setPreset('pen', 'marker');
  settings.setWidth('pen', 12);
}

/** Draws one stroke and returns it, for a test that wants its id or style. */
function drawOne(sessionToDraw: DrawingSession): PenStroke {
  draw(sessionToDraw);
  const strokes = sessionToDraw.store.queryVisible({
    minXWorld: -1_000_000,
    minYWorld: -1_000_000,
    maxXWorld: 1_000_000,
    maxYWorld: 1_000_000,
  });
  // The most recently added stroke, not the first: a test may draw after a load.
  const stroke = strokes[strokes.length - 1];
  if (stroke === undefined) {
    throw new Error('drawOne: the gesture committed no stroke');
  }
  return stroke;
}

/** Draws one committed stroke through the router, like a pointer gesture. */
function draw(sessionToDraw: DrawingSession): void {
  sessionToDraw.router.pointerDown({ id: 1, xPx: 400, yPx: 400, pointerType: 'pen', isDown: true });
  sessionToDraw.router.pointerMove({
    id: 1,
    xPx: 460,
    yPx: 420,
    pointerType: 'pen',
    isDown: true,
    coalesced: [],
  });
  sessionToDraw.router.pointerUp({ id: 1, xPx: 520, yPx: 440, pointerType: 'pen', isDown: false });
}

describe('drawing after a reload', () => {
  it('commits a stroke whose id does not collide with the loaded document', async () => {
    const io = new MemoryIo();
    // Seed a document holding the ids a first session would have minted.
    const seededStore = new SceneStore();
    const seededStyles = new StyleTable();
    seededStyles.intern({
      colorHex: '#1A1A1A',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    seededStore.add(persistedStroke());
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seededStore,
      styles: seededStyles,
    });

    const drawing = session();
    const attached = await attachDocument({
      io,
      store: drawing.store,
      styles: drawing.styles,
      now: () => 0,
    });

    expect(drawing.store.count()).toBe(1);
    // The reported crash: the first post-reload stroke reused an id the loaded
    // document already held. Ids are now time-sortable ULIDs, so a fresh session
    // cannot re-issue one — and this document's legacy `stroke-00000001` still
    // opens.
    expect(() => draw(drawing)).not.toThrow();
    expect(drawing.store.count()).toBe(2);
    attached?.dispose();
  });

  it('keeps a stroke drawn during the async open and the loaded document together', async () => {
    // The real boot order: the session is drawable immediately and the document
    // attaches later. The two sources mint ids independently (a ULID has random
    // bits), so the load neither throws on a collision nor drops the earlier
    // stroke: both pieces of ink survive.
    const io = new MemoryIo();
    const seededStore = new SceneStore();
    const seededStyles = new StyleTable();
    seededStyles.intern({
      colorHex: '#1A1A1A',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    seededStore.add(persistedStroke());
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seededStore,
      styles: seededStyles,
    });

    const drawing = session();
    draw(drawing);
    expect(drawing.store.count()).toBe(1);

    const attached = await attachDocument({
      io,
      store: drawing.store,
      styles: drawing.styles,
      now: () => 0,
    });
    // The stroke drawn during the open and the document's stroke both survive:
    // they share no id, so the load adds to the scene rather than dropping one.
    expect(drawing.store.count()).toBe(2);
    expect(drawing.store.get(objectId('stroke-00000001'))).toBeDefined();
    expect(() => draw(drawing)).not.toThrow();
    expect(drawing.store.count()).toBe(3);
    attached?.dispose();
  });
});

describe('drawing styles after a reload', () => {
  it('restores a stroke drawn with a colour the checkpoint manifest never saw', async () => {
    // The reported "lines have the wrong colour" bug. The document is created
    // at boot with the fresh-install black ink in its manifest; the user then
    // picks blue, and that stroke is journaled as an `add` **after** the
    // checkpoint. The manifest cannot have the blue row, so the row has to
    // travel with the journal record or the reloaded stroke resolves to black.
    const io = new MemoryIo();
    const { drawing: first, settings } = sessionWithSettings();
    const attached = await attachDocument({
      io,
      store: first.store,
      styles: first.styles,
      now: () => 0,
    });
    // The colour change happens after the checkpoint is on disk.
    pickBlue(settings);
    const stroke = drawOne(first);
    // The stroke cannot be journaled (its style row is not in the manifest), so
    // the flush has to checkpoint it in. Await the work the write started, not
    // only the call that started it.
    await attached?.persistence.flush();
    await attached?.persistence.whenIdle();

    // Reload into a fresh session, exactly as a page reload would.
    const second = session();
    await attachDocument({ io, store: second.store, styles: second.styles, now: () => 0 });

    expect(stroke.kind).toBe('pen');
    const reloaded = second.store.get(stroke.id);
    expect(reloaded).toBeDefined();
    const resolved = second.styles.get(reloaded?.styleId ?? -1);
    // A missing row makes the rasterizer draw nothing; the wrong row paints the
    // boot-time black at the boot-time width. Either is the reported symptom.
    expect(resolved?.colorHex).toBe('#2B6CB0');
    expect(resolved?.widthWorld).toBe(12);
    expect(resolved?.preset).toBe('marker');
  });
});

/**
 * The gallery route's controller (ADR 0018).
 *
 * `/` still opens a drawing immediately; `?view=gallery` is a separate boot that
 * reads the catalog, shows previews, and navigates back into the editor. The two
 * routes do not share a live scene, which is why opening an image is a
 * navigation rather than an in-place document swap.
 *
 * The controller owns the catalog and the I/O client. The screen owns only its
 * armed-delete view state. That split keeps `ui` free of persistence imports and
 * keeps the DOM replaceable in a test.
 */

import type { CatalogEntry, IoClient } from '../persist/index.ts';
import {
  CATALOG_FILE_NAME,
  DocumentCatalog,
  StorageAccessError,
  formatFileError,
  startIoWorker,
} from '../persist/index.ts';
import { mountGalleryScreen, type GalleryCardView, type GalleryScreenHandle } from '../ui/index.ts';
import { createDocumentIdFactory } from './document-id.ts';
import { createCatalogDateFormatter, type CatalogDateFormatter } from './gallery-view.ts';

/** What the gallery needs from the app shell. */
export interface GalleryAppOptions {
  readonly root: HTMLElement;
  /** Overrides the worker; a test passes a memory client. */
  readonly io?: IoClient;
  /** Wall-clock epoch milliseconds for dates and new ids. */
  readonly wallClock?: () => number;
  /** Navigation seam; defaults to `location.assign`. */
  readonly navigate?: (url: string) => void;
  /** Random source for new document ids; tests inject one. */
  readonly random?: () => number;
}

/** The gallery's lifetime handle. */
export interface GalleryAppHandle {
  dispose(): void;
}

/**
 * Mounts the gallery and starts loading the catalog.
 *
 * @param options - Mount point, clocks, and optional test seams.
 * @returns A handle that stops the worker and removes the DOM.
 */
export function createGalleryApp(options: GalleryAppOptions): GalleryAppHandle {
  const wallClock = options.wallClock ?? ((): number => Date.now());
  const navigate = options.navigate ?? navigateWithLocation;
  const ownsIo = options.io === undefined;
  const io = options.io ?? startIoWorker();
  if (io === undefined) {
    return mountUnavailable(options.root);
  }

  const catalog = new DocumentCatalog({ io, now: wallClock });
  const formatDate = createCatalogDateFormatter();
  let entries: readonly CatalogEntry[] = [];
  let screen: GalleryScreenHandle;
  const refresh = async (message?: string): Promise<void> => {
    try {
      entries = await catalog.list();
      renderCards(screen, entries, formatDate, message);
    } catch (error) {
      screen.render({ kind: 'error', message: describeError(error, 'Images') });
    }
  };
  const deleteImage = (id: string): void => {
    void deleteEntry({ id, entries, io, catalog, refresh, formatDate });
  };
  const leaveGallery = (url: string): void => {
    // Release the catalog before the next page opens it. iPad can start the next
    // page before this page's worker is torn down, and OPFS grants one exclusive
    // handle per file, so the arriving page would otherwise be refused.
    void releaseCatalog(io).then(() => {
      navigate(url);
    });
  };

  screen = mountGalleryScreen({
    parent: options.root,
    onOpen: (id) => {
      leaveGallery(`?doc=${encodeURIComponent(id)}`);
    },
    onNew: () => {
      leaveGallery(newImageUrl(wallClock, options.random));
    },
    onDelete: deleteImage,
  });
  screen.render({ kind: 'loading' });
  void refresh(saveWarning());

  return {
    dispose: (): void => {
      screen.dispose();
      if (ownsIo) {
        io.dispose();
      }
    },
  };
}

/** The default navigation, kept as a named function for the test seam. */
function navigateWithLocation(url: string): void {
  window.location.assign(url);
}

/**
 * Closes the catalog so the next page can open it.
 *
 * Best effort: the page is navigating away and the worker teardown releases the
 * handle anyway, so a failed close must not strand the user in the gallery.
 */
async function releaseCatalog(io: IoClient): Promise<void> {
  try {
    await io.close({ name: CATALOG_FILE_NAME });
  } catch (error) {
    void error;
  }
}

/** Shows the gallery's storage-unavailable state and returns its handle. */
function mountUnavailable(root: HTMLElement): GalleryAppHandle {
  const noop = (): void => undefined;
  const screen = mountGalleryScreen({
    parent: root,
    onOpen: noop,
    onNew: noop,
    onDelete: noop,
  });
  screen.render({ kind: 'error', message: formatFileError('Images', 'STORAGE_UNAVAILABLE', '') });
  return { dispose: () => screen.dispose() };
}

/** Renders a loaded catalog, or the error its load produced. */
function renderCards(
  screen: GalleryScreenHandle,
  entries: readonly CatalogEntry[],
  formatDate: CatalogDateFormatter,
  message?: string,
): void {
  screen.render({
    kind: 'ready',
    cards: entries.map((entry) => toCard(entry, formatDate)),
    ...(message === undefined ? {} : { message }),
  });
}

/** Builds the `new=1` route for a freshly minted document id. */
function newImageUrl(clock: () => number, random: (() => number) | undefined): string {
  const mint = createDocumentIdFactory({
    clock,
    ...(random === undefined ? {} : { random }),
  });
  return `?doc=${encodeURIComponent(mint())}&new=1`;
}

/** The warning carried over from a failed save on the drawing route. */
function saveWarning(): string | undefined {
  return new URLSearchParams(window.location.search).has('saveFailed')
    ? 'Your last changes may not have been saved.'
    : undefined;
}

/** Deletes one image's file first, then its catalog row. */
async function deleteEntry(args: {
  readonly id: string;
  readonly entries: readonly CatalogEntry[];
  readonly io: IoClient;
  readonly catalog: DocumentCatalog;
  readonly refresh: (message?: string) => Promise<void>;
  readonly formatDate: CatalogDateFormatter;
}): Promise<void> {
  const { id, entries, io, catalog, refresh, formatDate } = args;
  const entry = entries.find((item) => item.id === id);
  if (entry === undefined) {
    await refresh('That image is no longer in the gallery.');
    return;
  }
  try {
    await io.delete({ name: entry.name });
    await catalog.remove(id);
    await refresh();
  } catch (error) {
    await refresh(
      `Could not delete the image created ${formatDate(entry.createdAtMs)}. ${describeError(
        error,
        entry.name,
      )}`,
    );
  }
}

/** Maps a catalog row to the screen's view model. */
function toCard(entry: CatalogEntry, formatDate: CatalogDateFormatter): GalleryCardView {
  return {
    id: entry.id,
    previewDataUrl: entry.previewDataUrl,
    createdLabel: formatDate(entry.createdAtMs),
    createdDateTime: new Date(entry.createdAtMs).toISOString(),
    lastAccessedLabel: formatDate(entry.lastAccessedAtMs),
    lastAccessedDateTime: new Date(entry.lastAccessedAtMs).toISOString(),
  };
}

/** Turns a storage failure into a user-facing sentence, never a raw exception. */
function describeError(error: unknown, fileName: string): string {
  if (error instanceof StorageAccessError) {
    return formatFileError(fileName, error.code, error.detail);
  }
  return `${fileName} could not be loaded. Try reloading the gallery.`;
}

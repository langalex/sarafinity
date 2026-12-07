/**
 * The gallery screen: a full-page list of image cards (ADR 0018).
 *
 * This module renders and owns only *view* state. Reading the catalog, deleting
 * files, and navigating are callbacks supplied by `app/gallery-app.ts`, because
 * `ui` may not import persistence (AGENTS.md §7). The card's delete confirmation
 * lives in `gallery-card.ts`.
 *
 * Accessibility choices that shape the markup:
 *
 * - The preview is itself a real `<button>`: tapping or clicking an image opens
 *   it. Its name includes both dates, so a screen reader announces "Open image
 *   created …", not "Open" eight times, even though images carry no titles.
 * - Delete is a two-step action: the first press replaces it with an explicit
 *   "Delete?" confirmation and a cancel, and moves focus to the confirmation.
 *   The second press opens a modal `<dialog>`; only confirming there deletes.
 *   The dialog is the native element, so Escape and focus containment come from
 *   the browser rather than a hand-rolled overlay.
 * - All targets are at least 48×48 pt and the focus ring is visible.
 * - Dates are text, not colour or position, so they survive a monochrome mode.
 */

import { createGalleryCard } from './gallery-card.ts';
import { GALLERY_CSS } from './gallery-screen-css.ts';
import type {
  GalleryScreenHandle,
  GalleryScreenOptions,
  GalleryScreenState,
} from './gallery-types.ts';

export type {
  GalleryCardView,
  GalleryScreenHandle,
  GalleryScreenOptions,
  GalleryScreenState,
} from './gallery-types.ts';

/**
 * Mounts the gallery; the caller renders the first state.
 *
 * @param options - Mount point and controller callbacks.
 * @returns A handle that removes the screen and its listener.
 */
export function mountGalleryScreen(options: GalleryScreenOptions): GalleryScreenHandle {
  const { parent } = options;
  const style = document.createElement('style');
  style.textContent = GALLERY_CSS;

  const screen = document.createElement('main');
  screen.className = 'gallery-screen';
  screen.setAttribute('aria-labelledby', 'gallery-title');

  const header = createHeader(options.onNew);
  const status = document.createElement('p');
  status.className = 'gallery-status';
  status.setAttribute('role', 'status');

  const grid = document.createElement('section');
  grid.className = 'gallery-grid';
  grid.setAttribute('aria-label', 'Images');

  screen.append(header, status, grid);
  parent.replaceChildren(style, screen);

  return {
    render(state: GalleryScreenState): void {
      renderState({ status, grid }, state, options);
    },
    dispose(): void {
      style.remove();
      screen.remove();
    },
  };
}

/** The title and "New image" action; the only listener outside a card. */
function createHeader(onNew: () => void): HTMLElement {
  const header = document.createElement('header');
  header.className = 'gallery-header';
  const title = document.createElement('h1');
  title.className = 'gallery-title';
  title.id = 'gallery-title';
  title.textContent = 'Images';
  const newButton = document.createElement('button');
  newButton.type = 'button';
  newButton.className = 'gallery-new';
  newButton.textContent = 'New image';
  newButton.addEventListener('click', () => {
    onNew();
  });
  header.append(title, newButton);
  return header;
}

/** The parts of the screen a render replaces. */
interface GalleryElements {
  readonly status: HTMLElement;
  readonly grid: HTMLElement;
}

/** Renders one state into the persistent shell. */
function renderState(
  elements: GalleryElements,
  state: GalleryScreenState,
  options: GalleryScreenOptions,
): void {
  const { status, grid } = elements;
  status.textContent =
    state.kind === 'error' ? state.message : state.kind === 'ready' ? (state.message ?? '') : '';
  grid.replaceChildren();
  if (state.kind === 'loading') {
    grid.append(emptyMessage('Loading images…'));
    return;
  }
  if (state.kind === 'error') {
    return;
  }
  if (state.cards.length === 0) {
    grid.append(emptyMessage('No images yet. Create one to start drawing.'));
    return;
  }
  for (const card of state.cards) {
    grid.append(createGalleryCard(card, options));
  }
}

/** A centred, non-interactive message inside the grid. */
function emptyMessage(text: string): HTMLElement {
  const message = document.createElement('p');
  message.className = 'gallery-empty';
  message.textContent = text;
  return message;
}

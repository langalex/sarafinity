/**
 * One gallery card: preview, dates, open, and the two-step delete.
 *
 * The card owns only its local confirmation state. Deletion itself goes through
 * the controller, which is the only place that touches storage.
 */

import type { GalleryCardView, GalleryScreenOptions } from './gallery-types.ts';

/**
 * Builds one card.
 *
 * @param card - The image to show.
 * @param options - The controller callbacks.
 * @returns The card element.
 */
export function createGalleryCard(
  card: GalleryCardView,
  options: GalleryScreenOptions,
): HTMLElement {
  const article = document.createElement('article');
  article.className = 'gallery-card';
  article.dataset['documentId'] = card.id;

  article.append(createPreview(card));

  const meta = document.createElement('div');
  meta.className = 'gallery-meta';
  const heading = document.createElement('h2');
  heading.className = 'gallery-card-title';
  heading.textContent = card.title;
  const dates = document.createElement('p');
  dates.className = 'gallery-dates';
  dates.textContent = `Created ${card.createdLabel} · Opened ${card.lastAccessedLabel}`;
  meta.append(heading, dates);

  const actions = document.createElement('div');
  actions.className = 'gallery-actions';
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'gallery-delete';
  deleteButton.textContent = 'Delete';
  deleteButton.setAttribute('aria-label', `Delete ${describe(card)}`);
  deleteButton.addEventListener('click', () => {
    showConfirmation({ actions, card, options, deleteButton });
  });

  actions.append(createOpenButton(card, options), deleteButton);
  article.append(meta, actions);
  return article;
}

/** The preview image, or a labelled placeholder when none has been captured. */
function createPreview(card: GalleryCardView): HTMLElement {
  if (card.previewDataUrl === null) {
    const placeholder = document.createElement('div');
    placeholder.className = 'gallery-preview-empty';
    placeholder.textContent = 'No preview yet';
    return placeholder;
  }
  const image = document.createElement('img');
  image.className = 'gallery-preview';
  image.src = card.previewDataUrl;
  image.alt = `Preview of ${card.title}`;
  return image;
}

/** The Open button, with a name that distinguishes same-titled images. */
function createOpenButton(card: GalleryCardView, options: GalleryScreenOptions): HTMLButtonElement {
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'gallery-open';
  open.textContent = 'Open';
  open.setAttribute('aria-label', `Open ${describe(card)}`);
  open.addEventListener('click', () => {
    options.onOpen(card.id);
  });
  return open;
}

/** `title, created date`; the date disambiguates the default "Untitled" title. */
function describe(card: GalleryCardView): string {
  return `${card.title}, created ${card.createdLabel}`;
}

/** The pieces a confirmation needs; bundled to stay within the parameter limit. */
interface ConfirmationOptions {
  readonly actions: HTMLElement;
  readonly card: GalleryCardView;
  readonly options: GalleryScreenOptions;
  readonly deleteButton: HTMLButtonElement;
}

/** Replaces the delete button with an explicit confirmation pair. */
function showConfirmation(context: ConfirmationOptions): void {
  const { actions, card, options, deleteButton } = context;
  const open = createOpenButton(card, options);

  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'gallery-confirm';
  confirm.textContent = 'Delete?';
  confirm.setAttribute('aria-label', `Confirm delete ${describe(card)}`);
  confirm.addEventListener('click', () => {
    // The confirmation is spent on one press; the controller re-renders after
    // the delete, and a failure leaves the card visible for a fresh attempt.
    confirm.disabled = true;
    options.onDelete(card.id);
  });

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'gallery-cancel';
  cancel.textContent = 'Cancel';
  cancel.setAttribute('aria-label', `Cancel delete ${describe(card)}`);
  cancel.addEventListener('click', () => {
    actions.replaceChildren(open, deleteButton);
    deleteButton.focus();
  });

  actions.replaceChildren(open, confirm, cancel);
  confirm.focus();
}

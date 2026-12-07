/**
 * One gallery card: preview (the open target), dates, and the two-step delete.
 *
 * The card owns only its local confirmation state. Deletion itself goes through
 * the controller, which is the only place that touches storage.
 */

import type { GalleryCardView, GalleryScreenOptions } from './gallery-types.ts';
import { openConfirmDialog } from './confirm-dialog.ts';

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

  const preview = createPreviewButton(card, options);
  article.append(preview);

  const meta = document.createElement('div');
  meta.className = 'gallery-meta';
  const dates = document.createElement('div');
  dates.className = 'gallery-dates';
  dates.append(
    createDateLine('opened', card.lastAccessedDateTime, `Opened ${card.lastAccessedLabel}`),
    createDateLine('created', card.createdDateTime, `Created ${card.createdLabel}`),
  );
  meta.append(dates);

  const actions = document.createElement('div');
  actions.className = 'gallery-actions';
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'gallery-delete';
  deleteButton.textContent = 'Delete';
  deleteButton.setAttribute('aria-label', `Delete ${describe(card)}`);
  deleteButton.addEventListener('click', () => {
    showConfirmation({ actions, card, options, deleteButton, preview });
  });

  actions.append(deleteButton);
  article.append(meta, actions);
  return article;
}

/** One stacked date line; `<time>` keeps the instant machine-readable. */
function createDateLine(
  kind: 'created' | 'opened',
  dateTime: string,
  text: string,
): HTMLTimeElement {
  const line = document.createElement('time');
  line.className = `gallery-${kind}`;
  line.dateTime = dateTime;
  line.textContent = text;
  return line;
}

/**
 * The preview is the open control: tapping or clicking it opens the image.
 *
 * It is a real `<button>` rather than a click handler on the `<article>` so
 * keyboard and screen-reader users get the same affordance as a pointer, and
 * so the Delete button stays an independent target.
 */
function createPreviewButton(
  card: GalleryCardView,
  options: GalleryScreenOptions,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gallery-preview-button';
  button.setAttribute('aria-label', `Open ${describe(card)}`);
  button.append(createPreview(card));
  button.addEventListener('click', () => {
    options.onOpen(card.id);
  });
  return button;
}

/** The preview image, or a labelled placeholder when none has been captured. */
function createPreview(card: GalleryCardView): HTMLElement {
  if (card.previewDataUrl === null) {
    // A span, not a div: the preview lives inside a <button>, whose content
    // model is phrasing content.
    const placeholder = document.createElement('span');
    placeholder.className = 'gallery-preview-empty';
    placeholder.textContent = 'No preview yet';
    return placeholder;
  }
  const image = document.createElement('img');
  image.className = 'gallery-preview';
  image.src = card.previewDataUrl;
  image.alt = `Preview of the image created ${card.createdLabel}, last opened ${card.lastAccessedLabel}`;
  return image;
}

/** Both dates, so controls stay distinguishable now that images have no title. */
function describe(card: GalleryCardView): string {
  return `image created ${card.createdLabel}, last opened ${card.lastAccessedLabel}`;
}

/** The pieces a confirmation needs; bundled to stay within the parameter limit. */
interface ConfirmationOptions {
  readonly actions: HTMLElement;
  readonly card: GalleryCardView;
  readonly options: GalleryScreenOptions;
  readonly deleteButton: HTMLButtonElement;
  readonly preview: HTMLButtonElement;
}

/** Replaces the card's actions with an explicit confirmation pair. */
function showConfirmation(context: ConfirmationOptions): void {
  const { actions, card, options, deleteButton, preview } = context;
  preview.disabled = true;

  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'gallery-confirm';
  confirm.textContent = 'Delete?';
  confirm.setAttribute('aria-label', `Confirm delete ${describe(card)}`);
  confirm.addEventListener('click', () => {
    // The inline confirmation only arms the action; the modal dialog is the
    // commit step. Both are required so a stray tap cannot delete an image.
    confirm.disabled = true;
    void openConfirmDialog({
      title: 'Delete this image?',
      message: `This permanently deletes the image created ${card.createdLabel} and last opened ${card.lastAccessedLabel}. This cannot be undone.`,
      confirmLabel: 'Delete image',
      cancelLabel: 'Cancel',
    }).then((confirmed) => {
      if (confirmed) {
        options.onDelete(card.id);
        return;
      }
      restoreActions({ actions, deleteButton, preview });
    });
  });

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'gallery-cancel';
  cancel.textContent = 'Cancel';
  cancel.setAttribute('aria-label', `Cancel delete ${describe(card)}`);
  cancel.addEventListener('click', () => {
    restoreActions({ actions, deleteButton, preview });
  });

  // The preview is disabled while the confirmation is armed: the only available
  // actions are the destructive one and its escape hatch.
  actions.replaceChildren(confirm, cancel);
  confirm.focus();
}

/** Returns the card to its resting state after a cancelled deletion. */
function restoreActions(context: Omit<ConfirmationOptions, 'card' | 'options'>): void {
  const { actions, deleteButton, preview } = context;
  preview.disabled = false;
  actions.replaceChildren(deleteButton);
  deleteButton.focus();
}

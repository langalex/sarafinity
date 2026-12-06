/**
 * A one-shot confirmation dialog for destructive actions.
 *
 * Built on the native `<dialog>` element and `showModal()`: the browser supplies
 * the top layer, focus containment, an inert background, and Escape handling.
 * A hand-rolled overlay would have to reproduce all four, and the gallery's
 * delete path is exactly the place where a focus escape is dangerous.
 *
 * The dialog is mounted on `document.body`, not inside the card, so replacing
 * the card's actions cannot remove the element while it is open.
 */

/** Text for one confirmation. */
export interface ConfirmDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
}

/** The elements the open/close wiring needs. */
interface DialogParts {
  readonly dialog: HTMLDialogElement;
  readonly cancel: HTMLButtonElement;
  readonly confirm: HTMLButtonElement;
}

let nextDialogId = 0;

/**
 * Opens a modal confirmation and resolves when it closes.
 *
 * @param options - Title, body, and both button labels.
 * @returns `true` when confirmed; `false` on cancel, Escape, or dismissal.
 */
export function openConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const parts = buildDialog(options);
  const result = waitForChoice(parts);
  document.body.append(parts.dialog);
  parts.dialog.showModal();
  // The safe action takes focus: a stray Enter must not delete the image.
  parts.cancel.focus();
  return result;
}

/** Builds the dialog and its buttons without mounting it. */
function buildDialog(options: ConfirmDialogOptions): DialogParts {
  nextDialogId += 1;
  const titleId = `confirm-dialog-title-${nextDialogId}`;
  const messageId = `confirm-dialog-message-${nextDialogId}`;

  const dialog = document.createElement('dialog');
  dialog.className = 'gallery-confirm-dialog';
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.setAttribute('aria-describedby', messageId);

  const title = document.createElement('h2');
  title.id = titleId;
  title.className = 'gallery-confirm-heading';
  title.textContent = options.title;

  const message = document.createElement('p');
  message.id = messageId;
  message.className = 'gallery-confirm-message';
  message.textContent = options.message;

  const actions = document.createElement('div');
  actions.className = 'gallery-confirm-actions';
  const cancel = createButton('gallery-dialog-cancel', options.cancelLabel);
  const confirm = createButton('gallery-dialog-confirm', options.confirmLabel);
  actions.append(cancel, confirm);
  dialog.append(title, message, actions);
  return { dialog, cancel, confirm };
}

/** Resolves once the dialog closes, with the chosen outcome. */
function waitForChoice(parts: DialogParts): Promise<boolean> {
  const { dialog, cancel, confirm } = parts;
  return new Promise<boolean>((resolve) => {
    let confirmed = false;
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(confirmed);
      },
      { once: true },
    );
    cancel.addEventListener('click', () => {
      dialog.close();
    });
    confirm.addEventListener('click', () => {
      confirmed = true;
      dialog.close();
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      dialog.close();
    });
  });
}

/** One dialog button; the class carries the visual weight. */
function createButton(className: string, label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

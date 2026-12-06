/**
 * The gallery's view vocabulary.
 *
 * Kept apart from the DOM builders so `gallery-screen.ts` and
 * `gallery-card.ts` can share it without importing each other.
 */

/** One image as the gallery needs to show it. */
export interface GalleryCardView {
  readonly id: string;
  readonly previewDataUrl: string | null;
  /** Formatted in the browser's locale. */
  readonly createdLabel: string;
  /** Machine-readable ISO 8601 instant for the `<time datetime>` attribute. */
  readonly createdDateTime: string;
  /** Formatted in the browser's locale. */
  readonly lastAccessedLabel: string;
  /** Machine-readable ISO 8601 instant for the `<time datetime>` attribute. */
  readonly lastAccessedDateTime: string;
}

/** What the screen is showing. */
export type GalleryScreenState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly cards: readonly GalleryCardView[];
      /** An action failure or a save warning; empty when healthy. */
      readonly message?: string;
    };

/** Callbacks the controller supplies. */
export interface GalleryScreenOptions {
  readonly parent: HTMLElement;
  readonly onOpen: (id: string) => void;
  readonly onNew: () => void;
  readonly onDelete: (id: string) => void;
}

/** What the controller can ask the screen to do. */
export interface GalleryScreenHandle {
  render(state: GalleryScreenState): void;
  dispose(): void;
}

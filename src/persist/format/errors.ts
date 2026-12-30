/**
 * Typed file errors and their user-facing messages (AGENTS.md §4).
 *
 * The distinction that matters to a caller: a **parse** error means the bytes
 * are not a valid container (corrupt, truncated, or from a newer version) and
 * the document could not be opened; an **I/O** error means the platform refused
 * a read or write (quota, permission, missing file) and the operation can be
 * retried or surfaced. Both are expected failures, so both are values, not
 * exceptions.
 *
 * This module is pure and imports nothing, so the parser, the worker, and the
 * app can share one error vocabulary.
 */

/** Why a container could not be parsed or validated. */
export type FileParseErrorCode =
  | 'FILE_BAD_MAGIC'
  | 'FILE_TRUNCATED'
  | 'FILE_BAD_FIELD'
  | 'FILE_CORRUPT_HEADER'
  | 'FILE_CORRUPT_FOOTER'
  | 'FILE_CORRUPT_INDEX'
  | 'FILE_CORRUPT_JOURNAL'
  | 'FILE_BAD_VERSION'
  | 'UNSUPPORTED_VERSION';

/** Why a storage operation failed. */
export type StorageErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_NOT_FOUND'
  | 'STORAGE_PERMISSION_DENIED'
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'STORAGE_IO_FAILED'
  | 'STORAGE_LOCKED';

/** Every error code crossing the persistence boundary. */
export type FileErrorCode = FileParseErrorCode | StorageErrorCode;

/** A parse or I/O failure with a stable machine code and a detail string. */
export class FileParseError extends Error {
  readonly code: FileParseErrorCode;
  readonly detail: string;

  /**
   * @param code - The stable failure code.
   * @param detail - Human-readable context for logs; not shown raw to a user.
   */
  constructor(code: FileParseErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'FileParseError';
    this.code = code;
    this.detail = detail;
  }
}

/** A storage failure, carrying the operation that failed in its detail. */
export class StorageAccessError extends Error {
  readonly code: StorageErrorCode;
  readonly detail: string;

  /**
   * @param code - The stable failure code.
   * @param detail - The operation and platform message, for logs.
   */
  constructor(code: StorageErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'StorageAccessError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Builds the message a user sees for a failed open (AGENTS.md §4).
 *
 * Every message names the file and the next action. Raw exception text never
 * reaches the UI: a user cannot act on "DataView offset is outside the bounds",
 * but they can act on "the file is corrupt — try recovering a copy".
 *
 * @param fileName - The document the user tried to open.
 * @param code - The failure code.
 * @param detail - Technical detail for the action sentence, when useful.
 * @returns A user-facing sentence.
 */
export function formatFileError(fileName: string, code: FileErrorCode, detail: string): string {
  const template = MESSAGES[code] ?? MESSAGES.FILE_BAD_FIELD;
  return template.replaceAll('{file}', fileName).replaceAll('{detail}', detail);
}

/**
 * One message per code, as a table rather than a switch.
 *
 * A lookup keeps the function's complexity constant as codes are added
 * (AGENTS.md §6) and makes "is every code handled?" a data question: the table's
 * type is a total `Record`, so a new code is a compile error here.
 */
const MESSAGES: Record<FileErrorCode, string> = {
  FILE_BAD_MAGIC: '{file} is not a Sarafinity document. Open a .srfn file.',
  UNSUPPORTED_VERSION: '{file} was saved by a newer version of the app. Update the app to open it.',
  FILE_BAD_VERSION: '{file} has an unreadable format version ({detail}).',
  FILE_CORRUPT_INDEX: '{file} appears to be corrupt ({detail}). Try opening the recovery copy.',
  FILE_CORRUPT_FOOTER: '{file} appears to be corrupt ({detail}). Try opening the recovery copy.',
  FILE_CORRUPT_HEADER: '{file} appears to be corrupt ({detail}). Try opening the recovery copy.',
  FILE_CORRUPT_JOURNAL: '{file} appears to be corrupt ({detail}). Try opening the recovery copy.',
  FILE_TRUNCATED:
    '{file} is incomplete — it may have been interrupted while saving. Try the recovery copy.',
  FILE_BAD_FIELD: '{file} could not be read ({detail}).',
  STORAGE_QUOTA_EXCEEDED:
    'There is no room left on this device. Free some space or export the document.',
  STORAGE_PERMISSION_DENIED:
    'The app is not allowed to use storage on this device. Check the browser site settings.',
  STORAGE_NOT_FOUND: '{file} is no longer in app storage. It may have been deleted.',
  STORAGE_LOCKED: 'This document is open in another tab. Close the other tab and try again.',
  STORAGE_UNAVAILABLE: 'This browser cannot store documents for the app. Use a supported browser.',
  STORAGE_IO_FAILED: 'Saving {file} failed ({detail}). Your work is still on screen — try again.',
};

/**
 * Why an autosave did not reach disk.
 *
 * Every storage code can also be a save code, plus one that only exists on the
 * write side: an edit the codec cannot represent. Autosave failures are not
 * "open failed" — the drawing is on screen and the user needs to know that it is
 * not being kept — so they get their own vocabulary and their own sentences.
 */
export type SaveErrorCode = StorageErrorCode | 'PERSIST_ENCODE_FAILED';

/** One failed save: a typed code for the UI, a detail for the log. */
export interface SaveFailure {
  readonly code: SaveErrorCode;
  /** Technical context; logged and shown in the debug panel, never in the banner. */
  readonly detail: string;
}

/**
 * Builds the message a user sees when the app cannot store their work.
 *
 * Deliberately detail-free: "DataView offset outside bounds" tells a user
 * nothing they can act on, while "Free some space" does (AGENTS.md §4). The
 * sentence always says what is *not* happening and that the drawing is still on
 * screen, because that is the user's first question.
 *
 * @param code - The failure code.
 * @returns A user-facing sentence naming the next action.
 */
export function formatSaveError(code: SaveErrorCode): string {
  return SAVE_MESSAGES[code];
}

/**
 * Normalizes anything a save threw into a {@link SaveFailure}.
 *
 * @param error - Whatever the sink, the codec, or boot rejected with.
 * @returns The typed failure.
 */
export function toSaveFailure(error: unknown): SaveFailure {
  if (error instanceof StorageAccessError) {
    return { code: error.code, detail: error.detail };
  }
  if (error instanceof FileParseError) {
    return { code: 'STORAGE_IO_FAILED', detail: `${error.code}: ${error.detail}` };
  }
  return {
    code: 'STORAGE_IO_FAILED',
    detail: error instanceof Error ? error.message : String(error),
  };
}

/**
 * One sentence per save failure, as a total `Record`.
 *
 * A table rather than a switch so a new code is a compile error here instead of
 * a silent gap at runtime (AGENTS.md §6).
 */
const SAVE_MESSAGES: Record<SaveErrorCode, string> = {
  STORAGE_QUOTA_EXCEEDED:
    'Not saved — this device is out of storage. Free some space; your drawing is still on screen.',
  STORAGE_PERMISSION_DENIED:
    'Not saved — the app may not use storage on this device. Check the browser site settings; your drawing is still on screen.',
  STORAGE_UNAVAILABLE:
    'Not saved — this browser cannot store documents. Open the gallery and export before closing.',
  STORAGE_NOT_FOUND:
    'Not saved — the document file is gone. Open the gallery and create a new image.',
  STORAGE_LOCKED:
    'Not saved — the document is open in another tab. Close the other tab and keep drawing.',
  STORAGE_IO_FAILED:
    'Not saved — writing to this device failed. Your drawing is still on screen; free some space and try again.',
  PERSIST_ENCODE_FAILED:
    'Not saved — part of this drawing cannot be written by this version of the app. Your drawing is still on screen.',
};

/**
 * Decides whether a parse error is recoverable by exporting the intact chunks. *
 * A corrupt index is recoverable — geometry chunks are checksummed and readable
 * individually. A bad magic or a future version is not: the recovery path would
 * have nothing to interpret.
 *
 * @param code - The failure code.
 * @returns True when a best-effort recovery export should be offered.
 */
export function isRecoverableParseError(code: FileParseErrorCode): boolean {
  return (
    code === 'FILE_CORRUPT_INDEX' ||
    code === 'FILE_CORRUPT_FOOTER' ||
    code === 'FILE_CORRUPT_JOURNAL' ||
    code === 'FILE_TRUNCATED' ||
    code === 'FILE_BAD_FIELD'
  );
}

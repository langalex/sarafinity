/**
 * The bounded log behind the debug error panel.
 *
 * The drawing app has no server to report to: when a frame handler throws or a
 * promise rejects, the only place the failure is visible is the console, which
 * an iPad does not have without a Mac attached. This log captures those events
 * in memory so the triple-tap debug chrome can show them on the device where the
 * failure happened.
 *
 * It is deliberately tiny and allocation-light: errors are rare, the buffer is
 * capped, and listeners only run when an entry arrives. Nothing here throws; a
 * failure while recording a failure must not cascade.
 */

/** The two browser-level failure channels the app captures. */
export type ErrorKind = 'error' | 'rejection';

/** One captured failure, normalized for display. */
export interface ErrorEntry {
  /** Monotonic id, so a repeated message is still distinguishable. */
  readonly sequence: number;
  readonly kind: ErrorKind;
  /** Human-readable message extracted from the thrown value. */
  readonly message: string;
  /** `file:line` for a script error; absent for a rejection. */
  readonly source?: string;
}

/** Receives a snapshot after every recorded entry or clear. */
export type ErrorLogListener = (entries: readonly ErrorEntry[]) => void;

/** The log the panel renders and the capture hooks write to. */
export interface ErrorLog {
  /** Captures one failure; never throws. */
  record(kind: ErrorKind, value: unknown, source?: string): void;
  /** The retained entries, oldest first. */
  entries(): readonly ErrorEntry[];
  /** Drops every retained entry and notifies subscribers. */
  clear(): void;
  /** Adds a listener; returns its remover. */
  subscribe(listener: ErrorLogListener): () => void;
  /** Drops every listener. The log may still be read. */
  dispose(): void;
}

export interface CreateErrorLogOptions {
  /** Maximum retained entries; defaults to 50. */
  readonly maxEntries?: number;
}

/** Enough history to see a pattern without unbounded growth on a render loop. */
const DEFAULT_MAX_ENTRIES = 50;

/**
 * Creates the bounded log.
 *
 * @param options - Optional capacity.
 * @returns The log.
 */
export function createErrorLog(options: CreateErrorLogOptions = {}): ErrorLog {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const listeners = new Set<ErrorLogListener>();
  let entries: ErrorEntry[] = [];
  let nextSequence = 1;

  const snapshot = (): readonly ErrorEntry[] => [...entries];
  const notify = (): void => {
    const current = snapshot();
    for (const listener of listeners) {
      listener(current);
    }
  };

  return {
    record(kind, value, source): void {
      const entry: ErrorEntry = {
        sequence: nextSequence,
        kind,
        message: messageOf(value),
        ...(source === undefined ? {} : { source }),
      };
      nextSequence += 1;
      entries = [...entries, entry];
      if (entries.length > maxEntries) {
        entries = entries.slice(entries.length - maxEntries);
      }
      notify();
    },
    entries: snapshot,
    clear(): void {
      entries = [];
      notify();
    },
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      listeners.clear();
    },
  };
}

/** The one-line form the panel and the diagnostic copy use. */
export function formatErrorEntry(entry: ErrorEntry): string {
  const source = entry.source === undefined ? '' : `  — ${entry.source}`;
  return `#${String(entry.sequence)} ${entry.kind}  ${entry.message}${source}`;
}

/** The two window events the capture hooks subscribe to. */
export type ErrorCaptureEvent = 'error' | 'unhandledrejection';

/** The slice of `window` the capture hooks need, so a test can drive it. */
export interface ErrorCaptureTarget {
  addEventListener(type: ErrorCaptureEvent, listener: (event: Event) => void): void;
  removeEventListener(type: ErrorCaptureEvent, listener: (event: Event) => void): void;
}

/**
 * Installs the window capture hooks for uncaught errors and rejections.
 *
 * @param log - Where failures are recorded.
 * @param target - The event target, normally `window`.
 * @returns A disposer that removes both listeners.
 */
export function installErrorCapture(log: ErrorLog, target: ErrorCaptureTarget): () => void {
  const onError = (event: Event): void => {
    log.record('error', errorValueOf(event), sourceOf(event));
  };
  const onRejection = (event: Event): void => {
    log.record('rejection', 'reason' in event ? event.reason : event);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/** Prefers the thrown object, then the event's message, then the event itself. */
function errorValueOf(event: Event): unknown {
  if ('error' in event && event.error !== undefined) {
    return event.error;
  }
  if ('message' in event && typeof event.message === 'string') {
    return event.message;
  }
  return event;
}

/** Extracts `file:line` from an ErrorEvent-shaped event. */
function sourceOf(event: Event): string | undefined {
  if (!('filename' in event) || typeof event.filename !== 'string' || event.filename === '') {
    return undefined;
  }
  const line = 'lineno' in event && typeof event.lineno === 'number' ? event.lineno : undefined;
  return line === undefined ? event.filename : `${event.filename}:${String(line)}`;
}

/** Normalizes anything thrown or rejected into one readable line. */
function messageOf(value: unknown): string {
  if (value instanceof Error) {
    return value.message === '' ? value.name : `${value.name}: ${value.message}`;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value === null || value === undefined) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value);
  } catch (error) {
    // Circular structures are the common case; the tag is still more useful
    // than losing the entry.
    error;
    return Object.prototype.toString.call(value);
  }
}

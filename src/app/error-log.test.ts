import { describe, expect, it } from 'vite-plus/test';
import {
  createErrorLog,
  formatErrorEntry,
  installErrorCapture,
  type ErrorCaptureTarget,
} from './error-log.ts';

/** A window stand-in that lets a test dispatch the two capture events. */
class FakeWindow implements ErrorCaptureTarget {
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  addEventListener(type: 'error' | 'unhandledrejection', listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set<(event: Event) => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(
    type: 'error' | 'unhandledrejection',
    listener: (event: Event) => void,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: 'error' | 'unhandledrejection', event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  listenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }
}

/** Builds an ErrorEvent-shaped event without relying on the DOM constructor. */
function errorEvent(fields: {
  readonly message: string;
  readonly filename?: string;
  readonly lineno?: number;
  readonly error?: unknown;
}): Event {
  return Object.assign(new Event('error'), fields);
}

/** Builds an unhandledrejection-shaped event. */
function rejectionEvent(reason: unknown): Event {
  return Object.assign(new Event('unhandledrejection'), { reason });
}

describe('createErrorLog', () => {
  it('records a script error with its source', () => {
    const log = createErrorLog();

    log.record('error', 'boom', 'app.js:12');

    expect(log.entries()).toEqual([
      { sequence: 1, kind: 'error', message: 'boom', source: 'app.js:12' },
    ]);
  });

  it('normalizes a thrown value that is not an Error', () => {
    const log = createErrorLog();

    log.record('rejection', 'network down');

    expect(log.entries()[0]?.message).toBe('network down');
  });

  it('keeps only the newest entries so a repeating failure cannot grow memory', () => {
    const log = createErrorLog({ maxEntries: 3 });

    for (let index = 0; index < 5; index += 1) {
      log.record('error', `failure ${String(index)}`);
    }

    expect(log.entries().map((entry) => entry.message)).toEqual([
      'failure 2',
      'failure 3',
      'failure 4',
    ]);
  });

  it('notifies subscribers until they unsubscribe', () => {
    const log = createErrorLog();
    const seen: number[] = [];
    const unsubscribe = log.subscribe((entries) => {
      seen.push(entries.length);
    });

    log.record('error', 'first');
    unsubscribe();
    log.record('error', 'second');

    expect(seen).toEqual([1]);
  });

  it('clears the log and notifies with the empty list', () => {
    const log = createErrorLog();
    const seen: number[] = [];
    log.record('error', 'first');
    const unsubscribe = log.subscribe((entries) => {
      seen.push(entries.length);
    });

    log.clear();

    expect(log.entries()).toEqual([]);
    expect(seen).toEqual([0]);
    unsubscribe();
  });
});

describe('installErrorCapture', () => {
  it('records an uncaught error event while installed', () => {
    const log = createErrorLog();
    const target = new FakeWindow();
    const detach = installErrorCapture(log, target);

    target.dispatch('error', errorEvent({ message: 'boom', filename: 'app.js', lineno: 12 }));

    expect(log.entries()[0]?.kind).toBe('error');
    expect(log.entries()[0]?.message).toBe('boom');
    expect(log.entries()[0]?.source).toBe('app.js:12');
    detach();
  });

  it('records an unhandled rejection with its reason', () => {
    const log = createErrorLog();
    const target = new FakeWindow();
    const detach = installErrorCapture(log, target);

    target.dispatch('unhandledrejection', rejectionEvent(new TypeError('bad response')));

    expect(log.entries()[0]?.kind).toBe('rejection');
    expect(log.entries()[0]?.message).toBe('TypeError: bad response');
    detach();
  });

  it('stops capturing when detached', () => {
    const log = createErrorLog();
    const target = new FakeWindow();
    const detach = installErrorCapture(log, target);

    detach();
    target.dispatch('error', errorEvent({ message: 'after detach' }));

    expect(log.entries()).toEqual([]);
    expect(target.listenerCount()).toBe(0);
  });
});

describe('formatErrorEntry', () => {
  it('renders the sequence, kind, message, and source on one line', () => {
    expect(
      formatErrorEntry({
        sequence: 3,
        kind: 'rejection',
        message: 'boom',
        source: 'app.ts:10',
      }),
    ).toBe('#3 rejection  boom  — app.ts:10');
  });

  it('omits the source separator when the entry has no source', () => {
    expect(formatErrorEntry({ sequence: 1, kind: 'error', message: 'boom' })).toBe(
      '#1 error  boom',
    );
  });
});

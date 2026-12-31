import { describe, expect, it } from 'vite-plus/test';
import { watchSaveError, type SaveErrorStatusView } from './save-error-banner.ts';

/** A status a test can drive, standing in for the app's save state. */
function status(initial?: string): {
  readonly view: SaveErrorStatusView;
  emit(message: string | undefined): void;
} {
  let current = initial;
  const listeners = new Set<(message: string | undefined) => void>();
  return {
    view: {
      current: () => current,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit(message) {
      current = message;
      for (const listener of listeners) {
        listener(message);
      }
    },
  };
}

describe('watchSaveError', () => {
  it('renders the current state immediately, so a banner mounted mid-failure is not blank', () => {
    const shown: (string | undefined)[] = [];
    watchSaveError(status('Not saved — out of space').view, (message) => shown.push(message));
    expect(shown).toEqual(['Not saved — out of space']);
  });

  it('renders nothing while saves are landing', () => {
    const shown: (string | undefined)[] = [];
    watchSaveError(status().view, (message) => shown.push(message));
    expect(shown).toEqual([undefined]);
  });

  it('renders the failure and then the recovery', () => {
    const driven = status();
    const shown: (string | undefined)[] = [];
    watchSaveError(driven.view, (message) => shown.push(message));

    driven.emit('Not saved — out of space');
    driven.emit(undefined);

    expect(shown).toEqual([undefined, 'Not saved — out of space', undefined]);
  });

  it('stops rendering after the watcher is dropped', () => {
    const driven = status();
    const shown: (string | undefined)[] = [];
    const stop = watchSaveError(driven.view, (message) => shown.push(message));
    stop();
    driven.emit('Not saved — out of space');
    expect(shown).toEqual([undefined]);
  });
});

import { describe, expect, it } from 'vite-plus/test';
import { createSaveStatus } from './save-status.ts';
import type { SaveFailure } from '../persist/index.ts';

const FULL_DISK: SaveFailure = { code: 'STORAGE_QUOTA_EXCEEDED', detail: 'no room' };

describe('createSaveStatus', () => {
  it('starts healthy', () => {
    expect(createSaveStatus().current()).toBeUndefined();
  });

  it('keeps the failure it was given until it is cleared', () => {
    const status = createSaveStatus();
    status.report(FULL_DISK);
    expect(status.current()).toEqual(FULL_DISK);
    status.clear();
    expect(status.current()).toBeUndefined();
  });

  it('tells a subscriber about the failure and about the recovery', () => {
    const status = createSaveStatus();
    const seen: (SaveFailure | undefined)[] = [];
    status.subscribe((failure) => seen.push(failure));

    status.report(FULL_DISK);
    status.clear();

    expect(seen).toEqual([FULL_DISK, undefined]);
  });

  it('notifies once for a repeated identical failure, so a retry loop cannot churn the UI', () => {
    const status = createSaveStatus();
    const seen: (SaveFailure | undefined)[] = [];
    status.subscribe((failure) => seen.push(failure));

    status.report(FULL_DISK);
    status.report({ ...FULL_DISK });
    status.clear();
    status.clear();

    expect(seen).toEqual([FULL_DISK, undefined]);
  });

  it('reports a different failure even when the previous one is unacknowledged', () => {
    const status = createSaveStatus();
    const seen: (SaveFailure | undefined)[] = [];
    status.subscribe((failure) => seen.push(failure));

    status.report(FULL_DISK);
    status.report({ code: 'STORAGE_LOCKED', detail: 'another tab' });

    expect(seen.map((failure) => failure?.code)).toEqual([
      'STORAGE_QUOTA_EXCEEDED',
      'STORAGE_LOCKED',
    ]);
  });

  it('answers a subscriber that arrives after the failure with the current state', () => {
    const status = createSaveStatus();
    status.report(FULL_DISK);
    const seen: (SaveFailure | undefined)[] = [];
    status.subscribe((failure) => seen.push(failure));
    // Subscribing does not replay; the caller reads `current()` for the initial
    // paint, which is how the banner mounts without a flash of empty state.
    expect(seen).toHaveLength(0);
    expect(status.current()).toEqual(FULL_DISK);
  });

  it('stops notifying after the subscription is dropped', () => {
    const status = createSaveStatus();
    const seen: (SaveFailure | undefined)[] = [];
    const detach = status.subscribe((failure) => seen.push(failure));
    detach();
    status.report(FULL_DISK);
    expect(seen).toHaveLength(0);
  });
});

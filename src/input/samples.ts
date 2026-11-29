/**
 * DOM event → gesture sample conversion (M1-3).
 *
 * Kept apart from `attach.ts` so the listener wiring stays small, and so the
 * narrowing rules are in one place: the DOM hands us loosely-typed strings and
 * numbers, and AGENTS.md §3 requires boundary data to be narrowed explicitly
 * rather than cast.
 */

import type { PointerSample } from './gestures.ts';
import type { WheelInput } from './wheel.ts';

/**
 * Converts a pointer event to a normalized sample.
 *
 * Uses `offsetX/offsetY`, which is already target-relative, rather than reading
 * `getBoundingClientRect()` — layout reads in an input handler are banned
 * (AGENTS.md §16).
 *
 * @param event - The DOM pointer event.
 * @param isDown - Whether this event represents a press or a release.
 * @returns The sample the recognizer consumes.
 */
export function toPointerSample(event: PointerEvent, isDown: boolean): PointerSample {
  return {
    id: event.pointerId,
    xPx: event.offsetX,
    yPx: event.offsetY,
    pointerType: normalizePointerType(event.pointerType),
    isDown,
  };
}

/**
 * Converts a wheel event to normalized input.
 *
 * @param event - The DOM wheel event.
 * @returns The wheel input the classifier consumes.
 */
export function toWheelInput(event: WheelEvent): WheelInput {
  return {
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    xPx: event.offsetX,
    yPx: event.offsetY,
    deltaMode: normalizeDeltaMode(event.deltaMode),
  };
}

/** Narrows the DOM's string pointer type to the union the recognizer accepts. */
function normalizePointerType(pointerType: string): PointerSample['pointerType'] {
  if (pointerType === 'pen') {
    return 'pen';
  }
  if (pointerType === 'mouse') {
    return 'mouse';
  }
  return 'touch';
}

/** Narrows `WheelEvent.deltaMode` (a number) to a readable union. */
function normalizeDeltaMode(deltaMode: number): WheelInput['deltaMode'] {
  if (deltaMode === 1) {
    return 'line';
  }
  if (deltaMode === 2) {
    return 'page';
  }
  return 'pixel';
}

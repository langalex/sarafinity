/**
 * DOM event → gesture sample conversion (M1-3).
 *
 * Kept apart from `attach.ts` so the listener wiring stays small, and so the
 * narrowing rules are in one place: the DOM hands us loosely-typed strings and
 * numbers, and AGENTS.md §3 requires boundary data to be narrowed explicitly
 * rather than cast.
 */

import type { PointerSample } from './gestures.ts';
import type { CoalescedSample, ToolPointerSample } from './tool-input.ts';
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
 * Converts a pointer event to a sample the tool router consumes.
 *
 * Carries pressure and, for a move, the browser's coalesced batch. Reading
 * `getCoalescedEvents` here rather than in the event handler is what lets the
 * tool append every intermediate sample on a 120 Hz Pencil without allocating a
 * listener per sample (plan §8.1).
 *
 * @param event - The DOM pointer event.
 * @param isDown - Whether this event is a press or a release.
 * @param includeCoalesced - Read the coalesced batch; false for down/up, where
 *   the only sample that matters is the event's own position.
 * @returns The sample the router consumes.
 */
export function toToolSample(
  event: PointerEvent,
  isDown: boolean,
  includeCoalesced: boolean,
): ToolPointerSample {
  const coalesced = includeCoalesced ? readCoalesced(event) : [];
  return {
    id: event.pointerId,
    xPx: event.offsetX,
    yPx: event.offsetY,
    pointerType: normalizePointerType(event.pointerType),
    isDown,
    ...(coalesced.length === 0 ? {} : { coalesced }),
    ...pressureOf(event),
  };
}

/**
 * Reads the browser's coalesced move samples.
 *
 * Not every platform implements `getCoalescedEvents`, and one that does may
 * still return an empty list for a synthetic event (Playwright, for instance).
 * Returning an empty array lets the router fall back to the event position, so
 * input still works where coalescing does not.
 */
function readCoalesced(event: PointerEvent): readonly CoalescedSample[] {
  if (typeof event.getCoalescedEvents !== 'function') {
    return [];
  }
  const samples: CoalescedSample[] = [];
  for (const coalesced of event.getCoalescedEvents()) {
    samples.push({
      xPx: coalesced.offsetX,
      yPx: coalesced.offsetY,
      ...pressureOf(coalesced),
    });
  }
  return samples;
}

/**
 * Extracts pressure when the event reports it meaningfully.
 *
 * A mouse reports 0.5 while down and 0 while hovering; a finger often reports 0
 * or 0.5; a Pencil reports a real curve. Only a pen's value is trustworthy as a
 * width input (plan §8.4: some devices report no pressure at all), so anything
 * else is treated as "no pressure" and the stroke stays flat.
 */
function pressureOf(event: PointerEvent): { readonly pressure?: number } {
  if (event.pointerType !== 'pen') {
    return {};
  }
  if (!Number.isFinite(event.pressure) || event.pressure <= 0) {
    return {};
  }
  return { pressure: Math.min(1, event.pressure) };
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

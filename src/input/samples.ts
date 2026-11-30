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

/** Which pointer phase a DOM event represents. */
export type PointerPhase = 'down' | 'move' | 'up';

/**
 * The pointer-event fields this module reads.
 *
 * A structural subset of `PointerEvent`, for the same reason `TileContext` is a
 * subset of the 2D context: it documents the whole event surface the input layer
 * touches, and it makes the conversion functions testable under `node`, where a
 * `PointerEvent` cannot be constructed. A real `PointerEvent` satisfies this
 * without a cast.
 */
export interface PointerEventLike {
  readonly pointerId: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly pointerType: string;
  readonly pressure: number;
  readonly buttons: number;
  readonly getCoalescedEvents?: () => readonly CoalescedPointerEventLike[];
}

/** The coalesced-event fields this module reads. */
export interface CoalescedPointerEventLike {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly pointerType: string;
  readonly pressure: number;
}

/** The wheel-event fields this module reads. */
export interface WheelEventLike {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly offsetX: number;
  readonly offsetY: number;
}

/**
 * Whether a pointer event represents contact.
 *
 * A `pointermove` does not mean "button held": a mouse hovering over the canvas
 * produces moves with `buttons === 0`, and so does a hovering Apple Pencil. A
 * move is contact only when the pointer reports a button down, which is the
 * platform-neutral way to tell a drag from a hover.
 *
 * Touch is the exception: it has no hover state, and some Safari versions report
 * `buttons: 0` on a touch move anyway. Treating that as a release would end a
 * pan the user is still making, so a touch move is always contact.
 *
 * @param event - The pointer event.
 * @param phase - Which listener produced it.
 * @returns True when the pointer is down.
 */
export function isPointerDown(event: PointerEventLike, phase: PointerPhase): boolean {
  if (phase === 'up') {
    return false;
  }
  if (phase === 'down') {
    return true;
  }
  return event.pointerType === 'touch' || event.buttons !== 0;
}

/**
 * Converts a pointer event to a normalized sample.
 *
 * Uses `offsetX/offsetY`, which is already target-relative, rather than reading
 * `getBoundingClientRect()` — layout reads in an input handler are banned
 * (AGENTS.md §16).
 *
 * @param event - The pointer event.
 * @param phase - Which listener produced it; a move is not necessarily a press.
 * @returns The sample the recognizer consumes.
 */
export function toPointerSample(event: PointerEventLike, phase: PointerPhase): PointerSample {
  return {
    id: event.pointerId,
    xPx: event.offsetX,
    yPx: event.offsetY,
    pointerType: normalizePointerType(event.pointerType),
    isDown: isPointerDown(event, phase),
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
 * @param event - The pointer event.
 * @param isDown - Whether this event is a press or a release.
 * @param includeCoalesced - Read the coalesced batch; false for down/up, where
 *   the only sample that matters is the event's own position.
 * @returns The sample the router consumes.
 */
export function toToolSample(
  event: PointerEventLike,
  isDown: boolean,
  includeCoalesced: boolean,
): ToolPointerSample {
  const coalesced = includeCoalesced ? readCoalesced(event) : [];
  // A tool sample's perf-sensitive path reads only the fields it needs; the
  // conditional spreads keep an absent pressure or batch absent rather than
  // explicitly `undefined`, which `exactOptionalPropertyTypes` rejects.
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
function readCoalesced(event: PointerEventLike): readonly CoalescedSample[] {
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
function pressureOf(event: Pick<PointerEventLike, 'pointerType' | 'pressure'>): {
  readonly pressure?: number;
} {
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
 * @param event - The wheel event.
 * @returns The wheel input the classifier consumes.
 */
export function toWheelInput(event: WheelEventLike): WheelInput {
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

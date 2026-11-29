/**
 * Trackpad and mouse wheel normalization (plan §8.3; M1-4).
 *
 * Two platform quirks are handled here rather than at the call site:
 *
 * - **A trackpad pinch arrives as ctrl+wheel.** Browsers synthesize a wheel with
 *   `ctrlKey: true` for a pinch, so treating ctrl+wheel as zoom makes a Mac
 *   trackpad pinch work with no extra gesture code.
 * - **`deltaMode` varies.** A mouse wheel reports lines (or pages) rather than
 *   pixels; without normalizing, the same physical scroll would pan ~100× slower
 *   in one browser than another.
 */

import { clampZoom } from '../camera/transform.ts';

export type WheelIntent = 'pan' | 'zoom' | 'none';

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly xPx: number;
  readonly yPx: number;
  readonly deltaMode: 'pixel' | 'line' | 'page';
}

export type CameraCommand =
  | { readonly kind: 'none' }
  | { readonly kind: 'pan'; readonly deltaXPx: number; readonly deltaYPx: number }
  | {
      readonly kind: 'zoom';
      readonly targetZoom: number;
      readonly anchorXPx: number;
      readonly anchorYPx: number;
    };

/** CSS pixels a line-mode wheel delta is worth. */
const LINE_HEIGHT_PX = 16;
/** CSS pixels a page-mode wheel delta is worth. */
const PAGE_HEIGHT_PX = 800;
/** Wheel delta that corresponds to one doubling of zoom. */
const ZOOM_DELTA_PER_OCTAVE = 120;

/**
 * Classifies a wheel event by intent.
 *
 * @param input - The wheel event fields that matter.
 * @returns `zoom` for ctrl/meta, `pan` for a normal scroll, `none` if idle.
 */
export function classifyWheel(
  input: Pick<WheelInput, 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey'>,
): WheelIntent {
  if (input.deltaX === 0 && input.deltaY === 0) {
    return 'none';
  }
  return input.ctrlKey || input.metaKey ? 'zoom' : 'pan';
}

/**
 * Converts a wheel event into a camera command.
 *
 * Zoom is expressed as an **absolute target** rather than a delta so it composes
 * with `zoomToCursor`, which needs the resulting scale, not the increment.
 *
 * @param input - The normalized wheel input including the cursor position.
 * @param currentZoom - The camera's zoom before this event.
 * @returns The camera command for this event.
 */
export function wheelToCameraCommand(input: WheelInput, currentZoom: number): CameraCommand {
  const intent = classifyWheel(input);
  if (intent === 'none') {
    return { kind: 'none' };
  }
  const scale = scaleForDeltaMode(input.deltaMode);
  if (intent === 'pan') {
    // A positive wheel deltaY means "scroll content up", which moves the camera
    // view *down* the document; `panByScreen` expects a drag delta, so the wheel
    // value is passed through and negated there. Keep the sign unambiguous here.
    return {
      kind: 'pan',
      deltaXPx: input.deltaX * scale,
      deltaYPx: input.deltaY * scale,
    };
  }
  // Negative deltaY (wheel up / pinch out) zooms in.
  const octaves = -input.deltaY / ZOOM_DELTA_PER_OCTAVE;
  return {
    kind: 'zoom',
    // Clamped here, not at the call site: an unclamped 5000-unit delta produces
    // a zoom of ~3e12 and the next projection overflows.
    targetZoom: clampZoom(currentZoom * 2 ** octaves),
    anchorXPx: input.xPx,
    anchorYPx: input.yPx,
  };
}

/** Pixels-per-delta-unit for a given delta mode. */
function scaleForDeltaMode(mode: WheelInput['deltaMode']): number {
  if (mode === 'line') {
    return LINE_HEIGHT_PX;
  }
  if (mode === 'page') {
    return PAGE_HEIGHT_PX;
  }
  return 1;
}

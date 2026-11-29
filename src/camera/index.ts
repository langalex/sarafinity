/**
 * Public surface of the `camera` module (plan §4.1).
 *
 * Pure camera state, projection, and state transitions. Imports only shared
 * utilities — never render, input, or UI (AGENTS.md §7).
 */

export {
  clampZoom,
  screenToWorld,
  worldToScreen,
  type CameraState,
  type ScreenPoint,
  type WorldPoint,
} from './transform.ts';
export { fitToContent, panByScreen, zoomToCursor } from './ops.ts';

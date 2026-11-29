/**
 * Public surface of the `input` module (plan §4.1).
 *
 * Pointer normalization, gesture arbitration, and wheel handling. `input`
 * dispatches camera commands and (from M2) tool input; it never renders
 * (AGENTS.md §7).
 */

export {
  GestureRecognizer,
  type CancelReason,
  type GestureUpdate,
  type PointerSample,
} from './gestures.ts';
export {
  classifyWheel,
  wheelToCameraCommand,
  type CameraCommand,
  type WheelInput,
  type WheelIntent,
} from './wheel.ts';
export { attachInput, type InputHandle, type InputHost, type ToolSink } from './attach.ts';
export {
  ToolInputRouter,
  type CoalescedSample,
  type ToolHost,
  type ToolPointerSample,
} from './tool-input.ts';

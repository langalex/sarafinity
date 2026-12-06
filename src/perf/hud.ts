/**
 * The perf HUD (plan §10.1, M1-2).
 *
 * Deliberately plain DOM and plain text: it must not run inside a framework's
 * reactivity, and it must be cheap enough to update inside a frame. Updates are
 * throttled to ~4 Hz because a HUD that rewrites text every frame is itself a
 * per-frame allocation and layout cost (AGENTS.md §10).
 *
 * This is a debug affordance, not product chrome — it is hidden unless the URL
 * asks for it (`?hud=1`) or the user triple-taps the canvas (see
 * `attachHudTripleTap`). Where it sits is the top-right corner: the canvas's
 * working area is the centre and the bottom edge is the palette, chip, settings
 * bar, and history buttons, so the readout goes where nothing else lives.
 */

import { TripleTapDetector, type TapPhase } from './triple-tap.ts';

export interface HudState {
  readonly refreshHz: number | undefined;
  readonly budgetMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly overBudgetCount: number;
  readonly tileCount: number;
  readonly cacheBytes: number;
  readonly hitRate: number;
  readonly fallbackCount: number;
  readonly zoom: number;
  readonly lod: number;
}

/** Minimum interval between HUD text updates. */
const UPDATE_INTERVAL_MS = 250;

/**
 * Renders a compact multi-line readout.
 *
 * @param state - The values to show.
 * @returns Text suitable for a `<pre>`; stable enough to diff visually.
 */
export function formatHud(state: HudState): string {
  const budget = state.budgetMs.toFixed(2);
  const budgetStatus = state.p95Ms > state.budgetMs ? 'OVER' : 'ok';
  const cacheMb = (state.cacheBytes / 1024 / 1024).toFixed(1);
  const hz = state.refreshHz === undefined ? '—' : `${String(state.refreshHz)} Hz`;
  return [
    `fps target  ${hz}  budget ${budget} ms  (${budgetStatus})`,
    `frame      p50 ${state.p50Ms.toFixed(2)}  p95 ${state.p95Ms.toFixed(2)}  max ${state.maxMs.toFixed(2)} ms`,
    `dropped    ${String(state.overBudgetCount)}`,
    `tiles      ${String(state.tileCount)} resident  ${cacheMb} MB  hit ${(state.hitRate * 100).toFixed(0)}%`,
    `fallback   ${String(state.fallbackCount)} blits`,
    `camera     zoom ${state.zoom.toFixed(2)}  lod ${String(state.lod)}`,
  ].join('\n');
}

/**
 * A mountable HUD element.
 *
 * `update` is safe to call every frame: it drops frames until the throttle
 * window elapses, so callers do not need their own timer.
 */
export class PerfHud {
  private readonly element: HTMLPreElement;
  private lastUpdateMs = 0;
  private visible: boolean;

  /**
   * @param parent - Element to append the HUD to.
   * @param initiallyVisible - Whether to show it immediately.
   */
  constructor(parent: HTMLElement, initiallyVisible: boolean) {
    this.element = document.createElement('pre');
    this.element.className = 'perf-hud';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.style.cssText = [
      'position:fixed',
      // Top-right, clear of the palette (bottom centre), the chip (bottom
      // centre), the settings bar (bottom-left), and the history buttons
      // (bottom-right). Safari's rounded corners and browser chrome are why the
      // safe-area inset is honoured on the right and top edges.
      'top:calc(8px + env(safe-area-inset-top, 0px))',
      'right:calc(8px + env(safe-area-inset-right, 0px))',
      'margin:0',
      'padding:8px 10px',
      'font:11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace',
      'color:#c7f0ff',
      'background:rgba(8,8,16,0.78)',
      'border:1px solid rgba(120,200,255,0.35)',
      'border-radius:6px',
      'pointer-events:none',
      'white-space:pre',
      'z-index:10',
      // The readout is wider than a phone; it must not overflow the right edge
      // and push its own text off-screen.
      'max-width:calc(100vw - 16px)',
      'overflow:hidden',
    ].join(';');
    this.visible = initiallyVisible;
    this.element.style.display = initiallyVisible ? 'block' : 'none';
    parent.append(this.element);
  }

  /**
   * Updates the readout, throttled.
   *
   * @param state - Current values.
   * @param nowMs - Frame timestamp, used for throttling.
   * @param force - Write even inside the throttle window. Callers pass this on
   *   the last frame of a burst, because no later frame will arrive to write it.
   */
  update(state: HudState, nowMs: number, force = false): void {
    if (!this.visible) {
      return;
    }
    if (!force && nowMs - this.lastUpdateMs < UPDATE_INTERVAL_MS) {
      return;
    }
    this.lastUpdateMs = nowMs;
    this.element.textContent = formatHud(state);
  }

  /**
   * Shows or hides the HUD explicitly.
   *
   * The triple-tap toggles the HUD together with the "Erase all" button through
   * one shared visibility (`app/debug-chrome.ts`), so it needs a way to set the
   * state rather than only flip it.
   */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.style.display = visible ? 'block' : 'none';
  }

  /** Removes the HUD from the DOM. */
  dispose(): void {
    this.element.remove();
  }
}

/** What a triple-tap flips: the shared debug-chrome visibility. */
interface ToggleTarget {
  toggle(): boolean;
}

/**
 * Opens and closes the debug chrome with a triple-tap on `target`.
 *
 * The touch path for an iPad with no keyboard: once the app is installed the
 * `?hud=1` URL is unreachable, so this is the only way to reveal the readout on
 * device. The same gesture reveals "Erase all", because the destructive action
 * is deliberately not part of the everyday chrome. The taps themselves commit no
 * ink (a tap is not a stroke), so the gesture is safe to make on the canvas.
 *
 * `requestFrame` is required because the loop idles (plan §4.2 invariant 9) and
 * `PerfHud.update` writes nothing while hidden: a toggle during idle would leave
 * an empty element until something else woke the loop.
 *
 * @param target - Element that receives the taps, usually the canvas container.
 * @param chrome - The shared visibility to flip (`app/debug-chrome.ts`).
 * @param requestFrame - Wakes the frame loop after a toggle.
 * @returns A disposer that removes both listeners.
 */
export function attachHudTripleTap(
  target: HTMLElement,
  chrome: ToggleTarget,
  requestFrame: () => void,
): () => void {
  const detector = new TripleTapDetector();
  const onPointer =
    (phase: TapPhase) =>
    (event: PointerEvent): void => {
      const fired = detector.apply(
        { xPx: event.offsetX, yPx: event.offsetY, timestampMs: event.timeStamp },
        phase,
      );
      if (!fired) {
        return;
      }
      chrome.toggle();
      requestFrame();
    };
  const down = onPointer('down');
  const up = onPointer('up');
  target.addEventListener('pointerdown', down);
  target.addEventListener('pointerup', up);
  return () => {
    target.removeEventListener('pointerdown', down);
    target.removeEventListener('pointerup', up);
  };
}

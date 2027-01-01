/**
 * The debug error panel: the last captured failures, stacked under the HUD.
 *
 * It is a {@link DebugPanel}, so the triple-tap that reveals the perf HUD and
 * "Erase all" reveals this too; there is no second gesture to learn and no
 * second visibility state to drift. The panel is plain DOM for the same reason
 * the HUD is: it must not pull a framework into the composition root, and it
 * updates only when an error arrives rather than every frame.
 *
 * It docks directly below the HUD in the top-right corner, sharing its right
 * edge so the two diagnostics read as one stack. The drawing chrome owns the
 * bottom and "Erase all" owns the top-left. It is scrollable and capped in height
 * so a repeated failure cannot cover the canvas.
 */

import type { DebugPanel } from './debug-chrome.ts';
import { formatErrorEntry, type ErrorEntry, type ErrorLog } from './error-log.ts';

const PANEL_STYLE = [
  'position:fixed',
  // The HUD above is six 11px/1.45 lines plus 8px padding and a 1px border:
  // about 114px from the same top inset. 130px leaves an 8px gap between them.
  'top:calc(130px + env(safe-area-inset-top, 0px))',
  'right:calc(8px + env(safe-area-inset-right, 0px))',
  'margin:0',
  'padding:8px 10px',
  'font:11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace',
  'color:#ffd7d7',
  'background:rgba(20,8,8,0.86)',
  'border:1px solid rgba(255,120,120,0.4)',
  'border-radius:6px',
  'z-index:10',
  'display:none',
  // The panel is diagnostic chrome the user asked for, so it may take taps
  // (the Clear button); it is capped so a long log cannot cover the canvas.
  'pointer-events:auto',
  'width:min(460px, calc(100vw - 16px))',
  'max-height:min(45vh, 360px)',
  'overflow:auto',
  // The document baseline makes the app unselectable; this panel is the one
  // exception, because a failure is only useful once it can be copied into a
  // bug report (ADR 0026).
  '-webkit-user-select:text',
  'user-select:text',
].join(';');

const HEADING_STYLE = 'font-weight:600;letter-spacing:0.02em';

const LIST_STYLE = 'margin:6px 0 0;padding-left:22px;white-space:pre-wrap;overflow-wrap:anywhere';

const CLEAR_STYLE = [
  'min-width:48px',
  'min-height:48px',
  'padding:0 12px',
  'font:inherit',
  'color:inherit',
  'background:rgba(255,255,255,0.08)',
  'border:1px solid rgba(255,180,180,0.45)',
  'border-radius:6px',
  'cursor:pointer',
].join(';');

/** A mounted error panel. */
export class ErrorPanel implements DebugPanel {
  private readonly element: HTMLElement;
  private readonly list: HTMLOListElement;
  private readonly heading: HTMLElement;
  private readonly log: ErrorLog;
  private readonly unsubscribe: () => void;
  private visible = false;
  private dirty = false;

  /**
   * @param parent - Element to append the panel to, usually the app root.
   * @param log - The log to render.
   */
  constructor(parent: HTMLElement, log: ErrorLog) {
    this.log = log;
    this.element = document.createElement('section');
    this.element.className = 'error-panel';
    this.element.setAttribute('role', 'log');
    this.element.setAttribute('aria-label', 'Error log');
    this.element.setAttribute('aria-live', 'polite');
    this.element.style.cssText = PANEL_STYLE;

    this.heading = document.createElement('strong');
    this.heading.style.cssText = HEADING_STYLE;
    this.list = document.createElement('ol');
    this.list.style.cssText = LIST_STYLE;
    this.element.append(createHeader(this.heading, log), this.list);
    parent.append(this.element);

    this.unsubscribe = log.subscribe((entries) => {
      this.dirty = true;
      if (this.visible) {
        this.render(entries);
      }
    });
    this.render(log.entries());
  }

  /** Shows or hides the panel; a hidden panel skips DOM writes until shown. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.style.display = visible ? 'block' : 'none';
    if (visible && this.dirty) {
      // Errors captured while hidden were not painted; catch up on reveal.
      this.render(this.log.entries());
    }
  }

  /** Removes the panel and its subscription. */
  dispose(): void {
    this.unsubscribe();
    this.element.remove();
  }

  private render(entries: readonly ErrorEntry[]): void {
    this.dirty = false;
    this.heading.textContent =
      entries.length === 0 ? 'Errors' : `Errors (${String(entries.length)})`;
    if (entries.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'No errors captured';
      this.list.replaceChildren(empty);
      return;
    }
    // Newest first: the failure that prompted the triple-tap is the one the
    // user needs, not the oldest one still in the buffer. The panel scrolls, so
    // the whole bounded log stays reachable.
    this.list.replaceChildren(
      ...[...entries].reverse().map((entry) => {
        const item = document.createElement('li');
        item.textContent = formatErrorEntry(entry);
        return item;
      }),
    );
  }
}

/** Builds the heading plus the button that empties the log. */
function createHeader(heading: HTMLElement, log: ErrorLog): HTMLElement {
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear';
  clear.style.cssText = CLEAR_STYLE;
  clear.addEventListener('click', () => {
    log.clear();
  });
  header.append(heading, clear);
  return header;
}

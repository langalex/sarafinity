import { describe, expect, it } from 'vite-plus/test';
import { createDebugChrome, type DebugPanel } from './debug-chrome.ts';

/** A panel that records every visibility it is told to show. */
function recordingPanel(): DebugPanel & { readonly calls: boolean[] } {
  const calls: boolean[] = [];
  return {
    calls,
    setVisible(visible: boolean): void {
      calls.push(visible);
    },
  };
}

describe('createDebugChrome', () => {
  it('starts hidden when the URL did not ask for it', () => {
    const chrome = createDebugChrome(false);

    expect(chrome.isVisible()).toBe(false);
  });

  it('tells a registered panel the current visibility at registration', () => {
    const chrome = createDebugChrome(true);
    const panel = recordingPanel();

    chrome.register(panel);

    expect(panel.calls).toEqual([true]);
  });

  it('toggles every registered panel together and returns the new visibility', () => {
    const chrome = createDebugChrome(false);
    const hud = recordingPanel();
    const eraseAll = recordingPanel();
    chrome.register(hud);
    chrome.register(eraseAll);

    expect(chrome.toggle()).toBe(true);
    expect(chrome.isVisible()).toBe(true);
    expect(hud.calls).toEqual([false, true]);
    expect(eraseAll.calls).toEqual([false, true]);

    expect(chrome.toggle()).toBe(false);
    expect(hud.calls).toEqual([false, true, false]);
    expect(eraseAll.calls).toEqual([false, true, false]);
  });

  it('sets a panel registered after the initial visibility to that visibility', () => {
    // The drawing variant mounts "Erase all" after the URL has already been
    // applied to the HUD, so a late registration must inherit, not reset.
    const chrome = createDebugChrome(false);
    chrome.setVisible(true);
    const eraseAll = recordingPanel();

    chrome.register(eraseAll);

    expect(eraseAll.calls).toEqual([true]);
    expect(chrome.isVisible()).toBe(true);
  });

  it('sets every panel to an explicit visibility, including repeats', () => {
    const chrome = createDebugChrome(false);
    const panel = recordingPanel();
    chrome.register(panel);

    chrome.setVisible(true);
    chrome.setVisible(true);

    expect(chrome.isVisible()).toBe(true);
    expect(panel.calls).toEqual([false, true, true]);
  });
});

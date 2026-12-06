/**
 * The chrome a triple-tap reveals: the perf HUD and "Erase all" together.
 *
 * Both are diagnostic rather than everyday controls, and both must be out of a
 * child's way until asked for:
 *
 * - The HUD is a developer readout (plan §10.1); product screens should not show
 *   frame times.
 * - "Erase all" destroys the whole drawing in one tap. That is a fine tool for
 *   an adult who wants it and a footgun for a six-year-old holding a stylus, so
 *   it lives behind the same deliberate gesture as the HUD rather than beside
 *   the undo arrow.
 *
 * One object owns the visibility of both, so the two cannot drift into different
 * rules and a caller cannot reveal one without the other. This module is pure
 * state plus the panel seam: the panels are DOM handles in `ui` and `perf`, and
 * nothing here knows what a HUD or a button looks like.
 *
 * The composition root creates the object because the HUD is shared by both app
 * variants while "Erase all" exists in only one; each binds the panels it owns
 * with {@link DebugChrome.register}. The URL's initial visibility is passed to
 * {@link createDebugChrome}, and `register` applies the current state, so a
 * panel mounted after construction still starts hidden unless the URL asked for
 * it.
 *
 * The initial visibility comes from the URL in production (`?hud=1`), which is
 * how desktop development and CI reach the HUD. The gesture is the only path on
 * an installed iPad, where no address bar exists.
 */

/** Something that can be revealed or hidden as part of the debug chrome. */
export interface DebugPanel {
  /** Shows or hides the panel. Must be cheap and idempotent. */
  setVisible(visible: boolean): void;
}

/** The debug chrome's visibility, shared by every panel. */
export interface DebugChrome {
  /** True while the panels are shown. */
  isVisible(): boolean;
  /**
   * Adds a panel to the shared visibility.
   *
   * The panel is immediately told the current state, so a panel mounted after
   * the URL applied `?hud=1` appears at once rather than only after the next
   * toggle. Registering the same panel twice is harmless: it is set to the same
   * state twice.
   */
  register(panel: DebugPanel): void;
  /** Shows or hides every registered panel. */
  setVisible(visible: boolean): void;
  /**
   * Flips every panel's visibility.
   *
   * @returns The new visibility, which the caller uses to decide whether to
   *   request a frame (a hidden HUD writes nothing, so the loop would otherwise
   *   stay idle with an empty element on screen).
   */
  toggle(): boolean;
}

/**
 * Creates the shared visibility for a set of panels.
 *
 * @param initiallyVisible - Whether the URL asked for the debug chrome.
 * @returns The shared visibility every panel registers with.
 */
export function createDebugChrome(initiallyVisible: boolean): DebugChrome {
  const panels: DebugPanel[] = [];
  let visible = initiallyVisible;
  const apply = (next: boolean): void => {
    visible = next;
    for (const panel of panels) {
      panel.setVisible(next);
    }
  };

  return {
    isVisible: () => visible,
    register(panel: DebugPanel): void {
      panels.push(panel);
      panel.setVisible(visible);
    },
    setVisible: apply,
    toggle(): boolean {
      apply(!visible);
      return visible;
    },
  };
}

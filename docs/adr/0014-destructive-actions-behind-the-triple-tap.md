# 0014 — "Erase all" lives behind the triple-tap with the perf HUD

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

"Erase all" was docked above the history bar, bottom-right, one 48 pt button
away from the undo arrow (ADR 0011). The placement followed from "it is a
history action"; the size followed from the accessibility floor, not from how
often it is used. The button is enabled whenever the document has ink, so on a
child's drawing it is a single stray tap from wiping everything. Undo recovers
it, but the recovery is not obvious at the moment it happens, and a palm or a
second finger near the history buttons is a realistic way to hit it.

The perf HUD already had a deliberate reveal: hidden unless `?hud=1` or the user
triple-taps the canvas (`perf/hud.ts`, plan §10.1). That was chosen because a
HUD is diagnostic chrome, not product chrome.

## Decision

**One triple-tap reveals and hides both the HUD and "Erase all".** A new
`app/debug-chrome.ts` owns the shared visibility; the HUD and the button each
register a `setVisible` panel. The URL's `?hud=1` applies to the same object, so
CI and desktop development still reach the HUD by parameter. The button is
hidden with `display: none`, which removes it from the tab order and the
accessibility tree, so there is nothing to reach by accident.

When revealed, the button moves to the **top-left** corner (right of the chip in
landscape): the bottom-right belongs to the history bar, the bottom centre to
the palette and the chip, and the top-right to the HUD.

## Consequences

- **Easier:** the destructive action is not in the everyday reach pattern and
  cannot be hit with the thumb that aims for undo. The gesture already existed
  and already had a discoverable URL escape hatch for developers.
- **Harder:** an adult who wants "Erase all" must know the gesture. This is
  acceptable for a destructive, rare action; the alternative is a confirmation
  modal, which plan §6.5 and §7.6 reject for this app.
- **Forbidden:** revealing one panel without the other, or attaching the gesture
  per variant. The shared object is created by the composition root; a variant
  registers panels, it never builds a second `DebugChrome`. Two instances would
  give the HUD two visibility owners and the two surfaces could drift.
- A panel mounted after the URL was applied is told the current state at
  registration, so boot order does not decide visibility
  (`app/debug-chrome.test.ts`).

## Alternatives considered

- **Keep the button visible and add a confirmation.** A modal on a child's
  drawing app is the interaction §7.6 exists to avoid, and §6.5 already makes the
  clear one undoable entry.
- **Move the button elsewhere but leave it visible.** Still a stray-tap risk; the
  risk is the reachability, not the coordinates.
- **A long-press instead of the triple-tap.** Not discoverable, conflicts with
  the palette's long-press tooltips, and adds a timer to the input path.
- **A separate gesture for the button.** Two hidden gestures is more to learn
  than one reveal for "diagnostics".

## Revisit trigger

The kid test in the device pass showing the gesture is unusable by an adult, or
a support pattern where "Erase all" is needed during normal drawing. Either
suggests a product-level entry point (for example a settings menu) rather than
returning the button to the main chrome.

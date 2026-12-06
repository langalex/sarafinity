# 0023 — Browser zoom is disabled app-wide

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

The drawing canvas declares `touch-action: none`, so Safari gives a drag or a
pinch over the canvas to the app (plan §8.1). The chrome sits outside that
element: the palette tray, the current-colour chip, the settings bar, the history
bar, and the gallery are siblings of the canvas container. They declared
`touch-action: manipulation`, which disables double-tap zoom but **deliberately
permits pinch-zoom** — the value means `pan-x pan-y pinch-zoom`.

A pinch that started on the palette therefore zoomed the whole page. The page
scale changed, the fixed-position chrome was cropped at the new edges, and the
camera's CSS-pixel viewport no longer matched what the user saw. The canvas was
not at fault; the gesture was simply the browser's from the first touch.

The plan already requires the app to stop Safari stealing scroll and zoom
(plan §8.1, §8.3). It did not say whether page zoom should be disabled across
the chrome or only on the drawing surface. The answer matters because browser
page zoom is also an accessibility feature: blocking it is a deliberate product
trade, not a bug fix that happens to be convenient.

## Decision

**The app disables browser page zoom everywhere.** Three layers, each covering a
different escape hatch:

1. **The viewport declaration** adds `maximum-scale=1, user-scalable=no`.
   Android and most embedded browsers honour it; iOS Safari has ignored
   `user-scalable=no` for accessibility since iOS 10, so it cannot be the only
   layer.
2. **`touch-action: pan-x pan-y`** replaces `manipulation` on the document
   baseline and on every chrome container and control. That value keeps
   single-finger panning — the gallery and the landscape palette rail still
   scroll — while removing the pinch-zoom permission. The canvas keeps `none`
   so it owns drags as well.
3. **`app/zoom-guard.ts`** is the behavioural backstop, installed by the
   composition root before either route mounts. It cancels two-finger
   `touchmove`, Safari's `gesturestart`/`gesturechange`/`gestureend`, ctrl/⌘ +
   wheel (the trackpad-pinch and mouse page-zoom spelling in Chromium), and
   ctrl/⌘ + `+`, `-`, or `0`. Unmodified `+`/`-`/`0` still drive the canvas
   camera.

The guard is app-wide rather than attached to the canvas container because
browser zoom changes the coordinate space the fixed chrome and the camera both
assume. A zoom that starts on a button is not more acceptable than one that
starts on the paper.

## Consequences

- **Easier:** the canvas always occupies the visual viewport the camera
  measured, so hit targets and rendered tiles stay aligned after a gesture on
  the chrome. The palette, chip, and bars keep their 48 pt layout at every
  moment.
- **Harder:** a low-vision user cannot enlarge the UI with browser page zoom.
  The app's own canvas zoom remains; the chrome does not scale. This is accepted
  because the UI is already sized for the iPad's fixed form factor (48 pt
  targets) and the alternative is a cropped, misaligned drawing surface.
- **Forbidden:** `touch-action: manipulation` on app chrome (it re-enables
  pinch-zoom), and a per-element guard that leaves any route or overlay
  unguarded. Both routes mount under the composition root's guard.
- **Not blocked:** the browser's own menu zoom, OS-level display zoom, and a
  user's browser setting. A page cannot reliably veto those, and the guard does
  not pretend to. The contract is "the app does not hand the gesture to the
  browser".
- The e2e suite (`tests/e2e/zoom-guard.spec.ts`) pins the guard: a two-finger
  touch move on the palette is cancelled, a single-finger move is not, gesture
  events and ctrl/⌘ zoom shortcuts are claimed, and the viewport declaration is
  present.

## Alternatives considered

- **Rely on the viewport meta tag alone.** Rejected: iOS Safari ignores
  `user-scalable=no`, which is the primary platform (plan R1/R2).
- **Set `touch-action: none` on every chrome element.** Rejected: it would
  break single-finger scrolling in the gallery and the landscape palette rail.
  `pan-x pan-y` removes only the pinch permission.
- **Attach the JS guard to the canvas container only.** Rejected: the reported
  defect is a pinch on the palette, which never reaches that element.
- **Cancel every `touchmove` at the document.** Rejected: it would break
  scrolling everywhere. The guard cancels only multi-touch moves.
- **Leave ctrl/⌘ + wheel and keys to the browser.** Rejected: the request is no
  browser zoom; a trackpad pinch arrives as ctrl+wheel outside Safari's gesture
  events, so leaving it would keep a second path to the same broken layout.
- **Suppress browser menu zoom too.** Rejected as impossible to do reliably and
  outside the page's contract.

## Revisit trigger

- A device pass shows users needing browser page zoom to read the chrome, or an
  accessibility review requires it. The guard can then be scoped to the drawing
  route while the gallery keeps page zoom.
- iOS Safari changes its `touch-action` or gesture-event behaviour in a way that
  makes the JS backstop redundant or insufficient; the ADR should record which
  layer is actually load-bearing on the then-current OS.

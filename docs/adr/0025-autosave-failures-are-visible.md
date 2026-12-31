# 0025 — A failed autosave is visible immediately

- Status: accepted
- Date: 2026-12-30
- Milestone: M4 (persistence), pulled forward from a device report

## Context

A user drew on an iPad, an error appeared in the debug panel at some point, and
everything drawn after it was gone. Two independent defects produced that, and
they compounded:

1. **One unencodable edit blocked every later edit.** A long gesture makes
   `buildPenStroke` emit one vertex more than the format accepts (10 001 points
   for a stroke whose sample spacing is clamped by the vertex budget, because the
   first and last samples are emitted on top of it). `object-codec.ts` refuses a
   stroke above 10 000 points, so `JournalBuffer.take()` threw — *before* clearing
   the queue. Every later append re-encoded the same poisoned head, threw again,
   and nothing drawn after that stroke was ever saved. The throw surfaced as an
   unhandled rejection from the frame body's `poll`, which is the error the user
   saw.
2. **A save failure had no user-facing channel.** `PersistenceService` recorded
   the failure on `lastError` and kept drawing; the only reader was the gallery
   hand-off. There is no save indicator in the drawing route, so a session could
   stop storing entirely and look completely normal. Worse, a boot failure —
   storage unavailable, the file held by the previous page, a corrupt container —
   leaves the session with *no persistence at all* while the canvas stays fully
   editable, silently.

The product rule the user stated: **the app must always store any changes; if it
cannot, it must show an error immediately.**

## Decision

**A save failure is a first-class, visible state of the drawing route.**

- **The queue cannot be poisoned.** `JournalBuffer.take()` frames each record on
  its own and returns the ones this build cannot encode in
  `JournalSnapshot.rejected` instead of throwing. A record that can never be
  written must not stop the records after it. The rejected edit is reported as
  `PERSIST_ENCODE_FAILED`, and that failure is **sticky** for the session: the
  loss is permanent, so a later clean append must not paint over it.
- **The two caps are one number.** `MAX_STROKE_VERTICES` (scene) and
  `MAX_STROKE_POINTS` (format) are still separate constants — `scene` is a leaf
  and may not import the format — but the stroke builder caps its resampled path
  at the limit, so the builder cannot emit a stroke the codec refuses. A test in
  `persist/format/object-codec.test.ts` asserts the two numbers agree and that a
  maximum-length stroke survives encode *and* journal framing.
- **Failures are typed and observable.** `PersistenceService` exposes
  `lastFailure(): SaveFailure | undefined` and `subscribeSaveFailures`, with the
  recovery (`undefined`) reported by the next write that lands. `SaveFailure` is
  `{ code: SaveErrorCode; detail }`: `SaveErrorCode` is the storage vocabulary
  plus `PERSIST_ENCODE_FAILED`, and `formatSaveError` maps it to one sentence with
  a next action. Raw platform text never reaches the banner.
- **The same state covers boot.** `attachDrawingPersistence` reports a failed
  boot into the same status (`app/save-status.ts`), so "no document at all" and
  "appends are failing" reach the user through one channel.
- **The banner is not debug chrome.** `ui/save-error-banner.ts` mounts on the
  drawing route, top-centre under the notch: `role="alert"`,
  `aria-live="assertive"`, `pointer-events:none`, no dismiss button. It appears
  the moment the status has a failure and hides when a save lands.

Deliberately *not* done: the route does not block drawing when saving fails. The
user's work stays on screen and in the scene, the banner says so, and a retry is
one more gesture away. Blocking the canvas would lose the ink the user can still
see, which is the outcome this ADR exists to prevent.

## Consequences

- **Easier:** a silent stop is no longer possible. Every path that can fail to
  store — append, checkpoint, encode, boot — reports to one place the route
  renders, and the unit plus e2e suites pin it (`says the drawing is not being
  saved when the file is held by another page`).
- **Harder:** the banner can now be on screen for a long time (a full disk is not
  self-healing). It is not dismissible by design; the `pointer-events:none` rule
  is what keeps it from stealing a stroke.
- A retry still happens on the next debounced poll or lifecycle flush, not on a
  timer. An idle app with a failing append retries when it next draws or when the
  page hides — the banner is what makes that wait honest rather than silent.
- The sticky `PERSIST_ENCODE_FAILED` only clears on reload. That is correct for
  a lost edit, but it means the banner can outlive its usefulness in a session
  that lost one early edit and then saved hundreds. Revisit if that shows up.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Show the error in the existing debug panel | It needs a triple-tap. The panel is a diagnostic for the device owner, not a save report; the whole failure was that nothing appeared without the gesture. |
| Block drawing / make the canvas read-only on failure | Throws away work the user can still see, and a transient lock would freeze the app. |
| Retry forever inside `poll` | A failed record whose encoding is broken never succeeds, so a retry loop is a permanent stall dressed as recovery. The queue must move past it. |
| Drop the whole buffer on an encode error | Silent loss of every edit in the burst, which is the bug being fixed. |
| A dismissible toast | The condition persists; a dismissed warning would leave the app silently unsaved, which is exactly the state the user reported. |
| Persist a "saving failed" flag for next launch | AGENTS.md §14 allows storage only for the document store and tool settings, and the failure is a property of the session, not the user. |

## Revisit trigger

- A device report of a long stroke failing to save again: the builder cap and the
  codec cap drifted, or a new object kind grew a cap the builder does not know.
- Autosave gains a real retry schedule (a timer or idle work), at which point the
  banner should clear on recovery more often than a new gesture.
- M5 ships an export path: a quota failure stops being terminal once "export"
  is one tap from the banner.

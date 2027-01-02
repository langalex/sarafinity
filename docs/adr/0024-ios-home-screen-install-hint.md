# 0024 — An iOS Safari "Add to Home Screen" hint, session-dismissible

- Status: accepted
- Date: 2026-12-07
- Milestone: M5 (M5-6 onboarding, pulled forward)

## Context

The app is a PWA (plan A6), but iPadOS has no install prompt. A site becomes an
app only through Safari's Share → Add to Home Screen flow, and plan §11.5 asks
for that to be explained in onboarding. Without a hint, a Safari visitor has no
reason to discover it.

Two constraints shape the hint:

- **It must not appear once installed.** A Home-Screen launch is the moment the
  advice has already been taken. Showing it again would make the app look like it
  does not know where it is running.
- **It must not nag.** The banner covers canvas space. A hint that returns every
  launch is worse than no hint, but AGENTS.md §14 forbids persisting anything
  outside the document store and tool settings, so a dismiss cannot be written
  to `localStorage`.

The remaining question is detection. There is no capability API for "can this
browser add a site to the Home Screen"; the answer is a user-agent fact.

## Decision

**Show a dismissible `role="note"` banner on iOS Safari when the app is not
running standalone, and nowhere else.**

- **iOS** means an `iPad`/`iPhone`/`iPod` user agent, or a `Macintosh` user agent
  with `maxTouchPoints > 1` (iPadOS reports a desktop user agent by default).
- **Safari** means the `Safari/` token without `CriOS`, `FxiOS`, `EdgiOS`,
  `OPiOS`, or `GSA/`. Those browsers are WebKit on iOS but cannot add a site to
  the Home Screen; in-app browsers omit the Safari token and are excluded by the
  same check. Desktop Safari fails the touch test.
- **Installed** means either `navigator.standalone === true` (WebKit's
  non-standard property) or `matchMedia('(display-mode: standalone)').matches`.
  Checking both costs one comparison and covers the two ways WebKit reports it.
  For that check to work before M5-11 ships a manifest, `index.html` declares
  `apple-mobile-web-app-capable=yes`: without it a Home-Screen launch opens in
  Safari's chrome and reports neither signal.
- **Dismissal** hides the banner for the rest of the page lifetime. It mounts on
  both product routes (drawing and gallery) but not the `?mode=bench` diagnostic;
  it lives on `document.body` because both routes replace their root's children.

The decision is a pure predicate over injected browser facts (`install-hint.ts`),
so the node suite can cover the UA matrix without a DOM.

## Consequences

- **Easier:** the one platform that needs onboarding instructions gets them, and
  the installed case is silent without any stored flag.
- **Harder:** the UA list is a moving target. A new iOS browser that embeds WebKit
  and gains Home Screen support will be missed until its token is known. The
  predicate is centralised so that update is one file and one test case.
- The hint reappears on the next Safari launch if the user dismisses it without
  installing. That is deliberate: the constraint is session-only storage, and a
  user who dismissed it can install anyway.
- The copy deliberately promises only that the icon lives with the other apps.
  It does **not** promise offline or a browser-bar-free launch: the manifest and
  service worker that would make those true are M5-11 and unbuilt. *Amended
  2027-01-02:* ADR 0027 ships the manifest (name and `display: standalone`), so
  the browser-bar-free launch is true; offline still is not, and the copy still
  does not claim it.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Show on every non-standalone browser | Instructs Android and desktop users to find a Share menu that differs or does not exist. |
| Persist the dismissal in `localStorage` | Violates AGENTS.md §14's "document store and tool settings only" rule for one banner. |
| A modal dialog | Blocks the drawing surface and traps focus for a non-critical tip. |
| Use `beforeinstallprompt` | Chromium-only (plan §11.5); iOS never fires it. |
| Detect WebKit instead of Safari | Chrome and Firefox on iOS are WebKit and cannot install; the hint would be wrong there. |

## Revisit trigger

- M5-11 ships a manifest and service worker; re-read the hint copy then, because
  offline and update prompts become true statements.
- Apple adds a programmatic install prompt to Safari on iOS.
- A user-agent change makes the iPadOS desktop-UA check unreliable (for example,
  a future iPad reports touch points of 0 in Safari).

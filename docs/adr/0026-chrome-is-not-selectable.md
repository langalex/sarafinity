# 0026 — App chrome is not selectable; the error log is

- Status: accepted
- Date: 2027-01-01
- Milestone: M2 (UI polish)

## Context

Every chrome element in the app is text or an icon the user never needs to copy:
the palette's colour names, the settings bar's labels, the history buttons, the
HUD's readout, and the gallery's titles and dates. All of it is reachable with a
stylus, and a stylus drag that starts on a label is indistinguishable from a
mouse drag that selects text.

On iPadOS a selection started this way is worse than useless: iOS raises the
magnifier and the callout menu over the drawing, and what ends up selected is a
fragment of a date or a colour name. A drawing app that answers a stray pen
gesture with a copy bar is showing browser chrome instead of being an app.

Only `src/app/shell.ts` (the canvas container) and
`src/ui/save-error-banner.ts` declared `user-select: none`, and both are the
wrong layer for the rest: the chrome mounts beside the shell (the palette, the
chip, the bars, and the gallery are siblings of the canvas container), so the
shell's rule never reaches them. Each new UI module would have had to remember
the property, and today three of them do not.

The exception is the debug error panel (`src/app/error-panel.ts`). Its entries
are the one text in the app that a user or a tester needs to copy out, because
reading a failure and pasting it into a bug report is the whole point of the
panel.

## Decision

**The document baseline is unselectable, and the error panel opts back in.**

`index.html` sets `user-select: none` (plus the `-webkit-` spelling) on `html,
body`, next to the `touch-action: pan-x pan-y` baseline that ADR 0023 put there.
`user-select` resolves `auto` against the parent, so every chrome element
inherits the rule wherever it mounts — including overlays and routes that do not
exist yet — without a per-module style entry.

`PANEL_STYLE` in `error-panel.ts` sets `user-select: text` on the panel, which
its `<li>` entries inherit. The exception is stated where the panel is built
rather than in a stylesheet rule matching `.error-panel`, so a panel that is
renamed or mounted elsewhere keeps it.

`tests/e2e/selection.spec.ts` pins both halves: computed `user-select` is `none`
on the body, the palette, the settings bar, the history bar, the chip, the HUD,
and the gallery; a drag across the gallery's dates selects nothing; and the
error panel and its entries answer `text`. The drag is the behavioural guard —
before this change it selected `Created Jan 1, 2027`.

## Consequences

- **Easier:** a pen drag over any label does nothing, on every route, without a
  per-element rule. The iOS magnifier and callout no longer appear over chrome,
  so a gesture that starts on the palette stays a gesture.
- **Harder:** the user cannot select the gallery's document titles or dates to
  copy them, and cannot highlight the HUD's numbers. Neither has a copy path
  today, and the file itself is the thing worth having, not its name in a list.
- **Not blocked:** the error panel's text, including its Clear button's
  neighbourhood, stays selectable and copyable. Focus, keyboard navigation, and
  the screen-reader output are untouched — `user-select` is a pointer-selection
  property, not an accessibility one.
- **Forbidden:** a per-module `user-select: none` as the mechanism for new
  chrome, and any second exception. If another panel needs copyable text, it
  should say so in its own style with a reference to this ADR, and the e2e spec
  should gain the matching assertion.

## Alternatives considered

- **Set the property on each chrome module's stylesheet.** Rejected: it is the
  status quo that missed three modules, and it makes every future overlay
  responsible for a document-level rule.
- **Set it in `shell.ts` only.** Rejected: the chrome is not inside the shell.
- **`user-select: contain` on the chrome so a selection cannot escape.** Not
  needed: the baseline is `none`, and `contain` would let a selection start
  inside a chrome element, which is the reported problem.
- **Disable selection only while a pen is detected.** Rejected: two input
  behaviours to test, and a mouse drag over a label is the same stray gesture on
  a desktop browser.
- **Make the error panel `user-select: all`.** Rejected: it selects the whole
  log on one tap, which fights reading a single entry.

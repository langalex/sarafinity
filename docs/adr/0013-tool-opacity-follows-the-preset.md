# 0013 — Tool opacity follows the preset; the settings bar has no opacity slider

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

Plan §7.6 says "**Opacity is a tool setting, not a color setting.** One slider
per tool, not per swatch." M2-14 shipped exactly that: a size slider and an
opacity slider, both writing the active tool's settings, beside the three preset
buttons.

In use, the opacity slider is the one control on the bar that needs a concept a
child does not have. Ink, Pencil, and Marker are the plan's own vocabulary for
"how much the stroke shows through", and each preset already carries an opacity
(1, 0.55, 0.4). A second continuous control asked the user to reason about a
percentage *and* to keep it consistent with the preset id — `setPreset` writes
the preset's opacity, so the slider immediately disagreed with the preset it sat
next to unless the user moved it. Two controls, one value, and no rule saying
which one wins.

The product rule that survives is the one §7.6 states as the *reason* for the
slider: opacity must not become a per-swatch property. That is untouched. What
changes is only the affordance: the preset chooses the opacity.

## Decision

**The settings bar exposes size and preset only.** Opacity remains a field of
`ToolSettings`, is still persisted per tool, and is still what the style resolver
paints with; `setPreset` is the user-facing write. No opacity slider is mounted.
A tool's opacity can still be different from its preset's default — the store
keeps `opacity` as its own field and `setOpacity` remains part of the public
surface for the future brush/text tools — but the v1 pen UI has no control that
sets it independently.

The size readout is replaced at the same time by a circle drawn at exactly the
tool's stored `widthPx`, colour, and opacity. That is a presentation change, not
a settings change: the input is still a labelled range control with the exact
value in `aria-valuetext` and a tooltip, so nothing is lost to assistive tech.

## Consequences

- **Easier:** one tap chooses both the brush appearance and its opacity, matching
  the plan's "one tap to the common case" (§7.6). The bar has one number, so the
  control and the ink cannot disagree.
- **Harder:** there is no way in the v1 UI to make an Ink stroke at 20% or a
  Marker at full opacity. If beta users ask for it, the fix is a preset, not a
  slider — presets are data in `scene/presets.ts`.
- **Forbidden:** a per-swatch or per-colour opacity. That was §7.6's actual rule
  and it still holds: `ToolSettings.opacity` is per tool.
- The preview circle must read the stored settings, not the preset defaults, or
  a persisted tuned opacity would preview wrongly. This is asserted in
  `ui/tool-size-preview.test.ts`.

## Alternatives considered

- **Keep the slider and remove the presets' opacity.** Presets would then differ
  only in blend, which is invisible on the bar and not enough to justify three
  buttons.
- **Keep both and make the slider authoritative.** It was the shipped state; it
  leaves the preset id permanently stale whenever the user tunes opacity, and the
  style table records a `preset` that does not describe the paint.
- **Collapse opacity into the colour (per-swatch alpha).** Explicitly forbidden
  by plan §7.6 and by the "no per-colour opacity" non-goal (§14.2).

## Revisit trigger

Beta feedback asking for a custom opacity, or the brush tool (M3) needing an
opacity control that is not preset-shaped. Either reopens the affordance
question; neither changes the per-tool data model.

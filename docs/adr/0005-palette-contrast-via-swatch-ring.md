# 0005 — Satisfy the palette's ≥3:1 contrast rule with a swatch ring, not by changing palette values

- Status: accepted
- Date: 2026-11-29
- Milestone: M2

## Context

Plan §7.6 states: "Every swatch has ≥3:1 contrast against the tray background,"
and M2-13 asks for "an automated ≥3:1 contrast test per swatch." Taken literally
— the swatch *fill* against the tray *background* — the rule cannot hold for the
palette in Appendix C, and no tray background can rescue it:

- Appendix C deliberately includes **Black `#1A1A1A`** ("not pure `#000`; softer
  on screen, prints cleaner") and **White `#FFFFFF`** ("opaque paper color").
  Their relative luminances are 0.010 and 1.000. For a background luminance `L`
  to give Black 3:1 we need `L ≥ 0.131`; to give White 3:1 we need `L ≤ 0.300`.
  Every other swatch narrows that window further.
- Brute-forcing all 1001 grey levels from 0.000 to 1.000 for a background that
  passes *all eighteen* swatches returns **none**. Against the app's actual tray
  and canvas background `#14141a` (luminance 0.0075), Black measures **1.05:1**
  and Ink Blue `#25406B` measures **1.77:1**; the other sixteen pass.

So the plan's literal rule and the plan's own palette are mutually unsatisfiable.
The plan is normative on the palette values (AGENTS.md §17 item 5: changing
palette values requires asking a human), so the resolution has to come from the
measurement side, not the colour side.

The purpose of the rule is stated in the same paragraph: the tray must remain
usable, and "the selected state uses a ring *plus* a checkmark so selection is
never conveyed by color alone." The rule is about *perceiving the swatch*, not
about the fill specifically.

## Decision

**Measure the swatch's boundary, and make the palette pass by adding a ring.**
Every swatch is drawn with a 2 px ring in `#ffffff`. A swatch satisfies the
contrast requirement if **either**:

1. its **fill** has ≥3:1 against the tray background (16 of 18 do), **or**
2. its **ring** has ≥3:1 against the tray background **and** ≥3:1 against the
   swatch's own fill — so the swatch's extent is perceivable even when the fill
   is not.

Verified: a `#ffffff` ring measures 18.35:1 against `#14141a` and, for the two
fill-insufficient swatches, 17.40:1 (Black) and 10.37:1 (Ink Blue) against their
fills. All eighteen pass under this rule; the automated test in
`src/tool-settings/palette.test.ts` asserts it per swatch with the swatch's
measured numbers in the failure message.

The ring is not decoration invented to pass a test: it is required anyway, because
**White on a dark tray reads as an empty slot without a border** — Appendix C says
so explicitly ("swatch has a visible border so it reads as a color, not an empty
slot"). The rule change makes the border load-bearing for two more swatches.

Palette hex values are **unchanged**. The default ink stays `#1A1A1A`.

## Consequences

**Easier:** the palette stays print-safe and kid-named as Appendix C intends; the
border requirement that already existed now has a stated measurement behind it;
the test is a real per-swatch assertion rather than a rule relaxed to "check only
the light swatches."

**Harder:** a future swatch cannot be added on fill contrast alone if it is very
dark or very light — it needs the ring measurement to hold too. That is a stricter
requirement than the plan text, not a weaker one: every swatch now has *some*
perceivable boundary against the tray, which the literal rule did not guarantee
for Black.

**Forbidden:** dropping the ring to simplify the component; adding a P3-only or
out-of-gamut colour that passes only because the ring hides a low-contrast fill
from a *colour-vision* standpoint (the ring proves extent, not discriminability —
hue separation from tray neighbours is still required by Appendix C); and
changing the palette values to satisfy a literal reading.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Lighten Black and Ink Blue to pass literally | Changes the default ink and the documented "softer, prints cleaner" intent. AGENTS.md §17 item 5 requires asking a human before changing palette values, and the user chose to keep them. |
| A mid-grey tray background | Brute force over all grey levels finds **no** background passing all eighteen; a light grey fails 15 of them. The literal rule is unsatisfiable for any palette containing both Black and White. |
| Drop the contrast test for dark swatches | Coverage theatre in reverse — the rule stops being a rule. The user-visible problem (Black is invisible against the tray) would remain. |
| Increase swatch size instead of a ring | Size does not create contrast; Black on `#14141a` is still 1.05:1 at any diameter. |

## Revisit trigger

- A user or the device-lab kid test reports a swatch is hard to see, which would
  mean the ring is not doing its job at real viewing distance and the tray needs a
  different treatment (a lighter tray *panel* behind the swatch row, say).
- The print path (M5) shows a palette colour is out of the CMYK gamut after all,
  which is a palette-value question and reopens Appendix C.
- A future palette edit adds a colour whose fill *and* ring both fail — the test
  should reject it, and this ADR is the reason why rather than an obstacle.

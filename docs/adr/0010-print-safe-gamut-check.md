# 0010 — Check print safety with a CIELAB chroma bound, not a CMYK conversion

- Status: accepted
- Date: 2026-11-30
- Milestone: M2

## Context

Plan §7.6 says every palette colour is "print-safe by construction", and M2-13
asks for that claim to be *checked* — "all swatches inside a print-safe sRGB
subset (cross-check with §9.9 PDF path)". Until now the claim lived only in a
comment in `src/tool-settings/palette.ts`; nothing measured it, so a future
palette edit could add an sRGB-vivid swatch and no test would notice.

A faithful check would convert every colour to CMYK through an ICC profile and
test whether it is inside the press gamut. That needs a profile and a rendering
intent — that is, a colour-management dependency (AGENTS.md §1 item 9, §12) and
a policy decision about which press and paper the app targets. The PDF path
(plan §9.9) is M5 and has not chosen either.

What the palette was actually chosen for is narrower and measurable: **moderate
chroma at every lightness, no neon.** Appendix C's eighteen colours all sit
below 81 CIELAB chroma. sRGB neons sit far above it — pure green at ~120, pure
blue at ~134, magenta at ~116 — and those are exactly the colours that turn to
mud on a CMYK press. The gap is wide enough to be a real gate rather than a
number tuned to the current data.

## Decision

`src/tool-settings/print-gamut.ts` computes a colour's **CIELAB chroma**
(`sqrt(a*² + b*²)`, via linear sRGB → XYZ → Lab under D65) and
`isPrintSafeHex` accepts it when the chroma is **≤ 85**. `PRINT_SAFE_MAX_CHROMA`
is a named constant with the test asserting every palette colour, every
shade-sheet colour derived from the palette, and the grayscale row against it.

The check is a **chroma-only** bound. Lightness is deliberately discarded
because it is not a print-safety property: a saturated dark navy and a pale tint
both print, a neon green does not. It is also *not* a distance to white — the
name `printGamutDeltaE` records that a caller measures "distance from grey",
which is chroma.

Boundary facts the tests pin, so the threshold cannot drift silently:

- Cyan `#00FFFF` measures ~50 and **passes** — it is a process-ink primary, and a
  rule that rejected it would reject the ink it exists to protect.
- Pure green/magenta/blue **fail**.
- Black `#1A1A1A`, White, and every grey measure ~0 and always pass, which is
  what makes the rule safe to apply to the grayscale row.

## Consequences

**Easier:** M2-13's "print-safe subset" claim is now a test, and a palette edit
that adds a neon fails it before it reaches a printed page. The check is pure,
dependency-free, and runs in the existing `node` unit suite in under a
millisecond.

**Harder / limited:** this is **not** a CMYK proof. A colour inside the chroma
bound could still be out of a specific press gamut in a specific rendering
intent; the test pins the property the palette was *chosen* for, not an
exhaustive colour-managed guarantee. When M5 builds the real PDF export it must
add the profile-based check (the revisit trigger below); this ADR is a floor,
not a substitute.

**Forbidden:** treating `isPrintSafeHex` as licence to add arbitrary colours
below the bound without the Appendix C hue-separation rule, and widening the
bound to admit a colour that only looks printable.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Ship an ICC profile and convert per swatch | A colour-management dependency and a press/paper target this milestone does not have. It would block M2-13 on an M5 decision. |
| Test "is this colour in the sRGB cube" | Every palette colour is sRGB by definition, so the test would be vacuous. |
| Test distance to the RGB cube's centre or to white | Rejects honest saturated-but-printable colours (Lava, Ocean) while missing some neon geometry; it measures the wrong axis. |
| Leave it as a code comment | The status quo M2-13 explicitly asked to replace. A claim with no test is how the bug ships. |

## Revisit trigger

When M5's PDF path lands with a concrete ICC profile and rendering intent, add
the profile-based conversion as the primary check and keep this one as a cheap
pre-filter. If a device-lab print shows a palette colour reproducing wrong, the
bound is wrong and this ADR reopens.

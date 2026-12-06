# 0020 — Vendor permissively licensed icon artwork for the preset buttons

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

ADR 0019 put a glyph on each pen-preset button and shipped four hand-authored SVG
glyphs (`ui/tool-preset-icon.ts`). They were adequate but not professional icon
work: straight-line paths on an arbitrary 24-unit grid, drawn to resemble a mark
rather than by an icon designer. A maintainer asked for a real icon library.

AGENTS.md §12 allows this in principle (added *and* dev dependencies are fine so
long as they improve correctness), with one hard constraint: **new dependencies
require an ADR, a bundle-size measurement, a licence check, and a Safari-on-iPadOS
confirmation**, and the licensing allowlist is MIT, ISC, BSD-2/3, Apache-2.0, OFL.

Three libraries were evaluated against the four presets (`ink`, `pencil`, `marker`,
`nib`). The binding constraint is the **nib**: it must read as a calligraphic pen,
not as a generic fountain pen, or the button lies about what the tool does.

| Library | Licence | Ink | Pencil | Marker | Nib |
|---|---|---|---|---|---|
| Lucide (`lucide-static`) | ISC | `pen` | `pencil` | `highlighter` | **none** |
| Phosphor (`@phosphor-icons/core`) | MIT | `pen` | `pencil` | `highlighter-circle` | `pen-nib` ✓ |
| Tabler | MIT | ✓ | ✓ | ✓ | no `pen-nib` in 3.55 |

Lucide covers three presets exactly and has no nib. Phosphor has a true `pen-nib`
(a fountain-pen nib, filled, on a 256-unit grid). Neither library covers all four.
`lucide-static` is also a ~60 MB package (6,897 files) for four marks.

## Decision

**Vendor the four SVG files; add no dependency.**

- Three glyphs from Lucide (`pen`, `pencil`, `highlighter`) and the nib from
  Phosphor (`pen-nib`). Files live in `src/ui/icons/{lucide,phosphor}/`, beside
  the full upstream `LICENSE` text and a `README.md` mapping file → preset →
  upstream version → licence.
- `tool-preset-icon.ts` keeps the **path data as a transcription** of those files,
  so the source of truth is in the tree and a review can diff `d` against the
  vendored `.svg`. It normalises both families into one 24×24 render path: Lucide
  is stroked and authored on a 24-unit grid; Phosphor's nib is filled on a 256-unit
  grid and is scaled by `256/24` in a `<g>`. Paint channel is chosen per path
  (`stroke` for Lucide, `fill` for the nib), and the other channel is `none`.
- The button keeps its accessible name, `aria-pressed` selection, and 48 pt target
  exactly as ADR 0019 specified; only the artwork changed.
- Attribution travels with the code: `icons/README.md` and the two `LICENSE`
  files are not removable without dropping the icons.

## Consequences

- Easier: the icons are designer-quality and legally unambiguous. A future change
  is a file swap plus a version line in the README. No build step, no network at
  runtime, no new bytes of JS.
- Harder: updates are manual. The transcription in `tool-preset-icon.ts` must be
  kept in step with the vendored files; a regression test asserts each preset's
  path count so a dropped path fails CI, but a *changed* path is caught only by
  review of the diff.
- Forbidden: hand-editing the vendored path data without a new attribution note;
  removing a `LICENSE` file; and mixing families per glyph without recording which
  set each came from (the README table is the record).
- The two families are visually distinct in style (Lucide is uniform 2 px stroke,
  Phosphor is a solid silhouette). Accepted: the nib *should* look different, and
  at 24 px on a dark bar the four read as one family.

## Alternatives considered

- **`lucide-static` as a dev dependency, reading the files at build time.**
  Rejected: a 60 MB dev dependency and a documented script to produce four fixed
  icons; vendoring is smaller, reviewable, and offline by construction.
- **`lucide` as a runtime dependency.** Rejected: ships a runtime module and needs
  its own licence/bundle work for four constant glyphs.
- **Lucide only, substituting `pen-tool` for the nib.** Rejected: the maintainer
  asked for a real nib, and `pen-tool` reads as a bezier tool, not a calligraphic
  pen whose angle sets width.
- **Keep the hand-drawn glyphs.** Rejected: the original request was for a
  library's artwork.

## Revisit trigger

- Lucide adds a calligraphic or nib icon: switch the nib to Lucide for one family.
- The 256→24 rescale of Phosphor's nib loses detail at 24 px on a real iPad
  (the manual device check in `docs/DEVICES.md`).
- The app grows to many icons: at that point a tree-shaken package with this ADR
  superseded is the better trade than vendoring each file.

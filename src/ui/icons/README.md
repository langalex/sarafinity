# Vendored third-party icons

The pen-preset buttons (M2-14) use four third-party glyphs. They are **copied into
this folder**, not installed as a package: four fixed marks do not justify a
dependency, and a vendored file is reviewable, diffable, and offline by
construction (AGENTS.md §12 "prefer small, focused packages"; ADR 0020).

| File | Preset | Upstream | Version | Licence |
|---|---|---|---|---|
| `lucide/pen.svg` | `ink` | [Lucide](https://lucide.dev) `pen` | lucide-static 1.88.0 | ISC |
| `lucide/pencil.svg` | `pencil` | [Lucide](https://lucide.dev) `pencil` | lucide-static 1.88.0 | ISC |
| `lucide/highlighter.svg` | `marker` | [Lucide](https://lucide.dev) `highlighter` | lucide-static 1.88.0 | ISC |
| `phosphor/pen-nib.svg` | `nib` | [Phosphor](https://phosphoricons.com) `pen-nib` | @phosphor-icons/core 2.1.1 | MIT |

Both licences are on the AGENTS.md §12 allowlist. The full licence text that each
upstream ships is kept beside the icons (`lucide/LICENSE`, `phosphor/LICENSE`) and
must remain in every copy or redistribution of the app.

## Why two sets

Lucide has no calligraphic-nib glyph, so the thick/thin pen uses Phosphor's
`pen-nib`, which is the shape users recognise for a pen whose angle sets the
stroke width. The other three come from Lucide so the ink/pencil/marker family
shares one visual language. The nib is a filled glyph (Phosphor draws at
`viewBox="0 0 256 256"`) and the rest are stroked (Lucide, `viewBox="0 0 24 24"`);
`tool-preset-icon.ts` normalises both into one render path so the bar stays
consistent.

## Updating

Re-download the listed file at a new pinned version, review the new path data as a
one-line image change, and update the table above. Do not hand-edit the path data;
a modified icon needs its own attribution note.

# 0006 — Layers are not user-visible in v1

- Status: accepted
- Date: 2026-11-29
- Milestone: M2

## Context

Plan §6.4 specifies a layer list in the manifest with per-layer `z`, visibility,
opacity, and a locked flag, and says "format supports N from day one." Plan
§14.1 item 3 left one question open, to be settled at M2: *are layers
user-visible in v1?* M2-3's "layer scaffolding" and part of its status line were
blocked on the answer.

The forces:

- **Scope discipline is the plan's main risk mitigation** (plan §14 risk R8 lists
  "scope creep (sync, shapes, layers)" explicitly). A layer panel is a real
  feature — reorder, rename, hide, opacity, merge, and the undo semantics of each
  — not scaffolding.
- **The data model already carries everything a layer UI would need.**
  `SceneObjectBase.layerId` exists (plan §6.1), the tile draw plan already sorts
  by `(layer, z, id)` (`render/tile-draw-plan.ts`), and `SceneStore` is
  layer-agnostic — it stores and queries objects without knowing how many layers
  exist. Every object is created on a single `base` layer today.
- **A layer panel with nothing behind it is worse than no panel.** A v1 UI needs
  visibility and ordering at minimum, which means the rasterizer honouring a
  layer visibility set, the store tracking a layer list, and the format growing a
  layer table — all of which is M4-format work and M6-UI work, not M2 work.
- **The M3 tools do not need it.** Brush and text reuse the same single layer.

## Decision

**Layers are not user-visible in v1.** No layer panel, no layer creation,
reordering, hiding, or opacity UI in M2 or later v1 milestones. The plan's M6
backlog item 3 ("Layer panel (visibility, opacity, reorder, merge)") is the
intended home for the feature.

The *model* keeps what it already has and nothing more:

- `layerId` stays on every object and is compared in paint order, so a document
  loaded in a future version with more than one layer paints in the right order
  without code changes.
- Every v1 object is created on the single `base` layer (`app/drawing.ts`).
- **No layer list is added to the app state, the store, or the format.** Adding a
  layer table with no UI to drive it is the "build hooks for a decided-against
  feature" AGENTS.md §1 item 10 forbids.

M2-3's other gaps are closed separately: the pen preset becomes part of
`StyleSpec` with M2-10, and that is the last piece of the style spec the plan
lists.

## Consequences

**Easier:** M2-3 closes without inventing product behaviour; the single-layer
invariant means the rasterizer needs no visibility filter, the store needs no
layer list to keep consistent with the file format, and M4's format work is
unblocked from a UI question. The layer *dimension* of paint order is already
correct and tested.

**Harder:** when the M6 layer panel lands, the format will need a layer table and
a migration for documents written before it — a forward-compatible additive
change, which is the same cost as adding it now, but paid by the version that
needs it.

**Forbidden:** building a layer list "because the format will need one"; exposing
`layerId` in any UI; adding per-layer opacity or visibility to `StyleSpec` or the
store; treating the single `base` layer as a placeholder to be special-cased
(paint order must keep working for N layers without a flag).

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Build the layer panel in v1 | A new product feature outside the M2 task list, outside v1's stated scope, and large enough to need its own milestone item and format work. Explicitly named in plan §14 risk R8. |
| Add a layer list to the model with no UI | The "hook for a decided-against feature" AGENTS.md §1 item 10 forbids: state with no writer and no reader is an untested liability that the format would then have to serialize. |
| Defer the decision again | It blocks M2-3 and was explicitly scheduled for M2. Deferring is how scope questions become legacy code. |

## Revisit trigger

- Beta feedback asks for layers, or the M6 backlog is scheduled — then this is
  superseded, with the format change and a migration ADR.
- M4's format work discovers that layers need to be in the manifest *before* the
  first real documents exist, which would make now the cheap moment rather than
  later. (If so, that is a new ADR; this one is about the UI, and the format
  section already permits N.)

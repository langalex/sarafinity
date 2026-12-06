# 0018 — A multi-image gallery backed by a JSON sidecar

- Status: accepted
- Date: 2026-12-06
- Milestone: M4

## Context

The app opened exactly one document: `document-session.ts` always resolved
`default.srfn`, and the document id in its manifest was effectively fixed. The
product needs several images per device: a gallery with a preview of each, a way
to open one or create another, deletion behind a confirmation, ordering by last
access, and the creation and last-access dates under each image.

Two constraints shape the storage decision:

- The `.srfn` container is a **normative, checksummed format** (`docs/FORMAT.md`).
  Gallery metadata is presentation state, not artwork. Storing it inside the
  container would force a format version bump, and updating a preview would mean
  rewriting an artwork file — exactly the operation a crash must not be able to
  turn into lost ink.
- Listing images by opening every `.srfn` would parse the whole container per
  card. OPFS also exposes no modification time, so the filesystem cannot answer
  "which was opened last?" or "when was this created?".

The first-install document is named `default.srfn` with manifest id
`sarafinity-default`; the existing persistence tests and stored documents depend
on that identity, so it cannot be replaced by a ULID retroactively.

## Decision

**Images are `.srfn` files; the gallery is a separate route over a JSON
catalog.** A `catalog.json` sidecar in the same OPFS directory stores, per
document, its catalog id, file name, creation time, last-access time, and a
small JPEG preview data URL. The file names remain the source of truth: a
missing or corrupt catalog is rebuilt by discovering `.srfn` files, and a row
whose file is gone is hidden.

Identity and routing:

- New images use a 26-character ULID as both document id and file name
  (`<id>.srfn`). The first image on a fresh install keeps the legacy
  `sarafinity-default` / `default.srfn` identity.
- `/` opens the most recently accessed image, or creates the legacy first image
  when storage is empty. `?doc=<id>` opens that image; `?doc=<id>&new=1` creates
  it when its file is absent.
- The gallery is `?view=gallery`, a boot route rather than a modal, and opening a
  card navigates to `?doc=<id>`. A document switch is a page load, not an
  in-place teardown of the live scene.

Metadata and deletion:

- Dates are displayed with the browser's `Intl.DateTimeFormat` (`dateStyle:
  'medium'`) in the device locale and time zone, wrapped in `<time datetime>`
  elements that keep the instant machine-readable. This is chrome formatting
  only; it does not affect document rendering or the catalog's sort order.
- Opening a document writes its last-access time after the document is attached,
  so a failed open does not move it to the top.
- Previews are rendered from the live scene by `render/thumbnail.ts`, which
  reuses the tile path's outline builder and paint order. They are captured when
  the user leaves the drawing for the gallery, after the journal flush, never
  from the rAF loop, and stored as a JPEG data URL. Closing the tab without
  visiting the gallery leaves the previous preview until the next capture.
- Delete removes the `.srfn` file first and the catalog row second. The gallery
  uses a two-step inline confirmation (Delete → Delete? / Cancel) followed by a
  modal `<dialog>` (Cancel / Delete image); the native `confirm()` prompt is not
  used, and a failed file deletion leaves the card visible with an error message.

Catalog writes are staged in `catalog.json.tmp`, parsed back, and only then
copied over the target. Read-modify-write sequences are serialized within one
client so two touches in the same frame cannot overwrite each other. Cross-tab
writes remain last-writer-wins, which is the same M4 multi-tab locking gap the
document files already have.

## Consequences

**Easier:** the artwork format is untouched, previews and sorting are cheap, and
a corrupt catalog costs metadata rather than drawings. A new image is one ULID
mint plus one file creation, and the gallery never parses document containers.

**Harder:** two stores must be kept consistent, and a discovery merge has to
decide what to do with rows and files that disagree. A rebuilt catalog stamps
discovered files with "now" for both dates and has no preview, so dates are
best-effort metadata, not a historical guarantee. A preview is as old as the last
gallery transition; opening and immediately reloading a document can show the
previous preview. Deletion has no trash; the two-step confirmation is the only
guard.

**Forbidden:** adding gallery or preview fields to the `.srfn` format without a
new ADR and format version, treating `catalog.json` as authoritative for which
artwork exists, or initializing a second I/O client just for the gallery while a
document is open.

## Alternatives considered

- **A catalog chunk inside `.srfn`.** Would keep one file per image but force a
  format version bump and make preview updates rewrite the artwork container.
  Rejected: metadata writes must never risk ink.
- **IndexedDB for the catalog.** Adds a second persistence technology with its
  own quota, transaction, and recovery rules; OPFS is already the document store
  and its `IoClient` commands are sufficient.
- **Opening every `.srfn` to build the gallery.** Honest about dates if they were
  stored in the manifest, but requires a format change anyway and makes the
  gallery cost proportional to all artwork ever drawn. Previews would also have
  to be rendered on the gallery route.
- **In-place document switching on one page.** Avoids a navigation but requires
  disposing and rebuilding the scene, renderer, input, and persistence in a
  known-safe order; a failed open would leave the app in a half-switched state.
  A boot route is simpler and matches the existing composition root.

## Revisit trigger

A need to rename, search, or import images; catalog write contention between
tabs; the catalog approaching its size cap because of previews; or a user request
to undo deletion, which would need a trash area or a deferred file delete.

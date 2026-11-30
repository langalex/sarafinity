# 0009 — A fixed footer after the manifest, with the journal appended to EOF

- Status: accepted
- Date: 2026-11-30
- Milestone: M4

> Supersedes nothing; it resolves an ambiguity left open by plan §9.2's strategy
> F sketch. `docs/FORMAT.md` is the normative description of the layout this ADR
> chose.

## Context

Plan §9.2 sketches strategy F for the `.srfn` container: "append a new footer
after each flush; the header stores the offset of the latest valid footer,
updated last with a CRC. A torn footer is detected by CRC and the previous footer
offset is recovered by scanning backward from EOF (bounded scan, e.g. 64 KB)."

That works while a file is small, and it has one clear virtue: the newest footer
is always at the end, so recovery can find it by looking near EOF. Building the
codec surfaced two problems with it for *this* app's write pattern:

1. **Backward scanning does not survive a large journal.** The scan window is
   bounded (the plan says 64 KB), but a journal can grow to several megabytes
   between checkpoints (the plan's own trigger is 8 MB / 10 000 records). The
   newest footer then sits far outside the scan window, and recovery falls back
   to the *previous* footer — silently losing every edit after it.
2. **Every flush rewrites the header pointer and appends a footer.** Two writes
   per flush, the first at offset 12 (the header), which is a small random write
   into the front of the file. On OPFS that is fine, but it is strictly more
   work than one append and it creates an ordering hazard: a crash between the
   footer append and the header patch leaves a footer nothing points to.

The autosave requirement (plan §9.4: flush 250–500 ms after the last edit, never
during a stroke) makes flushes frequent, which makes "one pure append per flush"
worth optimizing for.

## Decision

**Place a fixed 64-byte footer immediately after the meta chunk, and let the
journal append to end-of-file behind it.**

- File order is header → meta → footer → index region → journal region.
- The footer's offset is therefore **derivable**: `64 + framedLength(metaChunk)`.
  The reader never scans for it; the header's `footerOffset` is redundant
  validation. A torn header still opens the file, because the meta chunk is
  self-framing and the footer follows it by arithmetic.
- A flush is a **single append** of journal bytes. Nothing before the append
  point is touched, so a crash mid-flush leaves only a torn tail, which the
  journal's per-record framing and checksum detect; the intact prefix replays.
- The footer's `journalEnd` records the journal's end *at build time*; the reader
  decodes the journal from `journalStart` to EOF. A checkpoint (a fresh container
  written to a temp file and copied over the target) re-establishes an exact
  bound and truncates the journal.
- Recovery is arithmetic, not scanning. `FILE_CORRUPT_FOOTER` still exists for a
  genuinely bad footer, but "the header pointer is wrong" is no longer fatal.

## Consequences

- **Easier:** one append per autosave; no header rewrite on the hot write path;
  crash recovery does not depend on a scan window; the footer offset is a
  computed value that a test can assert.
- **Harder:** a checkpoint must rewrite the whole file (it already did under
  strategy F); the journal is not bounded by the footer after appends begin, so
  "how big is the journal?" is `fileLength - journalStart`, not
  `journalEnd - journalStart`. The latter is documented in `docs/FORMAT.md` and
  is why the field is named for its build-time meaning.
- **Forbidden:** relying on a trailing footer or a backward scan. A future
  format change that wants a trailing directory must bump the version and
  provide a reader that understands both.

## Alternatives considered

1. **Plan strategy F literally** (footer at end, backward scan). Rejected for
   the reasons above: the scan window is smaller than a realistic journal.
2. **Footer at end, pointer in header, no scan.** Simpler than F, but still two
   writes per flush and the crash-between-writes hazard; and a torn header loses
   the only pointer. Rejected.
3. **Double header** (a copy at start and end). More bytes and more code for a
   recovery path arithmetic already solves. Rejected.

## Revisit trigger

A measurement showing the fixed footer costs open speed, or a format change that
needs a trailing structure (for example an in-place tile-cache region addressed
from the end). Either reopens the layout with a version bump and a migration.

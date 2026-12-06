# `.srfn` file format (v2)

**Status: normative for format version 3.** This document and the codec in
`src/persist/format/` must agree; if they do not, the doc is wrong (AGENTS.md
§9.1). The codec is the source of truth for exact offsets; this file states the
layout, the invariants, and the compatibility rules.

Everything is **little-endian**. All multi-byte integers are fixed width and
unpadded. Every block carries a checksum, because a torn write or a truncated
file is the failure this format exists to survive.

## Goals

1. **Open without reading everything.** A footer written near the front of the
   file locates the index; the index holds per-bucket summaries, so a reader can
   decide which geometry to hydrate without scanning objects.
2. **Write without rewriting the middle.** A committed edit appends journal
   records to the end of the file. Nothing before the append point moves, so an
   interrupted write can only leave a torn tail.
3. **Never lose more than the tail of one append.** Journal records are
   individually framed and checksummed; a torn record is detected and the intact
   prefix before it replays.
4. **Fail safely on corrupt input.** A parser never trusts a length, count, or
   offset; a bad block is a typed error, never an exception escaping into the UI.

## File layout

```
offset 0    ┌────────────────────────────────────────────┐
            │ Header, 64 bytes                           │
            ├────────────────────────────────────────────┤
            │ Meta chunk: manifest (JSON-free binary)     │
            ├────────────────────────────────────────────┤
            │ Footer, 64 bytes                           │  ← footerOffset = 64 + metaChunk
            ├────────────────────────────────────────────┤
            │ Index region                               │
            │   summary chunk                            │  ← footer.indexOffset
            │   bucket chunk 0                           │
            │   bucket chunk 1 …                         │
            ├────────────────────────────────────────────┤
            │ Journal region (framed records)            │  ← footer.journalStart
            │   … appended to end of file …              │
            └────────────────────────────────────────────┘
```

**The footer precedes the index and journal**, and the journal runs to
end-of-file. This is a deliberate departure from plan §9.2 strategy F ("append a
new footer after each flush"); see
[ADR 0009](adr/0009-fixed-footer-append-only-journal.md). The practical
consequence: the footer's offset is *derivable* (`64 + framelength(metaChunk)`),
not something the reader has to locate by scanning, and a flush is a pure
append.

## Header (64 bytes)

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 4 | magic | ASCII `SRFN` |
| 4 | 2 | version | u16; this build writes `3` and reads `1`–`3` |
| 6 | 2 | flags | u16; `0` in v1 and v2, reserved |
| 8 | 4 | chunkSpanWorld | u32; storage bucket grid edge, default 4096 |
| 12 | 8 | footerOffset | u64; offset of the footer |
| 20 | 4 | headerBytes | u32; `64`, so a future header can grow |
| 24 | 36 | reserved | zeros |
| 60 | 4 | headerCRC32 | CRC-32 over bytes `[0, 60)` |

A bad magic is `FILE_BAD_MAGIC`; a version above `2` is `UNSUPPORTED_VERSION`; a
version below the readable floor is `FILE_BAD_VERSION`; a checksum mismatch is
`FILE_CORRUPT_HEADER`. The reader locates the footer from the meta chunk
regardless, so a wrong `footerOffset` is recoverable, not fatal.

The footer carries the same version and **must equal the header's**;
`parseContainer` rejects a mismatch as `FILE_CORRUPT_FOOTER`. Both record and
journal decoding use the header's version, because the record layout depends on
it (see "Object record" below).

## Chunk frame

Both the meta chunk and every bucket chunk use one frame:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | kind |
| 1 | 1 | flags (0; reserved for a compression id) |
| 2 | 2 | reserved (0) |
| 4 | 4 | payloadBytes (u32) |
| 8 | payloadBytes | payload |
| 8 + payloadBytes | 4 | crc32 over the payload |

Chunk kinds: `1` meta, `2` objects (one bucket), `3` summary, (`4` reserved).
An **unknown kind is skippable** (forward compatibility); a known kind whose
checksum fails is `FILE_CORRUPT_INDEX`.

## Meta chunk payload (manifest)

| Size | Field |
|---|---|
| 2 | documentId byte length (≤ 256) |
| n | documentId UTF-8 |
| 4 | chunkSpanWorld (u32, mirrors the header) |
| 4 | objectCount (u32, ≤ 1 000 000) |
| 4 | styleCount (u32, ≤ 65 536) |
| … | styleCount × style row |

Style row: `u8` colour length + colour UTF-8 (`^#[0-9a-fA-F]{6}$`), `f32`
opacity ∈ [0, 1], `f32` width > 0, `u8` blend (`0` source-over, `1` multiply),
`u8` preset (`0` ink, `1` pencil, `2` marker, `3` nib). Styles are dense: style id
`i` is the `i`-th row, one-based. Tag `3` (the calligraphic nib pen, ADR 0018) was
added in format version 3: a nib row needs no new field — the stroke's outline is
stored as geometry and the row already names its preset — but an older reader
would reject the unknown tag as `FILE_BAD_FIELD`, so the version moved with it.

## Summary table (first chunk of the index region)

The summary chunk's payload is a `u32` row count followed by fixed-stride rows of
**44 bytes**:

| Size | Field |
|---|---|
| 4 + 4 | bucketI, bucketJ (i32) |
| 16 | bucket world rect (4 × f32) |
| 4 | objectCount (u32) |
| 8 | bucket chunk offset (u64, absolute) |
| 8 | bucket chunk length (u64, frame included) |

The fixed stride is what lets a reader binary-search the table and seek a bucket
without inflating its geometry (plan §9.3). A row whose rect is inverted, or
whose range runs past EOF, is `FILE_CORRUPT_INDEX`.

## Bucket chunk payload

`u32` object count, then that many object records. The count must equal the
summary row's `objectCount`, or the file is corrupt.

## Object record

Only `pen` exists in v2. Every record starts with a `u8` kind tag (`1` = pen):

| Size | Field |
|---|---|
| 2 | id byte length (≤ 256) + UTF-8 id |
| 2 | layer id byte length + UTF-8 |
| 8 | z (f64) |
| 4 | styleId (u32) |
| 8 | seed (f64) |
| 32 | bbox (4 × f64) — **v2**; v1 stored 4 × f32 |
| 16 | origin x, y (2 × f64) — **v2 only** |
| 4 | pointCount (u32, 2 … 10 000) |
| 1 | hasPressure (`0`/`1`) |
| 4·n | xs (f32 × n) — offsets from `origin` in v2 |
| 4·n | ys (f32 × n) — offsets from `origin` in v2 |
| 4·n | pressure (f32 × n, present only when `hasPressure`) |

**v2 positions are origin-relative** (ADR 0012). `xs`/`ys` are float32 offsets
from the f64 `origin`, which is stored at the centre of the stroke's centreline
bounds. That keeps a stroke's precision a function of its own extent rather than
of its distance from the document origin, which is what makes drawing work at
16384× zoom anywhere in ±1e6 world space. The origin must be finite; otherwise
the record is `FILE_BAD_FIELD`. The bbox is also f64 in v2: it is the rect the
spatial index and tile culling use, and a v1 f32 bbox at world 1e6 rounds inward
by up to 0.03 units — a thousand device pixels at the zoom ceiling — which would
cull ink the stroke covers. v1 records decode their f32 bbox unchanged.

**Reading v1.** A v1 record has no origin fields and its `xs`/`ys` are absolute
world coordinates. The decoder synthesises `origin = (0, 0)`, which reproduces
the stored coordinates exactly, so a v1 file opens with no rewrite pass and the
next checkpoint writes it as v2. The reader never writes v1.

Point count is capped **before allocation** (a hostile length costs one
comparison, not gigabytes). The bbox must be finite and non-inverted; an invalid
one is `FILE_BAD_FIELD`.

## Footer (64 bytes)

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `SRNF` (`0x464E5253` LE) |
| 4 | 2 | version (u16) |
| 6 | 2 | flags (0) |
| 8 | 8 | indexOffset (u64) |
| 16 | 8 | indexBytes (u64) |
| 24 | 8 | journalStart (u64) |
| 32 | 8 | journalEnd (u64; the journal's end at build time) |
| 40 | 8 | journalLsn (u64) |
| 48 | 8 | checkpointLsn (u64) |
| 56 | 4 | footerBytes (u32; `64`) |
| 60 | 4 | footerCRC32 over `[0, 60)` |

`journalEnd` is the file end at build time. Because the journal appends past it,
a reader decodes the journal from `journalStart` **to end-of-file**, not to
`journalEnd`. `journalEnd` is retained so the footer's own size and checksum
cover a complete, self-consistent description of the file as written.

## Journal record frame

```
[len u32][type u8][seq u64][payload …][crc32 u32]
```

`len` is the **body** length: everything from `type` through the payload,
excluding the length prefix and the trailing checksum, so the frame is exactly
`len + 8` bytes. `type` `1` is a scene op. `seq` is the LSN, monotonic.

Payload is a scene op: `u8` kind (`1` add, `2` remove), then either an object
record (in the container's version layout) or a length-prefixed id.

**Style ids in a journal record are indices into the same checkpoint's manifest
style table.** A journal `add` names a `styleId` but carries no style row —
styles exist only in the manifest — so a record naming a row at or beyond the
manifest's `styleCount` cannot be resolved on open. The writer must therefore
not journal such a record until a checkpoint has rewritten the manifest with the
row (the app does this through `src/persist/style-guard.ts`). A reader that
meets an unresolvable id has a corrupt or non-conforming file; it must not guess
at a row.

**Torn-tail rule.** Decoding stops at the first record whose length runs past
EOF, whose length is absurd, or whose checksum fails. That is not an error: it is
the expected crash-recovery state. The intact prefix is returned, and its
consumed byte count is where the file is repaired (truncated) before the next
append. A record whose *frame* is intact but whose payload is not a valid op
(the checksum passed, so the bytes are the ones written) is a writer bug and is
`FILE_BAD_FIELD`.

## Integrity and limits

- CRC-32/ISO-HDLC (the zlib polynomial) everywhere.
- Caps, enforced before allocation: id 256 B, chunk 64 MB, meta 4 MB, journal
  record 16 MB, 10 000 points per stroke, 65 536 styles, 1 000 000 objects.
- No compression in v1 or v2. The frame's `flags` byte reserves the encoding id
  so a future version can add one without changing the layout.

## Versioning and compatibility

- **Major version** is the header's `version`. A reader refuses a version above
  the one it knows (`UNSUPPORTED_VERSION`) with a message telling the user to
  update — it never guesses at a newer layout.
- **Older readable versions are migrated on read.** v1 is readable: its records
  decode with `origin = (0, 0)` and absolute coordinates, and the first
  checkpoint rewrites the file as v2 (ADR 0012). A version below the floor is
  `FILE_BAD_VERSION`.
- **Unknown chunk kinds are skipped**, so a minor addition (a new optional
  section) does not stop an older reader.
- **Unknown fields** cannot appear inside a known chunk without a version bump.
- This build writes v3 and reads v1–v3. v2 and v3 share the record layout (the
  origin field is present in both); v3 only adds the manifestation of preset tag
  `3`. The compatibility matrix is one line per version, and every older version
  has a migration test against a checked-in fixture (`src/persist/format/fixtures/`).

## Failure codes

`FILE_BAD_MAGIC`, `FILE_TRUNCATED`, `FILE_BAD_FIELD`, `FILE_CORRUPT_HEADER`,
`FILE_CORRUPT_FOOTER`, `FILE_CORRUPT_INDEX`, `FILE_CORRUPT_JOURNAL`,
`FILE_BAD_VERSION`, `UNSUPPORTED_VERSION`. Each maps to a user-facing message in
`persist/format/errors.ts`; a recoverable code (`FILE_CORRUPT_INDEX`,
`FILE_CORRUPT_FOOTER`, `FILE_CORRUPT_JOURNAL`, `FILE_TRUNCATED`,
`FILE_BAD_FIELD`) is the signal to offer a recovery export.

## What this format does not store yet

The plan (§9.2) reserves sections this build does not write: a tile cache region,
a preview PNG, and a text-string table. They are additive (new chunk kinds) and
will not change the layout above. Layers exist in the object's `layerId` and in
the manifest's future shape, but the UI exposes one layer (ADR 0006).

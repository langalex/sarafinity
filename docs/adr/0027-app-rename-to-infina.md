# 0027 — The app is Infina, and the format keeps its old name

- Status: accepted
- Date: 2027-01-02
- Milestone: M5 (identity), manifest pulled forward from M5-11

## Context

The app shipped under the working name **Sarafinity**, built from a child's name
(Sarafina) and the infinite canvas the app draws on. It is a good description and
a poor name to type, to say aloud, or to fit under a Home Screen icon: ten
letters, four of them a suffix that says nothing.

The rename is not free, because the old name is also a set of **persisted
identifiers**:

- the `.srfn` file extension and the `SRFN` magic that starts every container;
- the OPFS directory `sarafinity/` that holds every drawing on a device;
- the legacy document id `sarafinity-default`, written into catalogs and, in
  ADR 0018's fallback, into the recovery path;
- the `sarafinity.tool-settings.v1` storage key.

Every one of those is a name this app wrote to a user's device months ago. A
rename that touched them would orphan drawings, or introduce a migration whose
only purpose is cosmetics — and plan §4.2's invariants treat "never lose a user's
work" as the one thing not to trade for polish.

## Decision

**The app presents itself as Infina everywhere a user reads its name. Every
identifier the app already wrote to a device keeps the old spelling.**

- **Renamed:** the page `<title>`, `apple-mobile-web-app-title`, the manifest's
  `name`/`short_name`, the Add to Home Screen copy, the "not a document" error
  message, and the project identity (package name, devcontainer name, README and
  plan headings).
- **Kept:** `.srfn`, `SRFN`, `FOOTER_MAGIC`, the `sarafinity/` OPFS directory, the
  `sarafinity-default` document id, and the tool-settings storage key. These are
  file-format and storage facts, not product naming, and `docs/FORMAT.md` remains
  the authority on them.
- **"Infina"** is *infinite* with the tell of the child's name kept on the end:
  six letters, three syllables, and it still describes the endless surface.

The manifest itself is the one M5-11 piece this change ships early — it carries
the name, the display mode, and the scope. Icons, the service worker, the update
prompt, and the offline test stay M5-11, so the manifest is installable but not
yet offline.

## Consequences

- **The name and the format diverge, permanently.** A `.srfn` file is an Infina
  document, and `docs/FORMAT.md` says so; anyone reading the extension will not
  guess the app. Accepted: an extension is not marketing, and the alternative is a
  migration.
- **`AGENTS.md`, `docs/TOOLING.md` and ADR 0018 still say `sarafinity`.** That is
  correct where they name the repository, the OPFS directory, or the legacy
  document id, and wrong where they name the app. Fixing a mention means asking
  which of the two it is.
- **The Home Screen label changes without reinstalling.** iOS re-reads the title
  on the next launch; an existing shortcut keeps its old icon label until the user
  re-adds it. No data is involved.
- **The manifest is linked relatively** (`./manifest.webmanifest`), so the Pages
  deploy under `/sarafinity/` resolves it without a base-path substitution.
  `%BASE_URL%` was the first attempt and produced `/sarafinitymanifest.webmanifest`:
  Vite's base carries no trailing slash.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Rename everything, including `.srfn` and the OPFS directory | Orphans every stored drawing or costs a migration that can lose one. Not a trade worth making for a name. |
| Keep Sarafinity and shorten it only in the manifest | Two names for one app; the Home Screen would disagree with the page title. |
| Ship the manifest with icons now | Icons are artwork and an ADR of their own (M5-11); a manifest without icons is still valid and still names the app. |
| Wait for M5-11 to rename | The name is the cheapest thing to fix while nothing depends on it, and M5-11 would then have to touch every string again. |

## Revisit trigger

- An installed base exists that makes the mixed naming confusing enough to pay
  for a migration.
- The app is distributed somewhere that requires the repository, package, and
  product name to match (a store listing, a signed bundle).

# Infina

A local-first infinite-canvas drawing app for iPad. No accounts, no sync — the
drawings live on the device.

## Quickstart

```bash
npm ci
npm run dev          # http://localhost:5175
```

Node ≥ 26. Exact toolchain commands and flags: [docs/TOOLING.md](docs/TOOLING.md).
The architecture the code implements today: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Images and the gallery

The app keeps several drawings. **Images** (top-right of the canvas) opens a
gallery of previews, ordered by the most recently opened, with each image's
creation and last-access date. Tap or click an image to open it; **New image**
starts a blank one. Deleting asks for a second press before the file is removed.

The first image on a device is the legacy `default.srfn`. Later images use a
ULID file name. The `.srfn` artwork is the source of truth; the gallery's
`catalog.json` only holds dates and previews, so losing it costs
metadata rather than drawings (ADR 0018).

## Saving

The app saves as you draw: edits are journaled to the current image a fraction
of a second after each stroke, and the journal is compacted when the app is idle.
There is no Save button and nothing to sync.

If a save cannot land — the device is out of space, storage is blocked, the file
is held by another tab, or the drawing could not be opened at all — a red banner
appears at the top of the canvas and stays until saving works again. It is not
hidden behind a gesture: work that is not being stored must be visible the
moment it happens (ADR 0025).

## Installing on an iPad

Safari has no install prompt on iPadOS. The first time the app opens there, a
dismissible hint explains the route: **Share → Add to Home Screen**. Once added,
the app launches from its own Home Screen icon, and the hint does not appear
again — the app detects standalone mode rather than relying on a stored flag
(ADR 0024).

The icon is labelled **Infina**: `public/manifest.webmanifest` carries the name,
`display: standalone`, and the paper-coloured chrome, and `index.html` links it
with a relative `href`, so the project-site deploy under `/sarafinity/` finds it. Icons, the service
worker, and the update prompt are still M5-11 (ADR 0027).

The hint appears only in iOS Safari. Chrome, Firefox, Edge, and in-app browsers
on iOS cannot add a site to the Home Screen, so they are left alone.

## The performance HUD

The HUD is a debug overlay showing the frame budget derived from the measured
display rate, frame times (p50/p95/max), dropped frames, resident tiles and cache
hit rate, and the current camera zoom and LOD. It is hidden by default — it is a
diagnostic, not product chrome.

There are two ways to show it:

- **`?hud=1`** in the URL, for desktop development and CI:

  ```
  http://localhost:5175/?hud=1
  ```

- **Triple-tap the canvas**, for an iPad with no keyboard — where an installed
  PWA has no address bar and the URL parameter is unreachable. Tap the same spot
  three times within roughly 400 ms; triple-tap again to hide it. The taps
  commit no ink, because a tap is not a stroke.

The same gesture also reveals the **"Erase all"** button, which is hidden by
default because it wipes the whole drawing in one tap (undo restores it). The
HUD and the button always appear and disappear together; `?hud=1` shows both on
boot. See [docs/adr/0014-destructive-actions-behind-the-triple-tap.md](docs/adr/0014-destructive-actions-behind-the-triple-tap.md).

The readout updates at ~4 Hz and stops when the app idles, since "idle means no
frames" is a budget in its own right. It therefore shows live numbers while you
pan, zoom, or draw, and freezes at the last values after you stop. It sits in the
top-right corner, clear of the palette, the tool settings bar, and the history
buttons along the bottom edge.

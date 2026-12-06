# Sarafinity

A local-first infinite-canvas drawing app for iPad. No accounts, no sync — the
document lives on the device.

## Quickstart

```bash
npm ci
npm run dev          # http://localhost:5175
```

Node ≥ 26. Exact toolchain commands and flags: [docs/TOOLING.md](docs/TOOLING.md).
The architecture the code implements today: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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

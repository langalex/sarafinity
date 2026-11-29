import { detectRefreshRate } from '../perf/index.ts';

/**
 * Application bootstrap.
 *
 * M0 scaffold: proves the toolchain, the module boundary, and refresh-rate
 * detection are wired end to end. Canvas, camera, and the render loop arrive in
 * M1; this file must stay a thin composition root (AGENTS.md §7 — `app` may
 * depend on every module, nothing may depend on `app`).
 */
const REFRESH_SAMPLE_FRAMES = 30;

function measureRefreshRate(): void {
  const timestamps: number[] = [];

  const sample = (timestampMs: number): void => {
    timestamps.push(timestampMs);
    if (timestamps.length < REFRESH_SAMPLE_FRAMES) {
      requestAnimationFrame(sample);
      return;
    }
    const refreshHz = detectRefreshRate(timestamps);
    const el = document.querySelector('[data-refresh-rate]');
    if (el !== null) {
      el.textContent = refreshHz === undefined ? 'unknown' : `${String(refreshHz)} Hz`;
    }
  };

  requestAnimationFrame(sample);
}

function mount(): void {
  const root = document.querySelector('#app');
  if (root === null) {
    throw new Error('bootstrap: #app element is missing from index.html');
  }
  root.innerHTML =
    '<main style="font-family:system-ui;padding:2rem">' +
    '<h1>Sarafinity</h1>' +
    '<p>Measured display refresh rate: <strong data-refresh-rate>measuring…</strong></p>' +
    '</main>';
  measureRefreshRate();
}

mount();

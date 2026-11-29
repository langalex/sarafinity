/**
 * M0-7 — Memory ceiling spike.
 *
 * Plan §11.3: grow canvas/bitmap memory until Safari kills the tab; record the
 * ceiling on both iPads. Plan §2.1 then derives the tile-cache and decoded-object
 * cache budgets from that number (defaults are 96 MB tiles / 100 MB decoded,
 * inside a 400 MB peak).
 *
 * This page is expected to crash the tab. That is the measurement. Progress is
 * written to `localStorage` and `sessionStorage` on every step, so after the
 * crash the last recorded value is still readable when the page is reopened.
 *
 * What to record: the "last recorded" figure after a crash, and whether the
 * failure was a clean `RangeError`/`createImageBitmap` rejection or a hard tab
 * kill (page disappears, no error at all).
 */

import { mountSpikePage } from '../lib/harness.ts';

const PROGRESS_KEY = 'm0-memory-ceiling-mb';
const TILE_SIZE_PX = 512;
const TILE_BYTES = TILE_SIZE_PX * TILE_SIZE_PX * 4;

function readProgress(): number {
  const raw = localStorage.getItem(PROGRESS_KEY);
  if (raw === null) {
    return 0;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function writeProgress(mb: number): void {
  localStorage.setItem(PROGRESS_KEY, mb.toFixed(1));
}

function run(): void {
  const page = mountSpikePage(
    'M0-7 · Memory ceiling',
    'Allocates 512² ImageBitmaps until the tab dies. Expect a crash — that is the ' +
      'measurement. Reopen the page afterwards and read "last recorded" to get the ' +
      'ceiling. Stop early with the button if you do not want to crash yet.',
  );

  // OffscreenCanvas, because `transferToImageBitmap` is not on HTMLCanvasElement
  // and this is the allocation shape the tile cache actually uses (plan §5.3).
  const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    page.status('canvas 2d context unavailable');
    return;
  }

  const bitmaps: ImageBitmap[] = [];
  let running = false;
  let stopped = false;

  const stopButton = document.createElement('button');
  stopButton.type = 'button';
  stopButton.textContent = 'Start allocating';
  page.root.querySelector('.actions')?.append(stopButton);

  const render = (note: string): void => {
    const allocatedMb = (bitmaps.length * TILE_BYTES) / 1024 / 1024;
    page.report([
      {
        label: 'Allocated now',
        value: `${allocatedMb.toFixed(1)} MB`,
        note: `${String(bitmaps.length)} bitmaps of 512² (${(TILE_BYTES / 1024 / 1024).toFixed(0)} MB each)`,
      },
      {
        label: 'Last recorded (survives crash)',
        value: `${readProgress().toFixed(1)} MB`,
        note: 'written to localStorage before each allocation',
      },
      { label: 'Status', value: note },
      {
        label: 'measureUserAgentSpecificMemory',
        value: String('measureUserAgentSpecificMemory' in performance),
        note: 'Safari-specific precise measurement where available',
      },
    ]);
  };

  stopButton.addEventListener('click', () => {
    if (running) {
      stopped = true;
      stopButton.textContent = 'Start allocating';
      page.status('Stopped.');
      return;
    }
    if (readProgress() > 0) {
      localStorage.removeItem(PROGRESS_KEY);
    }
    running = true;
    stopped = false;
    stopButton.textContent = 'Stop';
    page.status('Allocating — the tab will die when the ceiling is reached.');
    void allocateLoop();
  });

  const allocateLoop = async (): Promise<void> => {
    while (!stopped) {
      const nextMb = ((bitmaps.length + 1) * TILE_BYTES) / 1024 / 1024;
      // Record *before* allocating, so the surviving number is the last
      // successful step rather than the one that killed the tab.
      writeProgress((bitmaps.length * TILE_BYTES) / 1024 / 1024);
      try {
        const rng = bitmaps.length * 2654435761;
        ctx.fillStyle = `hsl(${String(rng % 360)} 50% 40%)`;
        ctx.fillRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
        bitmaps.push(canvas.transferToImageBitmap());
        render(`allocated ${nextMb.toFixed(1)} MB`);
      } catch (error: unknown) {
        running = false;
        stopButton.textContent = 'Start allocating';
        render(
          `failed at ${nextMb.toFixed(1)} MB: ${error instanceof Error ? error.name : 'unknown'}`,
        );
        page.status('Allocation failed — that is the ceiling.');
        return;
      }
      // Yield so the compositor can run and the HUD stays readable.
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    }
  };

  render('idle');
}

run();

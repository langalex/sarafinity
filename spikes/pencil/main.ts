/**
 * M0-6 — Pencil / pointer input spike.
 *
 * Plan §2.1: input-to-ink latency ≤ 2 display frames (≈17 ms on R1, ≈33 ms on
 * R2), measured with timestamp instrumentation. Plan §8.1: read
 * `getCoalescedEvents()` inside the frame, not in the handler, and handle
 * `pointercancel` cleanly.
 *
 * The loop here reproduces that discipline so the latency number means
 * something: the handler only stores the event, and the rAF callback drains
 * coalesced samples and draws.
 *
 * What to record per device:
 *   - detected refresh rate and frame budget
 *   - mean/p95 time from `pointerdown` to the first drawn ink
 *   - coalesced samples per frame (higher = smoother Pencil capture)
 *   - pressure range reported by the stylus
 */

import { detectRefreshRate, frameBudgetMs } from '../../src/perf/index.ts';
import { formatSummary, mountSpikePage } from '../lib/harness.ts';
import { summarise } from '../lib/stats.ts';

function run(): void {
  const page = mountSpikePage(
    'M0-6 · Pencil latency',
    'Draw on the pad below with the Apple Pencil. Latency is measured from ' +
      'pointerdown to the first frame that draws ink. Record mean/p95 ms and ' +
      'compare against 17 ms (R1) / 33 ms (R2).',
  );

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 640;
  canvas.style.width = '100%';
  canvas.style.touchAction = 'none';
  page.root.append(canvas);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    page.status('canvas 2d context unavailable');
    return;
  }
  ctx.fillStyle = '#101018';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Handler state: only the raw event is stored (plan §4.2 invariant 1).
  let pendingEvent: PointerEvent | null = null;
  let downAtMs = 0;
  let awaitingFirstInk = false;
  let frameScheduled = false;

  const latencies: number[] = [];
  const coalescedPerFrame: number[] = [];
  const pressures: number[] = [];
  const pointerTypes = new Set<string>();
  const refreshSamples: number[] = [];
  let strokes = 0;
  let cancelled = 0;

  const requestFrame = (): void => {
    if (frameScheduled) {
      return;
    }
    frameScheduled = true;
    requestAnimationFrame(frame);
  };

  const frame = (timestampMs: number): void => {
    frameScheduled = false;
    if (refreshSamples.length < 120) {
      refreshSamples.push(timestampMs);
    }
    const event = pendingEvent;
    if (event === null) {
      return;
    }
    pendingEvent = null;

    const coalesced =
      typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
    coalescedPerFrame.push(coalesced.length > 0 ? coalesced.length : 1);

    ctx.fillStyle = '#f2f2fa';
    for (const sample of coalesced) {
      const pressure = sample.pressure > 0 ? sample.pressure : 0.5;
      pressures.push(pressure);
      const radius = 1 + pressure * 6;
      ctx.beginPath();
      ctx.arc(toCanvasX(sample), toCanvasY(sample), radius, 0, Math.PI * 2);
      ctx.fill();
    }

    if (awaitingFirstInk) {
      awaitingFirstInk = false;
      latencies.push(timestampMs - downAtMs);
    }
  };

  function toCanvasX(sample: PointerEvent): number {
    return (sample.offsetX / canvas.getBoundingClientRect().width) * canvas.width;
  }
  function toCanvasY(sample: PointerEvent): number {
    return (sample.offsetY / canvas.getBoundingClientRect().height) * canvas.height;
  }

  canvas.addEventListener('pointerdown', (event) => {
    pointerTypes.add(event.pointerType);
    canvas.setPointerCapture(event.pointerId);
    pendingEvent = event;
    downAtMs = event.timeStamp > 0 ? event.timeStamp : performance.now();
    awaitingFirstInk = true;
    strokes += 1;
    requestFrame();
  });

  canvas.addEventListener('pointermove', (event) => {
    // Store only; do not draw here (AGENTS.md §10).
    pendingEvent = event;
    requestFrame();
  });

  canvas.addEventListener('pointercancel', () => {
    cancelled += 1;
  });

  let reported = false;
  function report(): void {
    if (reported) {
      return;
    }
    reported = true;
    if (strokes === 0) {
      page.status('No strokes drawn — draw a few lines, then wait for results.');
      reported = false;
      return;
    }
    const refreshHz = detectRefreshRate(refreshSamples);
    const budget = refreshHz === undefined ? undefined : frameBudgetMs(refreshHz);
    const latency = summarise(latencies);
    const coalesced = summarise(coalescedPerFrame);

    page.report([
      {
        label: 'Detected refresh',
        value: refreshHz === undefined ? 'unknown' : `${String(refreshHz)} Hz`,
        ...(budget === undefined ? {} : { note: `budget ${budget.toFixed(2)} ms` }),
      },
      {
        label: 'Input-to-ink',
        value: formatSummary(latency, 'ms'),
        note: 'pointerdown → first frame that drew ink',
      },
      {
        label: 'Latency vs target',
        value:
          budget === undefined
            ? '—'
            : latency.p95 <= budget * 2
              ? 'PASS (≤ 2 frames p95)'
              : 'OVER 2 frames',
      },
      {
        label: 'Coalesced per frame',
        value: formatSummary(coalesced, 'events'),
        note: 'higher = smoother Pencil capture',
      },
      {
        label: 'Pressure range',
        value:
          pressures.length === 0
            ? 'none'
            : `${Math.min(...pressures).toFixed(2)}–${Math.max(...pressures).toFixed(2)}`,
        note: '0.5 flat means the stylus reported no pressure',
      },
      { label: 'Pointer types seen', value: [...pointerTypes].join(', ') || 'none' },
      { label: 'pointercancel events', value: String(cancelled) },
      { label: 'Strokes', value: String(strokes) },
    ]);
    page.status('Done. Draw again after reloading to re-measure.');
  }

  // Report on a timer rather than a stroke count: the tester should not have to
  // count strokes to know when the numbers are ready.
  window.setInterval(report, 5000);

  requestFrame();
}

run();

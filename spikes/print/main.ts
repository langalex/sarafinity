/**
 * M0-8 — Print / PDF spike.
 *
 * Plan §9.9 and risk R15: build a small **vector** PDF and determine whether it
 * can actually be printed from iPadOS. The plan's preferred route is
 * share sheet → AirPrint, with `window.print()` suspected unreliable for canvas
 * content. This page lets the tester try both and records which one worked.
 *
 * The PDF is generated here (see `spikes/lib/pdf.ts`), not screenshotted, because
 * a raster PDF would prove nothing about the print path.
 *
 * Record: does the share sheet accept the file, does the preview show vector
 * text and crisp diagonal lines, and does `window.print()` produce anything.
 */

import { a4Portrait, buildPdf } from '../lib/pdf.ts';
import { mountSpikePage } from '../lib/harness.ts';

const FILE_NAME = 'm0-print-spike.pdf';

function samplePage(): { readonly bytes: Uint8Array; readonly pathCount: number } {
  const page = a4Portrait();
  const strokes = [
    { points: diagonal(60, 60, 540, 700), rgb: [0.1, 0.2, 0.8] as const, widthPt: 3 },
    { points: diagonal(60, 700, 540, 60), rgb: [0.8, 0.1, 0.2] as const, widthPt: 1 },
    { points: circle(300, 400, 120), rgb: [0.1, 0.6, 0.3] as const, widthPt: 2 },
  ];
  const bytes = buildPdf({
    widthPt: page.widthPt,
    heightPt: page.heightPt,
    strokes,
    texts: [
      { text: 'Sarafinity print spike', xPt: 60, yPt: 780, sizePt: 24 },
      { text: 'Diagonal lines must be crisp, not stair-stepped.', xPt: 60, yPt: 750, sizePt: 11 },
      { text: 'If this text is selectable, the PDF is real.', xPt: 60, yPt: 735, sizePt: 11 },
    ],
  });
  return { bytes, pathCount: strokes.length };
}

function diagonal(x0: number, y0: number, x1: number, y1: number): number[] {
  const steps = 24;
  const points: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    points.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
  }
  return points;
}

function circle(cx: number, cy: number, radius: number): number[] {
  const steps = 72;
  const points: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2;
    points.push(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
  }
  return points;
}

function run(): void {
  const page = mountSpikePage(
    'M0-8 · Print / PDF',
    'Generates a small vector A4 PDF, then lets you try the share-sheet route and ' +
      'window.print(). Record which route reaches AirPrint and whether the output ' +
      'is vector-crisp.',
  );

  const { bytes, pathCount } = samplePage();
  // Copy into a fresh ArrayBuffer-backed view: `buildPdf` returns a Uint8Array
  // over ArrayBufferLike, which BlobPart rejects when SharedArrayBuffer is in
  // the union. A copy is one 4 KB allocation, once, on a user action.
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blob = new Blob([blobBytes], { type: 'application/pdf' });
  const file = new File([blob], FILE_NAME, { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  const actions = page.root.querySelector('.actions');

  const shareButton = document.createElement('button');
  shareButton.type = 'button';
  shareButton.textContent = 'Share PDF (→ Print / Files)';
  actions?.append(shareButton);

  const printButton = document.createElement('button');
  printButton.type = 'button';
  printButton.textContent = 'Try window.print()';
  actions?.append(printButton);

  const openButton = document.createElement('a');
  openButton.href = url;
  openButton.textContent = 'Open PDF in a new tab';
  openButton.target = '_blank';
  openButton.rel = 'noopener';
  openButton.className = 'link';
  actions?.append(openButton);

  const embed = document.createElement('iframe');
  embed.src = url;
  embed.width = '100%';
  embed.height = '520';
  embed.style.marginTop = '1rem';
  embed.style.border = '1px solid #3a3a46';
  embed.style.borderRadius = '8px';
  page.root.append(embed);

  shareButton.addEventListener('click', () => {
    void tryShare(file, page);
  });

  printButton.addEventListener('click', () => {
    page.status('Calling window.print() on the PDF preview…');
    window.print();
  });

  page.report([
    { label: 'PDF size', value: `${(bytes.length / 1024).toFixed(1)} KB` },
    { label: 'Vector paths', value: String(pathCount) },
    {
      label: 'Text is real text',
      value: 'TRUE',
      note: 'standard-14 Helvetica, not an embedded bitmap',
    },
    {
      label: 'canShare({files})',
      value:
        typeof navigator.canShare === 'function'
          ? String(navigator.canShare({ files: [file] }))
          : 'unsupported',
      note: 'the share-sheet route (plan §9.9)',
    },
    {
      label: 'Print result',
      value: 'record manually',
      note: 'did the share sheet reach AirPrint? was output vector-crisp?',
    },
  ]);
  page.status('Preview below. Try both routes and record what happened.');
}

async function tryShare(file: File, page: ReturnType<typeof mountSpikePage>): Promise<void> {
  const shareData: ShareData = { files: [file], title: 'Sarafinity print spike' };
  if (typeof navigator.share !== 'function') {
    page.status('navigator.share is unavailable in this browser.');
    return;
  }
  if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
    page.status('This browser refuses to share files.');
    return;
  }
  try {
    page.status('Opening share sheet…');
    await navigator.share(shareData);
    page.status('Share sheet returned without error — check whether printing worked.');
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : 'unknown';
    const message = error instanceof Error ? error.message : String(error);
    // AbortError is the tester dismissing the sheet, not a failure.
    page.status(
      name === 'AbortError' ? 'Share sheet dismissed.' : `Share failed: ${name} — ${message}`,
    );
  }
}

run();

/**
 * M0-5 — File import and export spike.
 *
 * Plan §9.7 and §11.3: copy a large `File` into OPFS by streaming slices (never
 * loading the whole blob into memory), time it, then try handing a file back out
 * through the share sheet. The risk this probes is R9 — whether the iPad file
 * workflow is actually usable.
 *
 * Nothing here reads the file's *contents*; it is a byte-copy throughput and
 * memory test, so any large file on the device works.
 *
 * URL parameters: slice=4194304 (4 MiB)
 */

import { mountSpikePage } from '../lib/harness.ts';
import { intParam } from '../lib/prng.ts';

const TARGET_NAME = 'm0-import-copy.bin';

function run(): void {
  const page = mountSpikePage(
    'M0-5 · Import / export',
    'Streams a chosen file into OPFS in slices and times the copy. Record MB/s ' +
      'and bytes per slice. Then try the share-sheet export with a real file.',
  );

  const params = new URLSearchParams(location.search);
  const sliceBytes = intParam(params, 'slice', 4 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024);

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  page.control('Choose a file', fileInput);

  page.control('Slice size (B)', numberControl(String(sliceBytes), 'slice'));

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file === undefined) {
      page.status('No file selected.');
      return;
    }
    void importFile(file, sliceBytes, page);
  });

  const shareButton = document.createElement('button');
  shareButton.type = 'button';
  shareButton.textContent = 'Test export via share sheet';
  shareButton.addEventListener('click', () => {
    void testShare(page);
  });
  page.root.querySelector('.actions')?.append(shareButton);

  page.report([
    { label: 'Slice size', value: `${(sliceBytes / 1024 / 1024).toFixed(1)} MB` },
    {
      label: 'navigator.canShare({files})',
      value: String(typeof navigator.canShare === 'function'),
      note: 'share-sheet export path',
    },
    {
      label: 'showSaveFilePicker',
      value: String('showSaveFilePicker' in window),
      note: 'expected false on iPad Safari (plan §9.6)',
    },
  ]);
}

async function importFile(
  file: File,
  sliceBytes: number,
  page: ReturnType<typeof mountSpikePage>,
): Promise<void> {
  const started = performance.now();
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(TARGET_NAME, { create: true });
    if (handle.createSyncAccessHandle === undefined) {
      page.status('createSyncAccessHandle is worker-only on Safari — this path needs the worker.');
      return;
    }
    const access = await handle.createSyncAccessHandle();
    const peakMemoryBefore = readHeapMb();

    let offset = 0;
    let peakHeap = peakMemoryBefore ?? 0;
    while (offset < file.size) {
      const end = Math.min(offset + sliceBytes, file.size);
      const buffer = await file.slice(offset, end).arrayBuffer();
      access.write(new Uint8Array(buffer), { at: offset });
      offset = end;
      const heap = readHeapMb();
      if (heap !== undefined) {
        peakHeap = Math.max(peakHeap, heap);
      }
      page.status(
        `Copied ${(offset / 1024 / 1024).toFixed(1)} MB of ${(file.size / 1024 / 1024).toFixed(1)} MB…`,
      );
    }
    access.flush();
    const elapsed = performance.now() - started;
    const sizeBefore = access.getSize();
    access.close();

    page.report([
      { label: 'File size', value: `${(file.size / 1024 / 1024).toFixed(1)} MB` },
      {
        label: 'Copy throughput',
        value: `${(file.size / 1024 / 1024 / (elapsed / 1000)).toFixed(1)} MB/s`,
        note: `${elapsed.toFixed(0)} ms total, ${(sliceBytes / 1024 / 1024).toFixed(1)} MB slices`,
      },
      { label: 'Bytes in OPFS', value: `${(sizeBefore / 1024 / 1024).toFixed(1)} MB` },
      {
        label: 'Peak JS heap',
        value: peakHeap === 0 ? 'unavailable' : `${peakHeap.toFixed(1)} MB`,
        note: 'memory column is Chromium-only',
      },
    ]);
    page.status('Import complete.');
  } catch (error: unknown) {
    page.report([
      { label: 'Import failed', value: error instanceof Error ? error.name : 'unknown' },
      { label: 'Detail', value: error instanceof Error ? error.message : String(error) },
    ]);
    page.status('Import failed.');
  }
}

async function testShare(page: ReturnType<typeof mountSpikePage>): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(TARGET_NAME);
    const file = await handle.getFile();
    const shareData: ShareData = { files: [file], title: 'M0 export probe' };
    const canShare = typeof navigator.canShare === 'function' && navigator.canShare(shareData);
    if (!canShare) {
      page.status('Share of files is not supported here.');
      return;
    }
    page.status('Opening share sheet…');
    await navigator.share(shareData);
    page.status('Share sheet returned without error.');
  } catch (error: unknown) {
    page.status(
      `Share failed: ${error instanceof Error ? error.name : 'unknown'} — ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function readHeapMb(): number | undefined {
  // Chrome-only API; Safari has no equivalent (plan §10.1).
  const candidate = performance as Performance & { memory?: { usedJSHeapSize: number } };
  const used = candidate.memory?.usedJSHeapSize;
  return used === undefined ? undefined : used / 1024 / 1024;
}

function numberControl(value: string, name: string): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = value;
  input.dataset['name'] = name;
  input.addEventListener('change', () => {
    const next = new URLSearchParams(location.search);
    next.set(name, input.value);
    location.search = next.toString();
  });
  return input;
}

run();

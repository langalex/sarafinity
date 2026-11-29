/**
 * M0-4 — OPFS throughput and latency spike.
 *
 * Plan §11.3 asks for exactly this: sync-handle append throughput for 1–10 MB,
 * and `read({at})` latency for random 64 KB reads, because that latency governs
 * the open-speed budget in §9.3 (100 MB under 750 ms).
 *
 * Runs in a worker: `createSyncAccessHandle` is worker-only on Safari.
 *
 * URL parameters: append=5 (MB) chunk=65536 read=65536 samples=200 seed=7
 */

import { formatSummary, mountSpikePage } from '../lib/harness.ts';
import { intParam, parseSeed } from '../lib/prng.ts';
import { summarise } from '../lib/stats.ts';
import type { OpfsRequest, OpfsResponse } from '../worker/opfs-probe.worker.ts';

function run(): void {
  const page = mountSpikePage(
    'M0-4 · OPFS append + range read',
    'Appends a large buffer through a worker FileSystemSyncAccessHandle, then ' +
      'times random small reads. Record append MB/s and p50/p95 read latency. ' +
      'Requires a secure context (HTTPS or localhost).',
  );

  const params = new URLSearchParams(location.search);
  const appendMb = intParam(params, 'append', 5, 1, 200);
  const chunkBytes = intParam(params, 'chunk', 65536, 4096, 8 * 1024 * 1024);
  const readBytes = intParam(params, 'read', 65536, 512, 1024 * 1024);
  const readSamples = intParam(params, 'samples', 200, 10, 5000);
  const seed = parseSeed(params.get('seed'));

  if (typeof FileSystemSyncAccessHandle === 'undefined') {
    page.report([
      {
        label: 'FileSystemSyncAccessHandle',
        value: 'unavailable',
        note: 'not a secure context, or unsupported browser',
      },
      { label: 'Secure context', value: String(window.isSecureContext) },
      { label: 'Protocol', value: location.protocol },
    ]);
    page.status('Cannot run: OPFS sync handles need HTTPS or localhost.');
    return;
  }

  const worker = new Worker(new URL('../worker/opfs-probe.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.addEventListener('message', (event: MessageEvent<OpfsResponse>) => {
    const response = event.data;
    if (!response.ok) {
      page.report([
        { label: 'Probe failed', value: response.code },
        { label: 'Detail', value: response.detail },
      ]);
      page.status('Worker reported an error.');
      worker.terminate();
      return;
    }
    const { result } = response;
    page.report([
      {
        label: 'Append throughput',
        value: `${result.appendThroughputMbps.toFixed(1)} MB/s`,
        note: `${String(appendMb)} MB in ${result.appendMs.toFixed(1)} ms, ${String(chunkBytes)} B chunks`,
      },
      {
        label: 'Append time',
        value: formatSummary(summarise([result.appendMs]), 'ms'),
      },
      {
        label: 'Read latency',
        value: `p50 ${result.readLatencyP50Ms.toFixed(2)} ms · p95 ${result.readLatencyP95Ms.toFixed(2)} ms`,
        note: `${String(readSamples)} reads of ${String(readBytes)} B at random offsets`,
      },
      { label: 'File size', value: `${(result.fileSizeBytes / 1024 / 1024).toFixed(2)} MB` },
      {
        label: 'storage.persist()',
        value: String(result.persisted),
        note: 'Safari evicts unpinned OPFS under pressure (plan §8.3)',
      },
      {
        label: 'Quota',
        value:
          result.quotaBytes === undefined
            ? 'unknown'
            : `${(result.quotaBytes / 1024 / 1024 / 1024).toFixed(2)} GB`,
      },
      {
        label: 'Usage',
        value:
          result.usageBytes === undefined
            ? 'unknown'
            : `${(result.usageBytes / 1024 / 1024).toFixed(1)} MB`,
      },
      { label: 'Seed', value: String(seed) },
    ]);
    page.status('Done. Remove the probe file when finished.');
    worker.terminate();
  });

  worker.addEventListener('error', (event) => {
    page.report([
      { label: 'Worker error', value: event.message === '' ? 'unknown' : event.message },
    ]);
    page.status('Worker failed to start.');
  });

  const request: OpfsRequest = {
    kind: 'probe',
    appendBytes: appendMb * 1024 * 1024,
    appendChunkBytes: chunkBytes,
    readBytes,
    readSamples,
    seed,
  };
  page.status(`Running: ${String(appendMb)} MB append, then ${String(readSamples)} reads…`);
  worker.postMessage(request);

  page.control('Append (MB)', inputControl(String(appendMb), 'append'));
  page.control('Read size (B)', inputControl(String(readBytes), 'read'));
}

function inputControl(value: string, name: string): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = value;
  input.dataset['name'] = name;
  input.addEventListener('change', () => {
    const params = new URLSearchParams(location.search);
    params.set(name, input.value);
    location.search = params.toString();
  });
  return input;
}

run();

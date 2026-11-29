/**
 * OPFS probe worker for M0-4.
 *
 * `FileSystemSyncAccessHandle` is worker-only in Safari (plan §9.6), so the
 * spike must measure it here rather than on the main thread. This is also the
 * shape `io.worker.ts` will take in M4.
 *
 * Protocol: one request message in, one `{ok:true,result}` or
 * `{ok:false,code,detail}` message out. Workers never throw across the boundary
 * (AGENTS.md §4).
 */

export interface OpfsRequest {
  readonly kind: 'probe';
  readonly appendBytes: number;
  readonly appendChunkBytes: number;
  readonly readBytes: number;
  readonly readSamples: number;
  readonly seed: number;
}

export interface OpfsResult {
  readonly appendMs: number;
  readonly appendThroughputMbps: number;
  readonly readLatencyP50Ms: number;
  readonly readLatencyP95Ms: number;
  readonly fileSizeBytes: number;
  readonly persisted: boolean;
  readonly quotaBytes: number | undefined;
  readonly usageBytes: number | undefined;
}

export type OpfsResponse =
  | { readonly ok: true; readonly result: OpfsResult }
  | { readonly ok: false; readonly code: string; readonly detail: string };

const PROBE_FILE = 'm0-probe.bin';

function summariseLatency(samples: readonly number[]): { p50: number; p95: number } {
  if (samples.length === 0) {
    return { p50: 0, p95: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number): number => {
    const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[index] ?? 0;
  };
  return { p50: at(50), p95: at(95) };
}

async function probe(request: OpfsRequest): Promise<OpfsResult> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(PROBE_FILE, { create: true });
  if (handle.createSyncAccessHandle === undefined) {
    throw new Error('createSyncAccessHandle unavailable in this worker');
  }
  const access = await handle.createSyncAccessHandle();

  try {
    const chunk = new Uint8Array(request.appendChunkBytes);
    // Deterministic filler so a read-back check is meaningful.
    for (let i = 0; i < chunk.length; i += 1) {
      chunk[i] = (i * request.seed) & 0xff;
    }

    const appendStart = performance.now();
    let written = 0;
    while (written < request.appendBytes) {
      const size = Math.min(chunk.length, request.appendBytes - written);
      access.write(chunk.subarray(0, size), { at: written });
      written += size;
    }
    access.flush();
    const appendMs = performance.now() - appendStart;

    const readBuffer = new Uint8Array(request.readBytes);
    const latencies: number[] = [];
    // Deterministic offsets, not Math.random (AGENTS.md §6).
    let cursor = request.seed || 1;
    for (let i = 0; i < request.readSamples; i += 1) {
      cursor = (cursor * 1103515245 + 12345) >>> 0;
      const maxOffset = Math.max(0, written - request.readBytes);
      const offset = maxOffset === 0 ? 0 : cursor % maxOffset;
      const started = performance.now();
      access.read(readBuffer, { at: offset });
      latencies.push(performance.now() - started);
    }

    const { p50, p95 } = summariseLatency(latencies);
    const estimate = await navigator.storage.estimate().catch(() => undefined);
    const persisted = await navigator.storage.persist().catch(() => false);

    return {
      appendMs,
      appendThroughputMbps: appendMs === 0 ? 0 : written / 1024 / 1024 / (appendMs / 1000),
      readLatencyP50Ms: p50,
      readLatencyP95Ms: p95,
      fileSizeBytes: access.getSize(),
      persisted,
      quotaBytes: estimate?.quota,
      usageBytes: estimate?.usage,
    };
  } finally {
    access.close();
  }
}

self.addEventListener('message', (event: MessageEvent<OpfsRequest>) => {
  const request = event.data;
  probe(request).then(
    (result) => {
      const response: OpfsResponse = { ok: true, result };
      self.postMessage(response);
    },
    (error: unknown) => {
      const response: OpfsResponse = {
        ok: false,
        code: 'OPFS_PROBE_FAILED',
        detail: error instanceof Error ? error.message : String(error),
      };
      self.postMessage(response);
    },
  );
});

/**
 * Shared shell for every spike page: header, controls, result table, and a
 * "copy CSV" button.
 *
 * Results are the point of a spike. Every page reports through this so the
 * numbers land in the same shape and can be pasted straight into
 * `docs/spikes.md` without reformatting by hand.
 */

import { fixed, type Summary } from './stats.ts';

export interface ResultRow {
  readonly label: string;
  readonly value: string;
  /** Optional footnote explaining how the number was obtained. */
  readonly note?: string;
}

export interface SpikePage {
  readonly root: HTMLElement;
  /** Adds a labelled control to the header and returns the input element. */
  control(label: string, input: HTMLInputElement): void;
  /** Replaces the result table. */
  report(rows: readonly ResultRow[]): void;
  /** Appends a line of status text above the results. */
  status(text: string): void;
  /** True when the page is running on a device that looks like an iPad. */
  readonly deviceLabel: string;
}

/**
 * Detects a human-readable device label.
 *
 * Deliberately UA-based and deliberately cosmetic only: the plan forbids UA
 * sniffing for *capability* decisions (plan §11.2), but a results table has to
 * say which iPad produced the numbers.
 *
 * @returns A short label such as "iPad / Safari".
 */
export function detectDeviceLabel(): string {
  const ua = navigator.userAgent;
  const platform = /iPad/.test(ua)
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh/.test(ua)
          ? 'macOS'
          : 'Desktop';
  const browser = /Safari/.test(ua) && !/Chrome|Chromium/.test(ua) ? 'Safari' : 'Chromium';
  return `${platform} / ${browser}`;
}

/**
 * Formats a timing summary as a compact one-line result.
 *
 * @param summary - The summary to format.
 * @param unit - Unit suffix, e.g. "ms".
 * @returns A string like "p50 1.20 ms · p95 2.40 ms · max 3.10 ms (n=120)".
 */
export function formatSummary(summary: Summary, unit: string): string {
  if (summary.count === 0) {
    return 'no samples';
  }
  return (
    `p50 ${fixed(summary.p50)} ${unit} · p95 ${fixed(summary.p95)} ${unit}` +
    ` · max ${fixed(summary.max)} ${unit} (n=${String(summary.count)})`
  );
}

/**
 * Mounts the shared spike page shell.
 *
 * @param title - Page heading.
 * @param blurb - One-paragraph explanation of what this spike answers and what
 *   number the reader should record.
 * @returns A handle exposing the control, result, and status surfaces.
 */
export function mountSpikePage(title: string, blurb: string): SpikePage {
  const existing = document.querySelector('#app');
  if (existing === null) {
    throw new Error('spike harness: #app element is missing');
  }
  const root = existing as HTMLElement;
  root.innerHTML = `
    <header>
      <h1>${escapeHtml(title)}</h1>
      <p class="device">${escapeHtml(detectDeviceLabel())} · dpr ${String(window.devicePixelRatio)}</p>
      <p class="blurb">${escapeHtml(blurb)}</p>
      <div class="controls"></div>
      <div class="actions">
        <button type="button" data-copy>Copy results as CSV</button>
      </div>
      <p class="status" aria-live="polite"></p>
    </header>
    <table><tbody data-results><tr><td>Not run yet.</td></tr></tbody></table>
  `;

  const controls = root.querySelector('.controls');
  const resultsBody = root.querySelector('[data-results]');
  const statusEl = root.querySelector('.status');
  const copyButton = root.querySelector('[data-copy]');
  if (
    !(controls instanceof HTMLElement) ||
    !(resultsBody instanceof HTMLElement) ||
    !(statusEl instanceof HTMLElement) ||
    !(copyButton instanceof HTMLButtonElement)
  ) {
    throw new Error('spike harness: shell markup did not mount as expected');
  }

  let lastRows: readonly ResultRow[] = [];

  copyButton.addEventListener('click', () => {
    const csv = [
      'label,value,note',
      ...lastRows.map((row) => [row.label, row.value, row.note ?? ''].map(csvCell).join(',')),
    ].join('\n');
    void navigator.clipboard.writeText(csv).then(
      () => {
        statusEl.textContent = 'Copied. Paste into docs/spikes.md.';
      },
      () => {
        statusEl.textContent = 'Clipboard blocked — copy from the table manually.';
      },
    );
  });

  return {
    root,
    deviceLabel: detectDeviceLabel(),
    control(label, input) {
      const wrapper = document.createElement('label');
      wrapper.textContent = label;
      wrapper.append(input);
      controls.append(wrapper);
    },
    report(rows) {
      lastRows = rows;
      resultsBody.replaceChildren(
        ...rows.map((row) => {
          const tr = document.createElement('tr');
          const label = document.createElement('th');
          label.textContent = row.label;
          const value = document.createElement('td');
          value.textContent = row.value;
          if (row.note !== undefined) {
            const note = document.createElement('small');
            note.textContent = row.note;
            value.append(note);
          }
          tr.append(label, value);
          return tr;
        }),
      );
    },
    status(text) {
      statusEl.textContent = text;
    },
  };
}

function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

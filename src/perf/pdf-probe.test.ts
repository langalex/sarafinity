import { describe, expect, it } from 'vite-plus/test';
import { a4Portrait, buildPdf } from '../../spikes/lib/pdf.ts';

const decoder = new TextDecoder();

function buildMinimalPdf(): string {
  const page = a4Portrait();
  return decoder.decode(
    buildPdf({
      widthPt: page.widthPt,
      heightPt: page.heightPt,
      strokes: [{ points: [10, 10, 200, 200, 300, 50], rgb: [0, 0, 0], widthPt: 2 }],
      texts: [{ text: 'Print spike', xPt: 40, yPt: 700, sizePt: 18 }],
    }),
  );
}

describe('buildPdf', () => {
  it('starts with a PDF 1.7 header', () => {
    expect(buildMinimalPdf().startsWith('%PDF-1.7')).toBe(true);
  });

  it('ends with the end-of-file marker', () => {
    expect(buildMinimalPdf().trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('declares the A4 media box in points', () => {
    expect(buildMinimalPdf()).toContain('/MediaBox [0 0 595.28 841.89]');
  });

  it('emits vector path operators rather than an embedded image', () => {
    const pdf = buildMinimalPdf();
    expect(pdf).toContain(' m\n');
    expect(pdf).toContain(' l\n');
    expect(pdf).toContain('\nS');
    expect(pdf).not.toContain('/Subtype /Image');
  });

  it('emits text through a font resource', () => {
    const pdf = buildMinimalPdf();
    expect(pdf).toContain('/BaseFont /Helvetica');
    expect(pdf).toContain('(Print spike) Tj');
  });

  it('escapes parentheses so a text string cannot break the content stream', () => {
    const pdf = decoder.decode(
      buildPdf({
        widthPt: 100,
        heightPt: 100,
        strokes: [],
        texts: [{ text: 'a (b) c', xPt: 0, yPt: 0, sizePt: 12 }],
      }),
    );
    expect(pdf).toContain('(a \\(b\\) c) Tj');
  });

  it('writes an xref table whose offsets point at real object headers', () => {
    const pdf = buildMinimalPdf();
    // Match the xref *section* — `lastIndexOf('xref')` would land inside the
    // `startxref` keyword that follows it.
    const xrefIndex = pdf.search(/^xref$/m);
    expect(xrefIndex).toBeGreaterThan(0);

    const lines = pdf.slice(xrefIndex).split('\n');
    // lines[0] = "xref", lines[1] = "0 N", then one entry per object.
    const declared = Number.parseInt(lines[1]?.split(' ')[1] ?? '0', 10);
    expect(declared).toBeGreaterThan(5);

    const entries = lines.slice(2, 2 + declared).map((line) => line.slice(0, 10));
    // The first entry is the free-list head; the rest must be real offsets.
    for (const entry of entries.slice(1)) {
      const offset = Number.parseInt(entry, 10);
      expect(Number.isFinite(offset), `xref entry ${entry} should be numeric`).toBe(true);
      expect(pdf.slice(offset, offset + 8)).toMatch(/^\d+ 0 obj/);
    }
  });

  it('reports a content stream length that matches the stream body', () => {
    const pdf = buildMinimalPdf();
    const match = /\/Length (\d+) >>\nstream\n/.exec(pdf);
    expect(match).not.toBeNull();
    const declared = Number.parseInt(match?.[1] ?? '0', 10);

    const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
    const end = pdf.indexOf('\nendstream', start);
    expect(end - start).toBe(declared);
  });
});

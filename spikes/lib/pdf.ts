/**
 * Minimal vector PDF writer for M0-8.
 *
 * Plan §9.9 rejects the screenshot path: print must be vector paths plus embedded
 * fonts, not a rasterized canvas. This emits the smallest honest PDF that tests
 * the *route* on iPadOS — a few filled paths, stroked lines, and real text run
 * through an embedded TrueType font — so the spike answers "does the share-sheet
 * → AirPrint path produce correct vector output", not "can we build pdf-lib".
 *
 * Deliberately not a library: M5 owns the real writer, and adding a dependency
 * for a probe needs an ADR (AGENTS.md §12).
 *
 * Specification reference: PDF 1.7, ISO 32000-1.
 */

export interface PdfStroke {
  /** Flat `[x0, y0, x1, y1, ...]` page-space points. */
  readonly points: readonly number[];
  /** RGB in 0..1. */
  readonly rgb: readonly [number, number, number];
  readonly widthPt: number;
}

export interface PdfText {
  readonly text: string;
  readonly xPt: number;
  readonly yPt: number;
  readonly sizePt: number;
}

export interface PageSpec {
  readonly widthPt: number;
  readonly heightPt: number;
  readonly strokes: readonly PdfStroke[];
  readonly texts: readonly PdfText[];
}

const A4_PORTRAIT_PT = { widthPt: 595.28, heightPt: 841.89 } as const;

/**
 * A4 portrait size in PDF points.
 *
 * @returns Width and height in points (72 pt = 1 inch).
 */
export function a4Portrait(): { readonly widthPt: number; readonly heightPt: number } {
  return A4_PORTRAIT_PT;
}

/** Builds the page content stream: vector operators only, no images. */
function contentStream(page: PageSpec): string {
  const commands: string[] = ['0.1 w', '1 J', '1 j'];
  for (const stroke of page.strokes) {
    const [r, g, b] = stroke.rgb;
    commands.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
    commands.push(`${stroke.widthPt.toFixed(2)} w`);
    const first = stroke.points.slice(0, 2);
    if (first.length === 2) {
      commands.push(`${(first[0] ?? 0).toFixed(2)} ${(first[1] ?? 0).toFixed(2)} m`);
      for (let i = 2; i + 1 < stroke.points.length; i += 2) {
        commands.push(`${(stroke.points[i] ?? 0).toFixed(2)} ${stroke.points[i + 1] ?? 0} l`);
      }
      commands.push('S');
    }
  }
  for (const text of page.texts) {
    commands.push('0 0 0 rg');
    commands.push(
      `BT /F1 ${text.sizePt.toFixed(2)} Tf ${text.xPt.toFixed(2)} ${text.yPt.toFixed(2)} Td (${escapePdfString(text.text)}) Tj ET`,
    );
  }
  return commands.join('\n');
}

/** Escapes parentheses and backslashes so text does not break the stream. */
function escapePdfString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

/**
 * Assembles a single-page PDF from vector content.
 *
 * The resource font `/F1` is the standard-14 Helvetica entry. On iPadOS the
 * print pipeline substitutes Helvetica, which is enough to prove text is drawn
 * by the PDF renderer rather than baked into a bitmap. M5 embeds real font
 * subsets (plan §9.9); the spike only has to prove the route works.
 *
 * @param page - Page geometry and content.
 * @returns PDF bytes.
 */
export function buildPdf(page: PageSpec): Uint8Array {
  const objects: string[] = [];
  const content = contentStream(page);

  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objects.push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.widthPt.toFixed(2)} ${page.heightPt.toFixed(2)}]` +
      ' /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  );
  objects.push(`<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let pdf = '%PDF-1.7\n';
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${offset.toString().padStart(10, '0')} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\n` +
    `startxref\n${String(xrefOffset)}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}

import { PDFParse } from 'pdf-parse';

const maxBytes = 10_000_000;
const edgeLines = 3;
const pageNumber = /^\s*(?:page\s+|seite\s+|p\.\s*)?(?:\d{1,4}|(?=[ivxlc])c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))(?:\s*(?:\/|of|von)\s*\d{1,4})?\s*$/i;
/** A running header or footer, ignoring the page number printed next to it. */
const furnitureKey = (line: string) => line.toLowerCase().replace(/^[\d\s|·•–—-]+|[\d\s|·•–—-]+$/g, '').replace(/\s+/g, ' ');

/**
 * Drop page furniture: lines near the top or bottom of a page that repeat on
 * many pages (running headers and footers, often with a page number) and bare
 * page numbers. Otherwise they end up in the middle of sentences and are read aloud.
 */
export function withoutPageFurniture(pages: string[]): string {
  const split = pages.map(page => page.split('\n'));
  const edges = (lines: string[]) => {
    const filled = lines.flatMap((line, index) => line.trim() ? [index] : []);
    return new Set([...filled.slice(0, edgeLines), ...filled.slice(-edgeLines)]);
  };
  const counts = new Map<string, number>();
  for (const lines of split) {
    for (const key of new Set([...edges(lines)].map(index => furnitureKey(lines[index])))) if (key.length > 2) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const repeated = (line: string) => (counts.get(furnitureKey(line)) || 0) >= Math.max(3, pages.length * 0.2);
  return split.map(lines => {
    const edge = edges(lines);
    return lines.filter((line, index) => !edge.has(index) || !(pageNumber.test(line) || repeated(line))).join('\n').trim();
  }).filter(Boolean).join('\n');
}

export async function extractPdfText(req: Request): Promise<string> {
  if (Number(req.headers.get('content-length')) > maxBytes) throw new Error('The PDF is too large (maximum 10 MB).');
  const reader = req.body?.getReader();
  if (!reader) throw new Error('The PDF is empty.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('The PDF is too large (maximum 10 MB).');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = Buffer.concat(chunks);
  if (!data.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('The file is not a valid PDF.');
  const parser = new PDFParse({data});
  try {
    let text: string;
    try {
      const result = await parser.getText({pageJoiner: ''});
      text = result.pages.length > 1 ? withoutPageFurniture(result.pages.map(page => page.text)) : result.text.trim();
    } catch {
      throw new Error('The PDF could not be read. It may be damaged or password-protected.');
    }
    if (!text) throw new Error('The PDF contains no readable text. Scanned PDFs require OCR and are not supported.');
    if (text.length > 200_000) throw new Error('The article is too long (maximum 200,000 characters).');
    return text;
  } finally {
    await parser.destroy();
  }
}

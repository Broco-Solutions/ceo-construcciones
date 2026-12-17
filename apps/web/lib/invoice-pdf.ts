import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { normalizeInvoiceTaxId, parseInvoiceQr, validInvoiceTaxId, type InvoiceQrData, type InvoiceQrResult } from './invoice-qr';

export const INVOICE_PDF_LIMITS = {
  files: 30,
  bytes: 20 * 1024 * 1024,
  pages: 20,
  canvasSide: 2400,
  canvasPixels: 4_000_000,
  orderReferences: 20,
} as const;

type ParsedQr = Exclude<InvoiceQrResult, { error: string }>;
export type InvoiceOrderReference = { number: number; sources: ('filename' | 'text')[] };
export type InvoicePdfResult = {
  invoices: ParsedQr[];
  textPrefill?: { data: Partial<InvoiceQrData>; issues: string[] };
  orderReferences: InvoiceOrderReference[];
  message?: string;
};

// Require an explicit label and a standalone integer, excluding dates, amounts and document numbers.
const orderReferencePattern = /(?<![\p{L}\p{N}])(?:orden\s+de\s+compra|(?:n(?:[oº°.]|ro\.?)?\s+|\/{3}\s*)orden|oc)(?:\s*[:#–-]\s*|\s+)(\d{1,10})(?![\p{L}\p{N}]|[.,/–-]\s*\d)/giu;

type PageTextItem = Awaited<ReturnType<PDFPageProxy['getTextContent']>>['items'][number];

function* textLines(items: PageTextItem[]) {
  let line = '';
  let previous: Extract<PageTextItem, { str: string }> | undefined;
  for (const item of items) {
    if (!('str' in item)) continue;
    let separator = '';
    if (previous) {
      const gap = item.transform[4] - (previous.transform[4] + previous.width);
      const height = Math.min(previous.height, item.height);
      const adjacent = !previous.hasEOL && height > 0 &&
        Math.abs(item.transform[5] - previous.transform[5]) <= height * 0.25 &&
        gap >= -height * 0.25 && gap <= height * 1.5 &&
        previous.transform[1] === 0 && item.transform[1] === 0;
      if (!adjacent) {
        yield line;
        line = '';
      } else if (gap > height * 0.1) {
        separator = ' ';
      }
    }
    line += separator + item.str;
    previous = item;
  }
  if (line) yield line;
}

// Fiscal labels and right-aligned values can be emitted as separate PDF items,
// even with hasEOL between them. Leave the stricter OC line grouping independent.
function fiscalRows(items: PageTextItem[]) {
  const horizontal = items.filter((item): item is Extract<PageTextItem, { str: string }> =>
    'str' in item && !!item.str.trim() && item.height > 0 && item.transform[1] === 0);
  horizontal.sort((a, b) => b.transform[5] - a.transform[5]);
  const rows: typeof horizontal[] = [];
  for (const item of horizontal) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (first && first.transform[5] - item.transform[5] <= Math.min(first.height, item.height) * 0.35) row.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.transform[4] - b.transform[4]);
    return row.map((item, index) => {
      const previous = row[index - 1];
      if (!previous) return item.str.trimStart();
      const gap = item.transform[4] - previous.transform[4] - previous.width;
      const height = Math.min(item.height, previous.height);
      const separator = gap > height * 1.5 ? '\t' : gap > height * 0.1 ? ' ' : '';
      return separator + item.str;
    }).join('').trim();
  });
}

const recipientHeading = /(?:^|\t)\s*(?:(?:datos\s+del\s+)?cliente|receptor|destinatario|señor(?:es)?)\b/iu;
const detailHeading = /(?:^|\t)\s*(?:detalle|descripci[oó]n|cantidad|subtotal|cae)\b/iu;
const invoiceHeading = /(?:^|\t)\s*factura\b/iu;
const invoiceLetter = /(?:^|\t)\s*factura\s+([abcem])(?=\s*(?:$|\t|[/·-]?\s*c[oó]digo\b|nro\b))/giu;
const invoiceCode = /(?:^|\t|factura\s+[abcem]\s*[/·-]?)\s*c[oó]digo\s*:?\s*(\d{2,3})(?=\s|$)/giu;
const numberLabel = /(?:^|\t)\s*nro\.?\s*:?\s*(\d{4,5}-\d{8})(?=\s|$)/giu;
const dateLabel = /(?:^|\t)\s*fecha(?:\s+de\s+emisi[oó]n)?\s*:?\s*(\d{2})\/(\d{2})\/(\d{4})(?=\s|$)/giu;
const taxIdLabel = /(?:^|\t)\s*c\.?u\.?i\.?t\.?(?:\s+del\s+emisor)?\s*:?\s*(\d{2}[- .]?\d{8}[- .]?\d)(?=\s|$)/giu;
const currencyName = 'ARS|USD|U\\$S|US\\$|pesos argentinos|d[oó]lares estadounidenses';
const currencyLabel = new RegExp(`(?:^|\\t)\\s*moneda\\s*:?\\s*(${currencyName})(?=\\s*(?:\\t|$))`, 'giu');
const totalLabel = new RegExp(
  `(?:^|\\t)\\s*t\\s*o\\s*t\\s*a\\s*l\\s*:?\\s*(?:(${currencyName})\\s*)?\\$?\\s*` +
  `(\\d{1,3}(?:\\.\\d{3})+|\\d{1,13}),([0-9]{2})(?:\\s*(${currencyName}))?\\s*$`, 'iu',
);

function readFiscalText(pages: string[][]): InvoicePdfResult['textPrefill'] {
  const numbers = new Set<string>();
  const dates = new Set<string>();
  const taxIds = new Set<string>();
  const amounts = new Set<string>();
  const currencies = new Set<string>();
  const letters = new Set<string>();
  const codes = new Set<string>();
  const addCurrency = (currency: string) => currencies.add(/^(?:ars|pesos)/i.test(currency) ? 'ARS' : 'USD');

  for (const rows of pages) {
    const boundary = rows.findIndex((row) => recipientHeading.test(row) || detailHeading.test(row));
    const header = boundary < 0 ? rows : rows.slice(0, boundary);
    const recipient = boundary >= 0 ? recipientHeading.exec(rows[boundary]) : null;
    if (recipient?.index) header.push(rows[boundary].slice(0, recipient.index));
    if (header.some((row) => invoiceHeading.test(row))) {
      for (const row of header) {
        for (const [, number] of row.matchAll(numberLabel)) numbers.add(number);
        for (const [, day, month, year] of row.matchAll(dateLabel)) {
          const date = `${year}-${month}-${day}`;
          const time = Date.parse(date);
          if (year !== '0000' && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) dates.add(date);
        }
        for (const [match, raw] of row.matchAll(taxIdLabel)) {
          // An unlabeled party is only safe in the provider block before the recipient.
          if (!recipient && !/del\s+emisor/iu.test(match)) continue;
          const taxId = normalizeInvoiceTaxId(raw);
          if (validInvoiceTaxId(taxId)) taxIds.add(taxId);
        }
        for (const [, letter] of row.matchAll(invoiceLetter)) letters.add(letter.toUpperCase());
        for (const [, code] of row.matchAll(invoiceCode)) codes.add(code);
      }
    }
    for (const row of rows) {
      for (const [, currency] of row.matchAll(currencyLabel)) addCurrency(currency);
      const total = totalLabel.exec(row);
      if (!total) continue;
      const [, leadingCurrency, integer, cents, trailingCurrency] = total;
      const digits = integer.replaceAll('.', '').replace(/^0+(?=\d)/, '');
      if (digits.length <= 13) amounts.add(`${digits}.${cents}`);
      if (leadingCurrency) addCurrency(leadingCurrency);
      if (trailingCurrency) addCurrency(trailingCurrency);
    }
  }

  const issues: string[] = [];
  const conflict = (label: string) => issues.push(`El PDF contiene valores distintos para ${label}. Completá el campo manualmente.`);
  function unique(values: Set<string>, label: string) {
    if (values.size > 1) conflict(label);
    return values.size === 1 ? values.values().next().value : undefined;
  }
  const suggestsA = letters.has('A') || codes.has('01');
  const conflictingType = letters.size > 1 || codes.size > 1 ||
    (suggestsA && ((letters.size > 0 && !letters.has('A')) || (codes.size > 0 && !codes.has('01'))));
  if (conflictingType) conflict('el tipo de comprobante');
  const number = unique(numbers, 'el número de factura');
  const issuedAt = unique(dates, 'la fecha de emisión');
  const issuerTaxId = unique(taxIds, 'el CUIT del emisor');
  const amount = unique(amounts, 'el importe total');
  const currency = unique(currencies, 'la moneda');
  const data: Partial<InvoiceQrData> = {};
  if (number) data.number = number;
  if (issuedAt) data.issuedAt = issuedAt;
  if (issuerTaxId) data.issuerTaxId = issuerTaxId;
  if (amount) data.amount = amount;
  if (currency) data.currency = currency;
  if (suggestsA && !conflictingType) data.documentType = 1;
  if (Object.keys(data).length || issues.length) return { data, issues };
}

async function scanPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  decode: typeof import('jsqr').default,
  annotationMode: number,
  signal: AbortSignal | undefined,
  onRead: (text: string) => void,
) {
  const base = page.getViewport({ scale: 1 });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas no disponible.');

  async function scan(scale: number, x: number, y: number, width: number, height: number) {
    signal?.throwIfAborted();
    const viewport = page.getViewport({ scale: Math.min(
      scale,
      INVOICE_PDF_LIMITS.canvasSide / Math.max(width, height),
      Math.sqrt(INVOICE_PDF_LIMITS.canvasPixels / (width * height)),
    ) });
    const ratio = viewport.scale;
    canvas.width = Math.max(1, Math.floor(width * ratio));
    canvas.height = Math.max(1, Math.floor(height * ratio));
    const render: RenderTask = page.render({
      canvas, viewport, annotationMode, background: '#fff',
      transform: [1, 0, 0, 1, -x * ratio, -y * ratio],
    });
    const cancel = () => render.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await render.promise;
      signal?.throwIfAborted();
      const pixels = context!.getImageData(0, 0, canvas.width, canvas.height);
      // Remove each decoded symbol from the temporary pixels so jsQR can find another.
      for (let index = 0; index < 12; index++) {
        const qr = decode(pixels.data, pixels.width, pixels.height);
        if (!qr) break;
        onRead(qr.data);
        const { topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner } = qr.location;
        const points = [topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner];
        const left = Math.max(0, Math.floor(Math.min(...points.map((point) => point.x))));
        const right = Math.min(pixels.width, Math.ceil(Math.max(...points.map((point) => point.x))));
        const top = Math.max(0, Math.floor(Math.min(...points.map((point) => point.y))));
        const bottom = Math.min(pixels.height, Math.ceil(Math.max(...points.map((point) => point.y))));
        for (let row = top; row < bottom; row++) {
          pixels.data.fill(255, (row * pixels.width + left) * 4, (row * pixels.width + right) * 4);
        }
      }
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  await scan(1.75, 0, 0, base.width, base.height);
  // Overlapping tiles preserve codes whose edges cross the center of the page.
  for (const y of [0.4, 0]) {
    for (const x of [0, 0.4]) {
      await scan(3.5, base.width * x, base.height * y, base.width * 0.6, base.height * 0.6);
    }
  }
}

export async function readInvoicePdf(file: File, signal?: AbortSignal): Promise<InvoicePdfResult> {
  signal?.throwIfAborted();
  if (file.size > INVOICE_PDF_LIMITS.bytes) return { invoices: [], orderReferences: [], message: 'El archivo supera los 20 MB.' };
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    return { invoices: [], orderReferences: [], message: 'Seleccioná un archivo PDF.' };
  }

  const found = new Map<string, ParsedQr>();
  const fiscalPages: string[][] = [];
  const references = new Map<number, InvoiceOrderReference>();
  let referencesTruncated = false;
  let textReadFailed = false;
  let qrReadFailed = false;
  let message: string | undefined;
  let qrError: string | undefined;
  function collectReferences(text: string, source: InvoiceOrderReference['sources'][number]) {
    for (const [, digits] of text.matchAll(orderReferencePattern)) {
      const number = Number(digits);
      if (number < 1 || number > 2147483647) continue;
      const previous = references.get(number);
      if (previous) {
        if (!previous.sources.includes(source)) previous.sources.push(source);
      } else if (references.size < INVOICE_PDF_LIMITS.orderReferences) {
        references.set(number, { number, sources: [source] });
      } else {
        referencesTruncated = true;
      }
    }
  }

  try {
    const data = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    if (!new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')) {
      return { invoices: [], orderReferences: [], message: 'El archivo está dañado o no tiene formato PDF.' };
    }
    collectReferences(file.name.replace(/\.pdf$/i, '').replaceAll('_', ' '), 'filename');
    const [pdfjs, { default: decode }] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('jsqr'),
    ]);
    signal?.throwIfAborted();

    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;
    const canvas = document.createElement('canvas');
    const options = {
      data, isEvalSupported: false, enableXfa: false, useWasm: false, useWorkerFetch: false,
      disableWorkerRendering: true, maxImageSize: 24_000_000, canvasMaxAreaInBytes: 16_000_000, stopAtErrors: true,
    };
    const task = pdfjs.getDocument(options);
    let destruction: Promise<void> | undefined;
    const destroy = () => destruction ??= task.destroy().catch(() => {});
    const abort = () => { void destroy(); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > INVOICE_PDF_LIMITS.pages) message = 'El archivo supera las 20 páginas. Revisá los datos de las páginas inspeccionadas.';
      for (let index = 1; index <= Math.min(pdf.numPages, INVOICE_PDF_LIMITS.pages); index++) {
        signal?.throwIfAborted();
        const page = await pdf.getPage(index);
        try {
          try {
            const content = await page.getTextContent();
            signal?.throwIfAborted();
            for (const line of textLines(content.items)) collectReferences(line, 'text');
            if (!found.size) fiscalPages.push(fiscalRows(content.items));
          } catch {
            signal?.throwIfAborted();
            textReadFailed = true;
          }
          await scanPage(page, canvas, decode, pdfjs.AnnotationMode.DISABLE, signal, (text) => {
            const result = parseInvoiceQr(text);
            if ('error' in result) {
              qrError = result.error;
              return;
            }
            const { issuerTaxId, documentType, number } = result.data;
            const key = issuerTaxId && documentType && number ? JSON.stringify([issuerTaxId, documentType, number]) : text;
            const previous = found.get(key);
            if (!previous || result.issues.length < previous.issues.length) found.set(key, result);
          }).catch(() => {
            signal?.throwIfAborted();
            qrReadFailed = true;
          });
        } finally {
          page.cleanup();
        }
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      canvas.width = canvas.height = 0;
      await destroy();
    }
  } catch (error) {
    signal?.throwIfAborted();
    message = error instanceof Error && error.name === 'PasswordException'
      ? 'El PDF está protegido con contraseña.'
      : 'No se pudo leer el PDF. Revisá si está dañado.';
  }

  const notices = [
    message,
    found.size > 1 ? 'El PDF contiene distintos comprobantes. Elegí cuál revisar.' : undefined,
    qrReadFailed ? 'No se pudo revisar el QR en todas las páginas inspeccionadas.' : undefined,
    !found.size && !message ? qrError ?? 'No se encontró un QR fiscal legible.' : undefined,
    textReadFailed ? 'No se pudo leer el texto en todas las páginas inspeccionadas.' : undefined,
    referencesTruncated ? `Se muestran las primeras ${INVOICE_PDF_LIMITS.orderReferences} referencias de OC. Buscá las demás manualmente.` : undefined,
  ];
  const textPrefill = !found.size ? readFiscalText(fiscalPages) : undefined;
  return {
    invoices: [...found.values()], ...(textPrefill && { textPrefill }),
    orderReferences: [...references.values()], message: notices.filter(Boolean).join(' ') || undefined,
  };
}

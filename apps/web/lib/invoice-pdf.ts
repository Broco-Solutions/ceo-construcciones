import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { parseInvoiceQr, type InvoiceQrResult } from './invoice-qr';

export const INVOICE_PDF_LIMITS = {
  files: 30,
  bytes: 20 * 1024 * 1024,
  pages: 20,
  canvasSide: 2400,
  canvasPixels: 4_000_000,
} as const;

type ParsedQr = Exclude<InvoiceQrResult, { error: string }>;
export type InvoicePdfResult = { invoices: ParsedQr[]; message?: string };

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
  if (file.size > INVOICE_PDF_LIMITS.bytes) return { invoices: [], message: 'El archivo supera los 20 MB.' };
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return { invoices: [], message: 'Seleccioná un archivo PDF.' };

  const found = new Map<string, ParsedQr>();
  let message: string | undefined;
  let qrError: string | undefined;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    if (!new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')) {
      return { invoices: [], message: 'El archivo está dañado o no tiene formato PDF.' };
    }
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

  if (found.size > 1) message = 'El PDF contiene distintos comprobantes. Elegí cuál revisar.';
  return { invoices: [...found.values()], message: message ?? (!found.size ? qrError ?? 'No se encontró un QR fiscal legible.' : undefined) };
}

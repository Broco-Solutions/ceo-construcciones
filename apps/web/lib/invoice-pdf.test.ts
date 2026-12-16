import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INVOICE_PDF_LIMITS, readInvoicePdf } from './invoice-pdf';

const { getDocument, decode } = vi.hoisted(() => ({ getDocument: vi.fn(), decode: vi.fn() }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ getDocument, GlobalWorkerOptions: {}, AnnotationMode: { DISABLE: 0 } }));
vi.mock('jsqr', () => ({ default: decode }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function fragment(str: string, x: number, y: number, width = str.length * 5, hasEOL = false) {
  return { str, transform: [10, 0, 0, 10, x, y], width, height: 10, hasEOL };
}

function mockPdf(pages: ReturnType<typeof fragment>[][]) {
  const getPage = vi.fn(async (index: number) => ({
    getTextContent: async () => ({ items: pages[index - 1] }),
    getViewport: ({ scale }: { scale: number }) => ({ width: 10, height: 10, scale }),
    render: () => ({ promise: Promise.resolve() }),
    cleanup: vi.fn(),
  }));
  const destroy = vi.fn(async () => {});
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: pages.length, getPage }), destroy });
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }) }),
  }) });
  return { getPage, destroy };
}

describe('Validación local antes de renderizar el PDF', () => {
  it('rechaza un archivo demasiado grande o de otra clase antes de leerlo', async () => {
    const arrayBuffer = vi.fn();
    const tooBig = { name: 'grande.pdf', size: INVOICE_PDF_LIMITS.bytes + 1, arrayBuffer } as unknown as File;
    expect(await readInvoicePdf(tooBig)).toEqual({ invoices: [], orderReferences: [], message: 'El archivo supera los 20 MB.' });
    expect(await readInvoicePdf(new File(['texto'], 'texto.txt'))).toMatchObject({ invoices: [], message: expect.stringContaining('PDF') });
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('comprueba la firma PDF en los bytes', async () => {
    expect(await readInvoicePdf(new File(['documento sin firma'], 'factura.pdf', { type: 'application/pdf' })))
      .toMatchObject({ invoices: [], message: expect.stringContaining('no tiene formato PDF') });
  });

  it('libera la lectura al cancelar antes de renderizar los bytes de un PDF sintético', async () => {
    const bytes = await readFile(new URL('../e2e/fixtures/invoice-pdf/primera-pagina.pdf', import.meta.url));
    const controller = new AbortController();
    const file = new File([new Uint8Array(bytes)], 'factura.pdf', { type: 'application/pdf' });
    const read = readInvoicePdf(file, controller.signal);
    controller.abort();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    const readBytes = vi.spyOn(file, 'arrayBuffer');
    await expect(readInvoicePdf(file, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(readBytes).not.toHaveBeenCalled();
  });
});

describe('Referencias de OC en facturas PDF', () => {
  it.each(['OC 1641', 'OC-1641', 'OC_1641'])('mantiene la referencia de %s cuando el QR legado no se interpreta', async (reference) => {
    const { destroy } = mockPdf([[]]);
    const point = { x: 0, y: 0 };
    decode.mockReturnValueOnce({ data: 'QR-LEGADO-SINTETICO', location: {
      topLeftCorner: point, topRightCorner: point, bottomLeftCorner: point, bottomRightCorner: point,
    } });
    const result = await readInvoicePdf(new File(['%PDF-1.4'], `Factura 0004-12345678 - ${reference}.pdf`));
    expect(result).toMatchObject({ invoices: [], orderReferences: [{ number: 1641, sources: ['filename'] }], message: expect.stringContaining('QR') });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('reconoce etiquetas explícitas, une fragmentos cercanos y deduplica las tres páginas y el nombre', async () => {
    mockPdf([
      [fragment('No OC:', 10, 100), fragment('1644', 43, 100), fragment('OC: 1741', 10, 80)],
      [fragment('Orden de ', 10, 100), fragment('Compra:', 55, 100), fragment('1786', 93, 100),
        fragment('N ORDEN 1709', 10, 80), fragment('OC-1741', 10, 60)],
      [fragment('///ORDEN 1755', 10, 100), fragment('OC-1795', 10, 80)],
    ]);
    const result = await readInvoicePdf(new File(['%PDF-1.4'], 'Factura OC-1741.pdf'));
    expect(result.orderReferences).toEqual([
      { number: 1741, sources: ['filename', 'text'] },
      ...[1644, 1786, 1709, 1755, 1795].map((number) => ({ number, sources: ['text'] })),
    ]);
  });

  it('ignora valores fiscales y etiquetas incompletas o separadas por columnas y líneas', async () => {
    mockPdf([[
      fragment('Factura 0004-0001641', 10, 180), fragment('Importe: 1090,50 CAE: 12345678912345 Remito 1643', 10, 160),
      fragment('OC: 16/12/2026 OC: 123.45 OC 2026-12-16 OC-12345678912345', 10, 140),
      fragment('OC:', 10, 120), fragment('1644', 180, 120),
      fragment('Orden de compra:', 10, 100), fragment('1786', 98, 80),
      fragment('OC:', 10, 60, 15, true), fragment('1709', 28, 60),
      fragment('ORDEN 1755', 10, 40), fragment('DOC 1795', 10, 20),
    ]]);
    const result = await readInvoicePdf(new File(['%PDF-1.4'], 'Factura 1641.pdf'));
    expect(result.orderReferences).toEqual([]);
  });

  it('limita páginas y referencias únicas, y mantiene los orígenes de las retenidas', async () => {
    const { pages, orderReferences } = INVOICE_PDF_LIMITS;
    const { getPage } = mockPdf(Array.from({ length: pages + 1 }, (_, index) =>
      [fragment(`OC-${index + 1} OC-99`, 10, 100)]));
    const result = await readInvoicePdf(new File(['%PDF-1.4'], 'Factura OC-99.pdf'));
    expect(getPage).toHaveBeenCalledTimes(pages);
    expect(result.orderReferences).toHaveLength(orderReferences);
    expect(result.orderReferences[0]).toEqual({ number: 99, sources: ['filename', 'text'] });
    expect(result.message).toContain('supera las 20 páginas');
    expect(result.message).toContain(`primeras ${orderReferences} referencias de OC`);
  });
});

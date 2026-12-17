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

describe('Precarga fiscal desde el texto del PDF', () => {
  const point = { x: 0, y: 0 };
  const location = { topLeftCorner: point, topRightCorner: point, bottomLeftCorner: point, bottomRightCorner: point };
  const file = new File(['%PDF-1.4'], 'Factura sintética - OC 1641.pdf');

  function invoice(copy: string) {
    return [
      fragment(copy, 10, 780), fragment('Factura A', 250, 750), fragment('Código 01', 250, 730),
      fragment('0004-00002913', 420, 710), fragment('Nro.', 330, 710, 20, true),
      fragment('Fecha', 330, 690), fragment('02/12/2026', 420, 690),
      fragment('CUIT: 30-00000000-7', 10, 670),
      fragment('Cliente: Receptor sintético', 10, 610), fragment('CUIT: 20-12345678-6', 10, 590),
      fragment('Remito Nro. 0004-00010000', 10, 570), fragment('Subtotal: 904.621,55', 10, 400),
      fragment('IVA: 189.970,53', 10, 380), fragment('Descuento: 0,00', 10, 360),
      fragment('T O T A L', 280, 320, 45, true), fragment('$ 1.094.592,08', 470, 320),
      fragment('Moneda: ARS o USD', 10, 300),
      fragment('Fecha Vto. CAE: 12/12/2026', 10, 80), fragment('Fecha de pago: 10/12/2026', 10, 60),
    ];
  }

  it('consolida original y duplicado con QR legado y deja la moneda ambigua vacía', async () => {
    mockPdf([invoice('ORIGINAL'), invoice('DUPLICADO')]);
    decode.mockReturnValueOnce({ data: 'QR-LEGADO-SINTETICO', location });
    const result = await readInvoicePdf(file);
    expect(result.invoices).toEqual([]);
    expect(result.orderReferences).toEqual([{ number: 1641, sources: ['filename'] }]);
    expect(result.textPrefill).toEqual({ data: {
      number: '0004-00002913', documentType: 1, issuedAt: '2026-12-02', issuerTaxId: '30000000007', amount: '1094592.08',
    }, issues: [] });
  });

  it('omite cada campo contradictorio y conserva los campos coincidentes', async () => {
    const original = [...invoice('ORIGINAL'), fragment('Moneda ARS', 10, 310)];
    const duplicate = invoice('DUPLICADO').map((item) => ({
      ...item, str: item.str.replace('0004-00002913', '0004-00002914').replace('1.094.592,08', '1.094.592,09')
        .replace('Factura A', 'Factura B').replace('Código 01', 'Código 06')
        .replace('02/12/2026', '03/12/2026').replace('30-00000000-7', '20-12345678-6'),
    }));
    mockPdf([original, [...duplicate, fragment('Moneda USD', 10, 310)]]);
    const result = await readInvoicePdf(file);
    expect(result.textPrefill?.data).toEqual({});
    expect(result.textPrefill?.issues).toHaveLength(6);

    mockPdf([original, [...invoice('DUPLICADO'), fragment('TOTAL 9,00', 10, 290)]]);
    const partial = (await readInvoicePdf(file)).textPrefill;
    expect(partial?.data).toMatchObject({ number: '0004-00002913', currency: 'ARS' });
    expect(partial?.data).not.toHaveProperty('amount');
    expect(partial?.issues).toEqual([expect.stringContaining('importe total')]);
  });

  it('omite el CUIT del cliente, fechas ajenas o inválidas y valores fuera de la fila', async () => {
    mockPdf([[
      fragment('Factura A Código 06', 10, 770),
      fragment('CUIT: 30-00000000-8', 10, 740), fragment('Fecha 31/02/2026', 10, 720),
      fragment('Remito Nro. 0004-00002914', 10, 700), fragment('Pago Fecha 10/12/2026', 10, 680),
      fragment('Cliente', 10, 660), fragment('CUIT: 20-12345678-6', 10, 640),
      fragment('Subtotal 9,00', 10, 620), fragment('IVA 1,00', 10, 600), fragment('TOTAL DESCUENTOS 2,00', 10, 580),
      fragment('T O T A L', 10, 560), fragment('10,00', 240, 540),
    ]]);
    expect((await readInvoicePdf(file)).textPrefill).toEqual({ data: {}, issues: [expect.stringContaining('tipo de comprobante')] });
  });

  it('acepta una moneda explícita junto al total y conserva los centavos exactos', async () => {
    mockPdf([[fragment('TOTAL US$ 9.999.999.999.999,01', 10, 300)]]);
    expect((await readInvoicePdf(file)).textPrefill?.data).toEqual({ amount: '9999999999999.01', currency: 'USD' });
  });

  it('prioriza un QR fiscal posterior aunque solo tenga algunos campos válidos', async () => {
    mockPdf([invoice('ORIGINAL'), []]);
    for (let scan = 0; scan < 5; scan++) decode.mockReturnValueOnce(undefined);
    const payload = btoa('{"ver":1,"ptoVta":4,"nroCmp":12001}');
    decode.mockReturnValueOnce({ data: `https://www.arca.gob.ar/fe/qr/?p=${payload}`, location });
    const result = await readInvoicePdf(file);
    expect(result.invoices).toHaveLength(1);
    expect(result.invoices[0].data).toEqual({ number: '00004-00012001' });
    expect(result).not.toHaveProperty('textPrefill');
  });
});

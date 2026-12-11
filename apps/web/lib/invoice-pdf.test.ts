import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { INVOICE_PDF_LIMITS, readInvoicePdf } from './invoice-pdf';

describe('Validación local antes de renderizar el PDF', () => {
  it('rechaza un archivo demasiado grande o de otra clase antes de leerlo', async () => {
    const arrayBuffer = vi.fn();
    const tooBig = { name: 'grande.pdf', size: INVOICE_PDF_LIMITS.bytes + 1, arrayBuffer } as unknown as File;
    expect(await readInvoicePdf(tooBig)).toEqual({ invoices: [], message: 'El archivo supera los 20 MB.' });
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

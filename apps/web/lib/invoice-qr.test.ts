import { describe, expect, it } from 'vitest';
import { parseInvoiceQr } from './invoice-qr';

const fiscalJson = '{"ver":1,"fecha":"2026-12-01","cuit":30000000007,"ptoVta":4,"tipoCmp":1,"nroCmp":12345,"importe":125000.50,"moneda":"PES"}';
const url = (json = fiscalJson, host = 'www.arca.gob.ar') =>
  `https://${host}/fe/qr/?p=${encodeURIComponent(Buffer.from(json).toString('base64'))}`;
const field = (name: string, value: string) => fiscalJson.replace(new RegExp(`"${name}":[^,}]+`), `"${name}":${value}`);

describe('QR fiscal de compras', () => {
  it.each(['www.arca.gob.ar', 'arca.gob.ar', 'www.afip.gob.ar', 'afip.gob.ar'])('acepta %s y conserva la presentación', (host) => {
    expect(parseInvoiceQr(url(fiscalJson, host))).toMatchObject({
      data: { issuerTaxId: '30000000007', number: '00004-00012345', amount: '125000.50', currency: 'ARS',
        issuedAt: '2026-12-01', documentType: 1 },
      issues: [],
    });
  });

  it('recibe Base64 con +, / y relleno, escapados o literales, y descarta campos innecesarios', () => {
    const json = fiscalJson.slice(0, -1) + ',"nroDocRec":20999999991,"codAut":70417054367476,"extra":"~aa? ñ " }';
    const encoded = Buffer.from(json).toString('base64');
    expect(encoded).toMatch(/\+/);
    expect(encoded).toMatch(/\//);
    expect(encoded).toMatch(/=$/);
    const result = parseInvoiceQr(url(json));
    expect(parseInvoiceQr(`https://afip.gob.ar/fe/qr/?p=${encoded}`)).toEqual(result);
    expect(result).toMatchObject({ data: { amount: '125000.50' }, issues: [] });
    expect(JSON.stringify(result)).not.toMatch(/codAut|nroDocRec|70417054367476|20999999991/);
  });

  it.each(['archivo', url(fiscalJson, 'arca.gob.ar.ejemplo.invalid'), url().replace('https:', 'http:'),
    url().replace('/fe/qr/', '/otra/'), url() + '&p=YQ==', url().split('p=')[0] + 'p=%%%=', url('{'),
    url(field('ver', '2'))])('rechaza una URL o estructura incompatible', (text) => {
    expect(parseInvoiceQr(text)).toHaveProperty('error');
  });

  it.each([
    ['cuit', '30000000008', 'issuerTaxId'], ['fecha', '"2026-02-29"', 'issuedAt'],
    ['ptoVta', '100000', 'number'], ['nroCmp', '100000000', 'number'],
    ['tipoCmp', '0', 'documentType'], ['importe', '-1', 'amount'],
    ['importe', '10000000000000', 'amount'], ['importe', '1.001', 'amount'], ['importe', '1e2', 'amount'],
    ['moneda', '"?"', 'currency'],
  ])('solicita completar %s con valor %s', (name, value, missing) => {
    const result = parseInvoiceQr(url(field(name, value)));
    expect(result).toHaveProperty('issues.0');
    expect(result).not.toHaveProperty(`data.${missing}`);
  });

  it('conserva cero y todos los dígitos del importe oficial máximo', () => {
    for (const amount of ['0', '0.00', '9999999999999.99']) {
      expect(parseInvoiceQr(url(field('importe', amount)))).toHaveProperty('data.amount', amount);
    }
  });

  it('mapea DOL y conserva otra moneda para revisión manual', () => {
    expect(parseInvoiceQr(url(field('moneda', '"DOL"')))).toHaveProperty('data.currency', 'USD');
    const other = parseInvoiceQr(url(field('moneda', '"060"')));
    expect(other).toMatchObject({ fiscalCurrency: '060', issues: [expect.stringContaining('060')] });
    expect(other).not.toHaveProperty('data.currency');
  });

  it.each([2, 3, 8, 13, 99])('pide revisar manualmente el tipo %s', (type) => {
    expect(parseInvoiceQr(url(field('tipoCmp', String(type))))).toMatchObject({ data: { documentType: type }, manualType: true });
  });
});

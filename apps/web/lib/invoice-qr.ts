export type InvoiceQrData = {
  issuerTaxId: string;
  issuedAt: string;
  number: string;
  documentType: number;
  amount: string;
  currency: string;
};

export type InvoiceQrResult = {
  data: Partial<InvoiceQrData>;
  issues: string[];
  fiscalCurrency?: string;
  manualType?: boolean;
} | { error: string };

const domains = new Set(['arca.gob.ar', 'www.arca.gob.ar', 'afip.gob.ar', 'www.afip.gob.ar']);
const currencies: Readonly<Record<string, string>> = { PES: 'ARS', DOL: 'USD' };
const invoiceTypes = new Set([1, 6, 11, 51, 201, 206, 211]);

export function normalizeInvoiceTaxId(value?: string | null) {
  return value?.trim().replace(/[ .-]/g, '') ?? '';
}

export function validInvoiceTaxId(value: string) {
  if (!/^\d{11}$/.test(value)) return false;
  const sum = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((total, weight, index) => total + weight * Number(value[index]), 0);
  return (11 - sum % 11) % 11 === Number(value[10]);
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function positiveInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max;
}

// Read the original top-level number token to preserve precision and trailing zeroes.
function decimalToken(json: string) {
  const tokens = json.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g) ?? [];
  let depth = 0;
  let value: string | undefined;
  for (const [index, token] of tokens.entries()) {
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') depth--;
    if (depth === 1 && token.startsWith('"') && tokens[index + 1] === ':' && JSON.parse(token) === 'importe') {
      value = tokens[index + 2];
    }
  }
  return value;
}

export function parseInvoiceQr(text: string): InvoiceQrResult {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: 'El QR no contiene una URL fiscal válida.' };
  }
  if (url.protocol !== 'https:' || !domains.has(url.hostname) || url.pathname !== '/fe/qr/' ||
    url.port || url.username || url.password) {
    return { error: 'El QR no corresponde a la ruta fiscal de ARCA o AFIP.' };
  }

  let json: string;
  let value: Record<string, unknown>;
  try {
    // Un signo + sin escapar en Base64 se interpreta como espacio en URLSearchParams.
    const payloads = new URLSearchParams(url.search.replace(/\+/g, '%2B')).getAll('p');
    const [encoded] = payloads;
    if (payloads.length !== 1 || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error();
    const binary = atob(encoded);
    if (btoa(binary).replace(/=+$/, '') !== encoded.replace(/=+$/, '')) throw new Error();
    json = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    value = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
  } catch {
    return { error: 'Los datos codificados en el QR son inválidos.' };
  }
  if (value.ver !== 1) return { error: 'La versión del QR fiscal requiere carga manual.' };

  const data: Partial<InvoiceQrData> = {};
  const issues: string[] = [];
  const taxId = typeof value.cuit === 'number' ? String(value.cuit) : '';
  if (validInvoiceTaxId(taxId)) data.issuerTaxId = taxId;
  else issues.push('Completá un CUIT válido.');

  if (validDate(value.fecha)) data.issuedAt = value.fecha;
  else issues.push('Completá la fecha de emisión.');

  if (positiveInteger(value.ptoVta, 99999) && positiveInteger(value.nroCmp, 99999999)) {
    data.number = `${String(value.ptoVta).padStart(5, '0')}-${String(value.nroCmp).padStart(8, '0')}`;
  } else issues.push('Completá el número de comprobante.');

  const documentType = value.tipoCmp;
  if (positiveInteger(documentType, 2147483647)) data.documentType = documentType;
  else issues.push('Completá el tipo de comprobante.');
  const manualType = data.documentType !== undefined && !invoiceTypes.has(data.documentType);
  if (manualType) issues.push('El tipo de comprobante requiere revisión manual.');

  const amount = decimalToken(json);
  if (typeof value.importe === 'number' && amount && /^\d{1,13}(\.\d{1,2})?$/.test(amount)) data.amount = amount;
  else issues.push('Completá el importe total.');

  const fiscalCurrency = typeof value.moneda === 'string' && /^[A-Z0-9]{3}$/.test(value.moneda) ? value.moneda : undefined;
  const currency = fiscalCurrency && currencies[fiscalCurrency];
  if (currency) data.currency = currency;
  else issues.push(fiscalCurrency ? `Confirmá manualmente la moneda detectada (${fiscalCurrency}).` : 'Completá la moneda.');

  return { data, issues, fiscalCurrency, manualType };
}

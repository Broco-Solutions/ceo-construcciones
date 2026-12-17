import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import type { Schemas } from '../lib/api';
import { formatDate } from '../lib/format';
import { apiAs, byCode, login, uid } from './helpers';

const issuerTaxId = '30000000007';
const fixture = (name: string) => join(__dirname, 'fixtures', 'invoice-pdf', `${name}.pdf`);
const chooser = (page: Page) => page.getByLabel('Seleccionar facturas PDF');
const row = (page: Page, name: string) => page.locator('section.card')
  .filter({ has: page.locator('strong').filter({ hasText: new RegExp(`^${name}\\.pdf$`) }) })
  .filter({ has: page.getByRole('button', { name: `Revisar ${name}.pdf`, exact: true }) }).last();
const review = (page: Page, name: string) => page.getByRole('button', { name: `Revisar ${name}.pdf`, exact: true }).click();

// QR sintético con el texto QR-LEGADO-SINTETICO, codificado en filas de 25 módulos.
const legacyQr = ('1fc947f 1047341 175d15d 174ec5d 1744c5d 1048641 1fd557f 1df00 1df64c4 a863e7 8588ad 7b2313 8e11d5 ' +
  '40bb04 1367557 e9df40 11fa5f5 12510 1fdc95f 1056111 175d1f5 174fb20 175b679 105dec2 1fda7d7').split(' ');

function textPdf(name: string, pages: string[][], withLegacyQr = false) {
  // A minimal PDF with its own text layer, built from ASCII test data.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const lines of pages) {
    const qr = withLegacyQr ? legacyQr.flatMap((row, y) =>
      [...parseInt(row, 16).toString(2).padStart(25, '0')].flatMap((cell, x) =>
        cell === '1' ? [`${40 + x * 3} ${120 - y * 3} 3 3 re`] : [])).join('\n') + '\nf\n' : '';
    const content = qr + lines.map((line, index) =>
      `BT /F1 12 Tf 40 ${750 - index * 24} Td (${line.replace(/[\\()]/g, '\\$&')}) Tj ET\n`).join('');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    );
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n` +
    `<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) };
}

function fiscalPdf(name: string, number: string, issuer: string, recipient = '20-12345678-6', duplicateTotal = '1.094.592,08') {
  const lines = [
    'Factura A', 'Codigo 01', `Nro. ${number}`, 'Fecha 02/12/2026', `CUIT: ${issuer}`,
    'Cliente: Receptor sintetico', `CUIT: ${recipient}`, 'Remito Nro. 0004-00002915',
    'Subtotal 904.621,55', 'IVA 189.970,53', 'T O T A L $ 1.094.592,08', 'Fecha Vto. CAE: 12/12/2026',
  ];
  const duplicate = lines.map((line) => line.replace('1.094.592,08', duplicateTotal));
  return textPdf(`${name}.pdf`, [['ORIGINAL', ...lines], ['DUPLICADO', ...duplicate]], true);
}

async function capture(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

async function dropFiles(page: Page, names: string[]) {
  const files = await Promise.all(names.map(async (name) => ({ name: `${name}.pdf`, bytes: Array.from(await readFile(fixture(name))) })));
  const dataTransfer = await page.evaluateHandle((payload) => {
    const transfer = new DataTransfer();
    for (const { name, bytes } of payload) transfer.items.add(new File([Uint8Array.from(bytes)], name, { type: 'application/pdf' }));
    return transfer;
  }, files);
  const zone = page.getByRole('group', { name: 'Zona de carga PDF' });
  await zone.dispatchEvent('dragover', { dataTransfer });
  await zone.dispatchEvent('drop', { dataTransfer });
  await dataTransfer.dispose();
}

function testDatabase() {
  const database = new URL(process.env.DATABASE_URL ?? '');
  if (!['localhost', '127.0.0.1'].includes(database.hostname) || !database.pathname.includes('test')) {
    throw new Error('Las facturas históricas sintéticas requieren una base de prueba local.');
  }
  const requireApi = createRequire(join(__dirname, '../../api/package.json'));
  const { PrismaClient } = requireApi('@prisma/client') as typeof import('../../api/node_modules/@prisma/client');
  return new PrismaClient();
}

async function setup(extraOrders = 0) {
  const api = await apiAs('GERENCIA');
  try {
    const label = 'Proveedor PDF sintético';
    const existing = await api.list<Schemas['Supplier']>(`/suppliers?search=${issuerTaxId}`);
    const supplier = existing.data.find(({ name }) => name === label) ??
      await api.send<Schemas['Supplier']>('POST', '/suppliers', { code: 'PROV-PDF-DEMO', name: label, taxId: '30-00000000-7' }, uid());
    const work = await byCode<Schemas['Work']>(api, '/works', 'OBR-DEMO-01');
    const material = await byCode<Schemas['Material']>(api, '/materials', 'CEM-001');
    const destination = (await api.list<Schemas['Location']>('/locations')).data.find(({ workId }) => workId === work.id)!;
    const createOrder = (supplierId: string) => api.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId: work.id, supplierId, destinationId: destination.id, currency: 'ARS', taxBasis: 'EXCLUDED',
      lines: [{ materialId: material.id, quantity: '3', baseQuantity: '1', unitPrice: '100' }],
    }, uid());
    const order = await createOrder(supplier.id);
    const orders = [order];
    for (let i = 0; i < extraOrders; i++) orders.push(await createOrder(supplier.id));
    return { order, orders, supplier };
  } finally {
    await api.dispose();
  }
}

async function observeWorkers(page: Page) {
  await page.addInitScript(() => {
    const OriginalWorker = window.Worker;
    const record = { urls: [] as string[], terminated: 0 };
    Object.assign(window, { invoicePdfWorkerRecord: record });
    window.Worker = class extends OriginalWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        record.urls.push(String(url));
      }
      terminate() {
        record.terminated++;
        super.terminate();
      }
    };
  });
}

const workers = (page: Page) => page.evaluate(() =>
  (window as Window & { invoicePdfWorkerRecord?: { urls: string[]; terminated: number } }).invoicePdfWorkerRecord);

test('1440 px: carga múltiple, privacidad, confirmación consolidada y copias deduplicadas', async ({ page }, info) => {
  const { order, orders, supplier } = await setup(10);
  const lastOrder = orders.at(-1)!;
  const api = await apiAs('GERENCIA');
  const db = testDatabase();
  const matchedNumber = 9821;
  const unmatchedNumber = 9822;
  const recordedAt = new Date('2021-04-10T12:00:00Z');
  const historicalWork = 'Obra histórica sintética PDF';
  const originalSupplier = 'Nombre de proveedor en CEO Obras';
  try {
    const archive = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { number: 7322 } });
    for (const archiveNumber of [matchedNumber, unmatchedNumber]) {
      await db.historicalPurchaseOrder.create({ data: {
        sourceId: `e2e-invoice-pdf-${archiveNumber}`, number: archiveNumber, supplierName: originalSupplier, workName: historicalWork,
        supplierId: archiveNumber === matchedNumber ? supplier.id : null, recordedAt,
        sourceData: archive.sourceData as object, importedById: archive.importedById,
      } });
    }
    for (const number of ['PDF-ASOCIADA-01', 'PDF-ASOCIADA-02']) {
      await api.send('POST', '/purchase-invoices', {
        number, supplierId: supplier.id, amount: null, currency: null,
        links: [{ orderType: 'OPERATIONAL', orderId: lastOrder.id, allocatedAmount: null }],
      }, uid());
    }
    expect((await api.get<Schemas['OrderDetail']>(`/purchase-orders/${lastOrder.id}`)).invoiceNumber).toBeNull();
  } finally {
    await db.$disconnect();
    await api.dispose();
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await observeWorkers(page);
  await login(page, 'COMPRAS');
  await page.goto(`/ordenes/${order.id}`);
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();

  const traffic: { url: string; method: string; body: string; contentType?: string }[] = [];
  page.context().on('request', (request) => traffic.push({
    url: request.url(), method: request.method(), body: request.postData() ?? '', contentType: request.headers()['content-type'],
  }));
  await dropFiles(page, ['primera-pagina', 'copias', 'pagina-posterior', 'pie-pequeno', 'sin-qr', 'dos-comprobantes', 'danado']);
  await expect(row(page, 'primera-pagina')).toContainText('00004-00012001');
  await expect(row(page, 'copias')).toContainText('00004-00012001');
  await expect(row(page, 'pagina-posterior')).toContainText('00004-00012002');
  await expect(row(page, 'pie-pequeno')).toContainText('00004-00012003');
  await expect(row(page, 'sin-qr')).toContainText('No se encontró un QR fiscal legible');
  await expect(row(page, 'dos-comprobantes')).toContainText('distintos comprobantes');
  await expect(row(page, 'danado')).toContainText('dañado');
  expect(traffic.filter(({ method }) => method !== 'GET')).toEqual([]);
  const origin = new URL(page.url()).origin;
  const workerRequests = (await workers(page))!;
  expect(workerRequests.urls).toHaveLength(7);
  expect(workerRequests.urls.every((url) => new URL(url, page.url()).href.startsWith(`${origin}/_next/static/`))).toBe(true);
  await expect.poll(async () => (await workers(page))?.terminated).toBe(7);
  await capture(page, info, '1440-carga-multiple');

  await review(page, 'dos-comprobantes');
  await expect(page.getByLabel('Comprobante para revisar').locator('option')).toHaveCount(3);
  await expect(page.getByLabel('Número de factura', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar revisión', exact: true }).click();

  await review(page, 'primera-pagina');
  await expect(page.getByText(supplier.name, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('Número de factura', { exact: true })).toHaveValue('00004-00012001');
  await expect(page.getByLabel('Importe total', { exact: true })).toHaveValue(/125000[,.]50?/);
  await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveValue('');
  const picker = page.getByRole('region', { name: 'Órdenes del proveedor' });
  const search = page.getByLabel('Número de OC para vincular');
  const newest = picker.locator('section').filter({ has: page.getByRole('button', { name: `Agregar OC-${lastOrder.number}`, exact: true }) });
  await expect(picker.locator('section').first()).toContainText(`OC-${lastOrder.number} · Operativa`);
  await expect(picker.locator('section')).toHaveCount(10);
  await expect(newest).toContainText(formatDate(lastOrder.createdAt));
  await expect(newest).toContainText(lastOrder.work!.name);
  await expect(newest).toContainText('2 en total');
  await expect(newest).toContainText('PDF-ASOCIADA-01');
  await expect(newest).toContainText('PDF-ASOCIADA-02');
  await expect(picker.getByText('Sin facturas asociadas', { exact: true })).toHaveCount(9);
  await capture(page, info, '1440-ordenes-y-facturas');
  const queriedOrders = traffic.map(({ url }) => new URL(url)).filter(({ pathname, searchParams }) =>
    pathname.endsWith('/purchase-invoices') && searchParams.has('orderId')).map(({ searchParams }) => searchParams.get('orderId'));
  expect(queriedOrders.filter((id) => id !== order.id).sort()).toEqual(orders.slice(1).map(({ id }) => id).sort());
  await newest.getByRole('button', { name: `Agregar OC-${lastOrder.number}`, exact: true }).click();
  await picker.getByRole('button', { name: 'Siguiente' }).click();
  await expect(picker.getByText('Página 2 de 2', { exact: false })).toBeVisible();
  await expect(page.getByText('OC seleccionadas: 2', { exact: true })).toBeVisible();
  await search.fill(`OC-${lastOrder.number}`);
  const remove = picker.getByRole('button', { name: `Quitar OC-${lastOrder.number} de la selección`, exact: true });
  await remove.click();
  await expect(page.getByText('OC seleccionadas: 1', { exact: true })).toBeVisible();
  await picker.getByRole('button', { name: `Agregar OC-${lastOrder.number}`, exact: true }).click();
  const oldSearch = (url: URL) => url.pathname.endsWith('/purchase-orders') && url.searchParams.get('number') === String(order.number);
  let releaseSearch = () => {};
  const waitingSearch = new Promise<void>((resolve) => { releaseSearch = resolve; });
  await page.route(oldSearch, async (route) => {
    await waitingSearch;
    await route.continue().catch(() => {});
  }, { times: 1 });
  await Promise.all([page.waitForRequest((request) => oldSearch(new URL(request.url()))), search.fill(String(order.number))]);
  await expect(picker.locator('section')).toHaveCount(0);
  await page.getByLabel('Origen de la OC').selectOption('HISTORICAL');
  await search.clear();
  releaseSearch();
  await expect(picker.getByRole('button', { name: `Agregar OC-${matchedNumber}`, exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: `Agregar OC-${unmatchedNumber}`, exact: true })).toHaveCount(0);
  await expect(picker).toContainText('Fecha de registro');
  await expect(picker).toContainText(historicalWork);
  await expect(picker).toContainText(formatDate(recordedAt.toISOString()));
  await picker.getByRole('button', { name: `Agregar OC-${matchedNumber}`, exact: true }).click();
  await search.fill(String(unmatchedNumber));
  await expect(picker).toContainText(originalSupplier);
  await expect(picker).toContainText('Proveedor sin vincular. Verificá');
  await expect(page.getByText('OC seleccionadas: 3', { exact: true })).toBeVisible();
  await picker.getByRole('button', { name: `Agregar OC-${unmatchedNumber}`, exact: true }).click();
  await expect(page.getByText('OC seleccionadas: 4', { exact: true })).toBeVisible();
  await dropFiles(page, ['primera-pagina']);
  await expect(page.getByText('primera-pagina.pdf', { exact: true })).toHaveCount(1);
  await expect(chooser(page)).toBeDisabled();
  await capture(page, info, '1440-revision');
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await expect(page.getByText('Facturas procesadas: 1 de 7', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Revisión de copias.pdf' })).toBeFocused();
  await expect(row(page, 'copias')).toContainText('Posible duplicado');
  await expect(page.getByText('Registrada', { exact: true })).toBeVisible();
  await capture(page, info, '1440-confirmacion');
  await page.getByRole('button', { name: 'Elegir factura 00004-00012001' }).click();
  await expect(page.getByText('Pago informativo', { exact: true }).last().locator('..')).toContainText('No informado');

  expect(traffic.every(({ url }) => new URL(url).origin === origin)).toBe(true);
  expect(traffic.every(({ body, url, contentType }) => !/multipart|application\/pdf/i.test(contentType ?? '') &&
    !/%PDF|JVBER|codAut|nroDocRec|70417054367476|20999999991|\/fe\/qr\//.test(body + url))).toBe(true);
  const writes = traffic.filter(({ method }) => method !== 'GET');
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ method: 'POST', url: `${origin}/api/v1/purchase-invoices` });
  expect(JSON.parse(writes[0].body)).toEqual({
    supplierId: supplier.id, issuerTaxId, number: '00004-00012001', amount: expect.stringMatching(/^125000\.50?$/),
    documentType: 1, issuedAt: '2026-12-01', currency: 'ARS',
    links: [{ orderType: 'OPERATIONAL', orderId: order.id, allocatedAmount: null },
      { orderType: 'OPERATIONAL', orderId: lastOrder.id, allocatedAmount: null },
      { orderType: 'HISTORICAL', orderId: expect.any(String), allocatedAmount: null },
      { orderType: 'HISTORICAL', orderId: expect.any(String), allocatedAmount: null }],
  });
});

test('390 px: cancela durante la lectura, libera el worker y usa la alternativa manual', async ({ page }, info) => {
  const { order, supplier } = await setup();
  await page.setViewportSize({ width: 390, height: 844 });
  await observeWorkers(page);
  let resumeWorker = () => {};
  const pendingWorker = new Promise<void>((resolve) => { resumeWorker = resolve; });
  await page.route('**/_next/static/media/*.mjs', async (route) => {
    // Pause worker delivery to cancel while the loading task owns the worker.
    await pendingWorker;
    await route.continue().catch(() => {});
  }, { times: 1 });
  await login(page, 'COMPRAS');
  await page.goto('/administracion');
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url());
  });
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  await chooser(page).setInputFiles([fixture('copias'), fixture('pagina-posterior')]);
  await expect.poll(async () => (await workers(page))?.urls.length).toBe(1);
  await page.getByRole('button', { name: 'Cancelar procesamiento' }).click();
  resumeWorker();
  await expect.poll(async () => (await workers(page))?.terminated).toBe(1);
  await expect(page.getByText('copias.pdf', { exact: true })).toHaveCount(0);
  await chooser(page).setInputFiles([fixture('proveedor-desconocido'), fixture('sin-qr')]);
  await expect(row(page, 'proveedor-desconocido')).toContainText('Requiere completar datos');
  await review(page, 'proveedor-desconocido');
  await expect(page.getByLabel('Proveedor de la factura')).toBeVisible();
  await expect(page.getByLabel('CUIT del emisor')).toHaveValue('20123456786');
  await capture(page, info, '390-proveedor-manual');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await review(page, 'sin-qr');
  await expect(page.getByLabel('Importe total', { exact: true })).toHaveValue('');
  const supplierField = page.getByLabel('Proveedor de la factura');
  await supplierField.fill(supplier.name);
  await page.getByRole('option').filter({ hasText: supplier.name }).click();
  const picker = page.getByRole('region', { name: 'Órdenes del proveedor' });
  await picker.getByRole('button', { name: `Agregar OC-${order.number}`, exact: true }).click();
  await expect(page.getByText('OC seleccionadas: 1', { exact: true })).toBeVisible();
  await supplierField.fill('Corralón Demo Sur');
  await page.getByRole('option').filter({ hasText: 'Corralón Demo Sur' }).click();
  await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: `Agregar OC-${order.number}`, exact: true })).toHaveCount(0);
  await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveCount(0);
  await capture(page, info, '390-cambio-de-proveedor');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByText('Facturas procesadas: 0 de 2', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('360 px: detecta CUIT incompatible desde una OC y respeta los perfiles', async ({ page }, info) => {
  const { order, supplier } = await setup();
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page, 'COMPRAS');
  await page.goto(`/ordenes/${order.id}`);
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  await chooser(page).setInputFiles([fixture('proveedor-desconocido'), fixture('pie-pequeno')]);
  await review(page, 'proveedor-desconocido');
  await expect(page.getByText(/El CUIT del QR no corresponde a OC-/)).toBeVisible();
  await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveCount(0);
  let releaseReferences = () => {};
  const waitingReferences = new Promise<void>((resolve) => { releaseReferences = resolve; });
  await page.route((url) => url.pathname.endsWith('/purchase-invoices') && url.searchParams.get('orderId') === order.id, async (route) => {
    await waitingReferences;
    await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Consulta fallida' } } });
  }, { times: 1 });
  await page.getByLabel('Proveedor de la factura').fill(supplier.name);
  await page.getByRole('option').filter({ hasText: supplier.name }).click();
  const orderCard = page.getByRole('region', { name: 'Órdenes del proveedor' }).locator('section')
    .filter({ has: page.getByRole('button', { name: `Agregar OC-${order.number}`, exact: true }) });
  await expect(orderCard).toContainText('Consultando facturas asociadas');
  releaseReferences();
  await expect(orderCard).toContainText('No se pudieron consultar las facturas asociadas');
  await orderCard.getByRole('button', { name: 'Reintentar', exact: true }).click();
  await expect(orderCard).toContainText('Sin facturas asociadas');
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await expect(page.getByText('El CUIT del emisor no corresponde al proveedor seleccionado.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Revisión de proveedor-desconocido.pdf' })).toBeVisible();
  await expect(page.getByText('Facturas procesadas: 0 de 2', { exact: true })).toBeVisible();
  await capture(page, info, '360-cuit-incompatible');

  await page.context().clearCookies();
  await login(page, 'ADMINISTRACION');
  await page.goto('/administracion');
  await expect(page.getByRole('heading', { name: 'Factura y pago informativo' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cargar PDF', exact: true })).toHaveCount(0);
  await page.context().clearCookies();
  await login(page, 'JEFE_OBRA');
  await page.goto(`/ordenes/${order.id}`);
  await expect(page.getByRole('heading', { name: `OC-${order.number}`, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Facturas', exact: true })).toHaveCount(0);
});

test('elige una coincidencia histórica sin proveedor, y vincula la OC sin cambiar importe ni pago', async ({ page }) => {
  const { supplier } = await setup();
  const db = testDatabase();
  const api = await apiAs('COMPRAS');
  try {
    const actor = await api.get<{ id: string }>('/auth/me');
    const order = (await api.list<Schemas['HistoricalOrderListItem']>('/historical-purchase-orders?number=7322')).data[0];
    const saved = await db.purchaseInvoice.create({
      data: { number: '4-12002', numberKey: '4-12002', issuerTaxId, amount: '19.25', currency: 'USD',
        supplierName: 'Emisor histórico sintético', paymentStatus: 'PAID', createdById: actor.id, changedById: actor.id },
    });
    await login(page, 'COMPRAS');
    await page.goto(`/ordenes/historicas/${order.id}`);
    await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
    await chooser(page).setInputFiles(fixture('pagina-posterior'));
    await expect(row(page, 'pagina-posterior')).toContainText('Posible duplicado');
    await review(page, 'pagina-posterior');
    await page.getByRole('button', { name: 'Elegir factura 4-12002', exact: true }).click();
    await expect(page.getByText('USD 19,25', { exact: true })).toBeVisible();
    await expect(page.getByText('Pagado', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Importe total', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Origen de la OC')).toHaveValue('HISTORICAL');
    await expect(page.getByLabel('Asignado a OC-7322 · Histórica')).toHaveCount(0);
    await page.getByLabel('Número de OC para vincular').fill('7322');
    await page.getByRole('button', { name: 'Agregar OC-7322', exact: true }).click();
    await expect(page.getByLabel('Asignado a OC-7322 · Histórica')).toHaveValue('');
    await page.getByRole('button', { name: 'Confirmar vinculación', exact: true }).click();
    await expect(page.getByText('Registrada', { exact: true })).toBeVisible();
    await expect(page.getByText('Facturas procesadas: 1 de 1', { exact: true })).toBeVisible();
    await expect(page.getByText('Facturas registradas', { exact: true }).locator('..')).toContainText('4-12002');
    const result = await api.list<Schemas['PurchaseInvoiceListItem']>(`/purchase-invoices?issuerTaxId=${issuerTaxId}&number=00004-00012002`);
    expect(result.total).toBe(1);
    expect(result.data[0]).toMatchObject({ id: saved.id, amount: '19.25', currency: 'USD', paymentStatus: 'PAID',
      supplierId: supplier.id, links: [{ orderId: order.id, allocatedAmount: null }] });
  } finally {
    await db.$disconnect();
    await api.dispose();
  }
});

test('390 px: revisa la OC del nombre sin QR fiscal, cambia de proveedor y cancela sin escrituras', async ({ page }, info) => {
  const { order, supplier } = await setup();
  const db = testDatabase();
  try {
    await db.purchaseOrder.update({ where: { id: order.id }, data: { number: 1641 } });
  } finally {
    await db.$disconnect();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'COMPRAS');
  await page.goto('/administracion');
  const writes: string[] = [];
  const exactQueries: URL[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url());
    const url = new URL(request.url());
    if (/\/(historical-)?purchase-orders$/.test(url.pathname) && url.searchParams.get('pageSize') === '1') exactQueries.push(url);
  });
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  const name = 'Factura 00004-00016410 - OC 1641';
  await chooser(page).setInputFiles(textPdf(`${name}.pdf`, [['Factura 00004-00016410', 'Remito 1642', 'Total: 1643.00']]));
  await review(page, name);
  const references = page.getByRole('region', { name: 'OC encontradas en el PDF' });
  await expect(references.getByRole('listitem')).toHaveText(['OC-1641 · Nombre del archivo']);
  await expect(page.getByLabel('Número de factura', { exact: true })).toHaveValue('');
  await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
  expect(exactQueries).toEqual([]);

  const supplierField = page.getByLabel('Proveedor de la factura');
  await supplierField.fill(supplier.name);
  await page.getByRole('option').filter({ hasText: supplier.name }).click();
  const suggestions = page.getByRole('region', { name: 'Sugerencias de vinculación de OC' });
  await suggestions.getByRole('button', { name: 'Agregar OC-1641 · Operativa', exact: true }).click();
  await expect(page.getByLabel('Asignado a OC-1641 · Operativa')).toHaveValue('');
  await capture(page, info, '390-sugerencia-desde-nombre');
  await supplierField.fill('Corralón Demo Sur');
  await page.getByRole('option').filter({ hasText: 'Corralón Demo Sur' }).click();
  await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
  await expect(suggestions).toContainText('OC-1641 corresponde a otro proveedor');
  await expect(suggestions.getByRole('button', { name: /Agregar OC/ })).toHaveCount(0);
  await expect(page.getByLabel('Asignado a OC-1641 · Operativa')).toHaveCount(0);
  await suggestions.getByRole('button', { name: 'Descartar sugerencias' }).click();
  await expect(suggestions).toHaveCount(0);
  await expect(page.getByLabel('Número de OC para vincular')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByText('Facturas procesadas: 0 de 1', { exact: true })).toBeVisible();
  expect(exactQueries.map((url) => url.searchParams.get('number'))).toEqual(['1641', '1641']);
  expect(writes).toEqual([]);
});

test('360 px: confirma una sola factura de tres páginas con sugerencias seleccionadas y asignaciones nulas', async ({ page }, info) => {
  const { order, orders: [, second], supplier } = await setup(1);
  const db = testDatabase();
  const api = await apiAs('COMPRAS');
  try {
    const archive = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { number: 7322 } });
    const historical = await db.historicalPurchaseOrder.create({ data: {
      sourceId: `e2e-invoice-pdf-collision-${order.number}`, number: order.number, supplierName: 'Proveedor original sintético',
      workName: 'Obra histórica sintética', supplierId: null, recordedAt: archive.recordedAt,
      sourceData: archive.sourceData as object, importedById: archive.importedById,
    } });
    const missingNumber = 2147483600;
    const invoiceNumber = '00008-00064531';
    await page.setViewportSize({ width: 360, height: 800 });
    await login(page, 'COMPRAS');
    await page.goto('/administracion');
    const writes: { url: string; body: unknown }[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push({ url: request.url(), body: request.postDataJSON() });
    });
    await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
    await chooser(page).setInputFiles(textPdf('Consolidada.pdf', [
      [`Factura ${invoiceNumber}`, `No OC: ${order.number}`, 'OC:', '12345678'],
      [`Orden de Compra: ${second.number}`, `OC: ${order.number}`, `N ORDEN ${missingNumber}`],
      [`///ORDEN ${second.number}`, `OC-${order.number}`, 'CAE: 12345678912345'],
    ]));
    await review(page, 'Consolidada');
    const references = page.getByRole('region', { name: 'OC encontradas en el PDF' });
    await expect(references.getByRole('listitem')).toHaveText(
      [order.number, second.number, missingNumber].map((number) => `OC-${number} · Texto del PDF`));
    await page.getByLabel('Proveedor de la factura').fill(supplier.name);
    await page.getByRole('option').filter({ hasText: supplier.name }).click();
    const suggestions = page.getByRole('region', { name: 'Sugerencias de vinculación de OC' });
    await expect(suggestions).toContainText(`No se encontró la OC-${missingNumber}`);
    await expect(suggestions).toContainText(`Hay dos órdenes con el número ${order.number}`);
    await expect(suggestions).toContainText('Proveedor original sintético');
    await expect(suggestions).toContainText('Obra histórica sintética');
    await expect(suggestions).toContainText(order.work!.name);
    await expect(suggestions).toContainText('Proveedor sin vincular');
    await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
    await suggestions.getByRole('checkbox', { name: `Seleccionar OC-${order.number} · Histórica`, exact: true }).check();
    await suggestions.getByRole('checkbox', { name: `Seleccionar OC-${second.number} · Operativa`, exact: true }).check();
    await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
    await suggestions.getByRole('button', { name: 'Agregar OC seleccionadas (2)', exact: true }).click();
    await expect(page.getByText('OC seleccionadas: 2', { exact: true })).toBeVisible();
    await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveCount(0);
    await expect(page.getByLabel(`Asignado a OC-${order.number} · Histórica`)).toHaveValue('');
    await expect(page.getByLabel(`Asignado a OC-${second.number} · Operativa`)).toHaveValue('');
    await page.getByLabel('Número de factura', { exact: true }).fill(invoiceNumber);
    await page.getByLabel('Importe total', { exact: true }).fill('1500,25');
    await page.getByLabel('Moneda de factura').fill('ARS');
    await capture(page, info, '360-sugerencias-consolidadas');
    expect(writes).toEqual([]);
    const associations = [
      { orderType: 'HISTORICAL', orderId: historical.id, allocatedAmount: null },
      { orderType: 'OPERATIONAL', orderId: second.id, allocatedAmount: null },
    ];
    await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
    await expect(page.getByText('Facturas procesadas: 1 de 1', { exact: true })).toBeVisible();
    expect(writes).toEqual([{ url: expect.stringMatching(/\/purchase-invoices$/),
      body: expect.objectContaining({ number: invoiceNumber, amount: '1500.25', links: associations }) }]);
    const saved = await api.list<Schemas['PurchaseInvoiceListItem']>(`/purchase-invoices?number=${invoiceNumber}`);
    expect(saved.total).toBe(1);
    expect(saved.data[0]).toMatchObject({ amount: '1500.25', links: expect.arrayContaining(
      associations.map((association) => expect.objectContaining(association))) });
    expect(saved.data[0].links).toHaveLength(2);
  } finally {
    await db.$disconnect();
    await api.dispose();
  }
});

test('360 px: registra una sola factura desde el texto, conserva la edición y reconoce el duplicado', async ({ page }, info) => {
  const { order, supplier } = await setup();
  const number = '0004-00007131';
  const name = `Factura sintética - OC ${order.number}`;
  const pdf = fiscalPdf(name, number, '30-00000000-7');
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page, 'COMPRAS');
  await page.goto('/administracion');
  const writes: { url: string; body: unknown }[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push({ url: request.url(), body: request.postDataJSON() });
  });
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  await chooser(page).setInputFiles(pdf);
  await expect(row(page, name)).toContainText(supplier.name);
  await expect(row(page, name)).toContainText(number);
  await expect(row(page, name)).toContainText('1094592.08');
  await expect(row(page, name)).toContainText('El QR no contiene una URL fiscal válida.');

  const exactOrder = (url: URL) => url.pathname.endsWith('/purchase-orders') &&
    url.searchParams.get('number') === String(order.number) && url.searchParams.get('pageSize') === '1';
  let releaseOrders = () => {};
  const waitingOrders = new Promise<void>((resolve) => { releaseOrders = resolve; });
  await page.route(exactOrder, async (route) => {
    await waitingOrders;
    await route.continue().catch(() => {});
  }, { times: 1 });
  await Promise.all([page.waitForRequest((request) => exactOrder(new URL(request.url()))), review(page, name)]);
  await expect(page.getByText('Datos sugeridos desde el texto del PDF. Verificá antes de registrar.')).toBeVisible();
  await expect(page.getByLabel('Comprobante para revisar')).toHaveCount(0);
  await expect(page.getByLabel('Proveedor de la factura')).toHaveValue(supplier.name);
  await expect(page.getByLabel('Número de factura', { exact: true })).toHaveValue(number);
  await expect(page.getByLabel('CUIT del emisor')).toHaveValue(issuerTaxId);
  await expect(page.getByLabel('Fecha de emisión')).toHaveValue('2026-12-02');
  await expect(page.getByLabel('Tipo de comprobante')).toHaveValue('1');
  const amount = page.getByLabel('Importe total', { exact: true });
  const currency = page.getByLabel('Moneda de factura');
  await expect(amount).toHaveValue('1094592,08');
  await expect(currency).toHaveValue('');
  await amount.fill('1094592,09');
  await currency.fill('ARS');
  releaseOrders();
  const suggestions = page.getByRole('region', { name: 'Sugerencias de vinculación de OC' });
  const add = suggestions.getByRole('button', { name: `Agregar OC-${order.number} · Operativa`, exact: true });
  await expect(add).toBeVisible();
  await expect(amount).toHaveValue('1094592,09');
  await expect(currency).toHaveValue('ARS');
  await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
  await add.click();
  await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveValue('');
  await capture(page, info, '360-precarga-textual');
  expect(writes).toEqual([]);
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await expect(page.getByText('Facturas procesadas: 1 de 1', { exact: true })).toBeVisible();
  expect(writes).toEqual([{ url: expect.stringMatching(/\/purchase-invoices$/), body: {
    supplierId: supplier.id, number, issuerTaxId, issuedAt: '2026-12-02', documentType: 1, amount: '1094592.09', currency: 'ARS',
    links: [{ orderType: 'OPERATIONAL', orderId: order.id, allocatedAmount: null }],
  } }]);

  await chooser(page).setInputFiles(pdf);
  await expect(row(page, name)).toContainText('Posible duplicado');
  await review(page, name);
  await expect(page.getByRole('button', { name: `Elegir factura ${number}` })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(writes).toHaveLength(1);
});

test('390 px: exige elegir proveedor si el CUIT textual no coincide o es ambiguo y permite cancelar sin escrituras', async ({ page }, info) => {
  const { order, supplier } = await setup();
  const name = `Factura de emisor sin coincidencia - OC ${order.number}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'COMPRAS');
  await page.goto('/administracion');
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url());
  });
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  await chooser(page).setInputFiles(fiscalPdf(name, '0004-00007132', '20-12345678-6', '30-00000000-7', '1.094.592,09'));
  await expect(row(page, name)).toContainText('A confirmar');
  await review(page, name);
  await expect(page.getByText('Elegí el proveedor y confirmá el CUIT.')).toBeVisible();
  const supplierField = page.getByLabel('Proveedor de la factura');
  await expect(supplierField).toHaveValue('');
  await expect(page.getByLabel('CUIT del emisor')).toHaveValue('20123456786');
  await expect(page.getByLabel('Importe total', { exact: true })).toHaveValue('');
  await expect(page.getByText(/El PDF contiene valores distintos para el importe total/)).toBeVisible();
  await expect(page.getByLabel('Moneda de factura')).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Sugerencias de vinculación de OC' })).toHaveCount(0);
  await supplierField.fill(supplier.name);
  await page.getByRole('option').filter({ hasText: supplier.name }).click();
  await expect(page.getByText('OC seleccionadas: 0', { exact: true })).toBeVisible();
  await capture(page, info, '390-precarga-proveedor-manual');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByText('Facturas procesadas: 0 de 1', { exact: true })).toBeVisible();

  const db = testDatabase();
  try {
    // Simula un segundo proveedor histórico con la misma identificación, almacenada con otro formato.
    await db.supplier.create({ data: { name: 'Otro proveedor PDF sintético', code: 'PROV-PDF-ALTERNATIVO',
      taxId: '30.00000000.7' } });
    const ambiguous = 'Factura de proveedor ambiguo';
    await chooser(page).setInputFiles(fiscalPdf(ambiguous, '0004-00007133', '30-00000000-7'));
    await expect(row(page, ambiguous)).toContainText('A confirmar');
    await review(page, ambiguous);
    await expect(page.getByText('Varios proveedores coinciden por CUIT. Elegí el correcto.')).toBeVisible();
    await expect(page.getByLabel('Proveedor de la factura')).toHaveValue('');
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  } finally {
    await db.supplier.deleteMany({ where: { code: 'PROV-PDF-ALTERNATIVO' } });
    await db.$disconnect();
  }
  expect(writes).toEqual([]);
});

import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { Schemas } from '../lib/api';
import { apiAs, byCode, login, uid } from './helpers';

const issuerTaxId = '30000000007';
const fixture = (name: string) => join(__dirname, 'fixtures', 'invoice-pdf', `${name}.pdf`);
const chooser = (page: Page) => page.getByLabel('Seleccionar facturas PDF');
const row = (page: Page, name: string) => page.locator('section.card')
  .filter({ has: page.locator('strong').filter({ hasText: new RegExp(`^${name}\\.pdf$`) }) })
  .filter({ has: page.getByRole('button', { name: `Revisar ${name}.pdf`, exact: true }) }).last();
const review = (page: Page, name: string) => page.getByRole('button', { name: `Revisar ${name}.pdf`, exact: true }).click();

async function capture(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

async function setup() {
  const api = await apiAs('GERENCIA');
  try {
    const label = 'Proveedor PDF sintético';
    const existing = await api.list<Schemas['Supplier']>(`/suppliers?search=${issuerTaxId}`);
    const supplier = existing.data.find(({ name }) => name === label) ??
      await api.send<Schemas['Supplier']>('POST', '/suppliers', { code: 'PROV-PDF-DEMO', name: label, taxId: '30-00000000-7' }, uid());
    const work = await byCode<Schemas['Work']>(api, '/works', 'OBR-DEMO-01');
    const material = await byCode<Schemas['Material']>(api, '/materials', 'CEM-001');
    const destination = (await api.list<Schemas['Location']>('/locations')).data.find(({ workId }) => workId === work.id)!;
    const order = await api.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId: work.id, supplierId: supplier.id, destinationId: destination.id, currency: 'ARS', taxBasis: 'EXCLUDED',
      lines: [{ materialId: material.id, quantity: '3', baseQuantity: '1', unitPrice: '100' }],
    }, uid());
    return { order, supplier };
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
  const { order, supplier } = await setup();
  await page.setViewportSize({ width: 1440, height: 960 });
  await observeWorkers(page);
  await login(page, 'COMPRAS');
  await page.goto(`/ordenes/${order.id}`);
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();

  const traffic: { url: string; method: string; body: string; contentType?: string }[] = [];
  page.context().on('request', (request) => traffic.push({
    url: request.url(), method: request.method(), body: request.postData() ?? '', contentType: request.headers()['content-type'],
  }));
  await chooser(page).setInputFiles(['primera-pagina', 'copias', 'pagina-posterior', 'pie-pequeno', 'sin-qr', 'dos-comprobantes', 'danado']
    .map(fixture));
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
  await page.getByText('Buscar otras OC del proveedor').click();
  await page.getByLabel('Origen de la OC').selectOption('HISTORICAL');
  await page.getByLabel('Número de OC para vincular').fill('7322');
  await page.getByRole('button', { name: 'Agregar OC-7322', exact: true }).click();
  await capture(page, info, '1440-revision');
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await expect(row(page, 'copias')).toContainText('Posible duplicado');
  await expect(page.getByText('Registrada', { exact: true })).toBeVisible();
  await capture(page, info, '1440-confirmacion');
  await review(page, 'copias');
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
      { orderType: 'HISTORICAL', orderId: expect.any(String), allocatedAmount: null }],
  });
});

test('390 px: cancela durante la lectura, libera el worker y usa la alternativa manual', async ({ page }, info) => {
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
  expect(writes).toEqual([]);
});

test('360 px: detecta CUIT incompatible desde una OC y respeta los perfiles', async ({ page }, info) => {
  const { order, supplier } = await setup();
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page, 'COMPRAS');
  await page.goto(`/ordenes/${order.id}`);
  await page.getByRole('button', { name: 'Cargar PDF', exact: true }).click();
  await chooser(page).setInputFiles(fixture('proveedor-desconocido'));
  await review(page, 'proveedor-desconocido');
  await expect(page.getByText(/El CUIT del QR no corresponde a OC-/)).toBeVisible();
  await expect(page.getByLabel(`Asignado a OC-${order.number} · Operativa`)).toHaveCount(0);
  await page.getByLabel('Proveedor de la factura').fill(supplier.name);
  await page.getByRole('option').filter({ hasText: supplier.name }).click();
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await expect(page.getByText('El CUIT del emisor no corresponde al proveedor seleccionado.')).toBeVisible();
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
  const database = new URL(process.env.DATABASE_URL ?? '');
  if (!['localhost', '127.0.0.1'].includes(database.hostname) || !database.pathname.includes('test')) {
    throw new Error('La factura histórica sintética requiere una base de prueba local.');
  }
  const requireApi = createRequire(join(__dirname, '../../api/package.json'));
  const { PrismaClient } = requireApi('@prisma/client') as typeof import('../../api/node_modules/@prisma/client');
  const db = new PrismaClient();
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
    await expect(page.getByLabel('Asignado a OC-7322 · Histórica')).toHaveValue('');
    await page.getByRole('button', { name: 'Confirmar vinculación', exact: true }).click();
    await expect(page.getByText('Registrada', { exact: true })).toBeVisible();
    const result = await api.list<Schemas['PurchaseInvoiceListItem']>(`/purchase-invoices?issuerTaxId=${issuerTaxId}&number=00004-00012002`);
    expect(result.total).toBe(1);
    expect(result.data[0]).toMatchObject({ id: saved.id, amount: '19.25', currency: 'USD', paymentStatus: 'PAID',
      supplierId: supplier.id, links: [{ orderId: order.id, allocatedAmount: null }] });
  } finally {
    await db.$disconnect();
    await api.dispose();
  }
});

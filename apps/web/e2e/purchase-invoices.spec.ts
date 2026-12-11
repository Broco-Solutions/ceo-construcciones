import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Schemas } from '../lib/api';
import { apiAs, byCode, login, uid } from './helpers';

function visibleText(page: Page, value: string) {
  return page.getByText(value, { exact: true }).and(page.locator(':visible'));
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

async function testOrders() {
  const api = await apiAs('COMPRAS');
  try {
    const work = await byCode<Schemas['Work']>(api, '/works', 'OBR-DEMO-01');
    const supplier = await byCode<Schemas['Supplier']>(api, '/suppliers', 'PROV-DEMO-1');
    const material = await byCode<Schemas['Material']>(api, '/materials', 'CEM-001');
    const destination = (await api.list<Schemas['Location']>('/locations')).data.find(({ workId }) => workId === work.id)!;
    const order = await api.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId: work.id, supplierId: supplier.id, destinationId: destination.id, currency: 'ARS',
      taxBasis: 'EXCLUDED', lines: [{ materialId: material.id, quantity: '3', baseQuantity: '1', unitPrice: '100' }],
    }, `invoice-order-${uid()}`);
    const archiveByNumber = async (number: number) =>
      (await api.list<Schemas['HistoricalOrderListItem']>(`/historical-purchase-orders?number=${number}`)).data[0];
    return { order, archive: await archiveByNumber(7321), unknown: await archiveByNumber(7322), supplier };
  } finally {
    await api.dispose();
  }
}

for (const width of [1440, 390, 360]) {
  test.describe(`Facturas a ${width} px`, () => {
    test.use({ viewport: { width, height: width > 400 ? 960 : 844 }, isMobile: width < 400, hasTouch: width < 400 });
    test('registra una factura consolidada, consulta por OC y actualiza el pago compartido', async ({ page }, testInfo) => {
      const { order, archive } = await testOrders();
      const invoiceNumber = `FC-${uid()}`;
      await login(page, 'COMPRAS');
      await page.goto(`/ordenes/${order.id}`);
      await page.getByRole('button', { name: 'Agregar factura', exact: true }).click();
      await page.getByLabel('Número de factura', { exact: true }).fill(invoiceNumber);
      await page.getByLabel('Importe total', { exact: true }).fill('100.000,00');
      await page.getByLabel('Moneda de factura').fill('ARS');
      await page.getByRole('button', { name: 'Asignar el total a esta OC' }).click();
      await page.getByText('Buscar otras OC del proveedor').click();
      await page.getByLabel('Origen de la OC').selectOption('HISTORICAL');
      await page.getByLabel('Número de OC para vincular').fill(String(archive.number));
      await page.getByRole('button', { name: `Agregar OC-${archive.number}`, exact: true }).click();
      await page.getByLabel(`Asignado a OC-${order.number} · Operativa`).fill('30000');
      await page.getByLabel(`Asignado a OC-${archive.number} · Histórica`).fill('70000');
      await capture(page, testInfo, 'registro-manual');
      await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
      await expect(page.getByRole('heading', { name: `Factura ${invoiceNumber}` })).toBeVisible();
      await expect(visibleText(page, 'OC vinculadas').first().locator('..')).toContainText('2');
      await expect(visibleText(page, 'ARS 100.000,00').first()).toBeVisible();
      await expect(visibleText(page, 'ARS 30.000,00').first()).toBeVisible();
      await capture(page, testInfo, 'consulta-factura');

      await page.goto(`/ordenes/historicas/${archive.id}`);
      await expect(visibleText(page, invoiceNumber)).toBeVisible();
      const historicalRow = page.getByRole(width > 400 ? 'row' : 'button').filter({ has: visibleText(page, invoiceNumber) });
      await expect(historicalRow).toContainText('ARS 70.000,00');
      await expect(page.getByRole('button', { name: /Editar|Recibir|Emitir|Anular/ })).toHaveCount(0);

      await page.context().clearCookies();
      await login(page, 'ADMINISTRACION');
      await page.goto('/administracion');
      await page.getByLabel('Buscar número de factura').fill(invoiceNumber);
      await visibleText(page, invoiceNumber).click();
      await expect(page.getByRole('heading', { name: `Factura ${invoiceNumber}` })).toBeVisible();
      await expect(visibleText(page, `OC-${archive.number} · Histórica`)).toBeVisible();
      await expect(visibleText(page, `OC-${order.number} · Operativa`)).toBeVisible();
      await expect(page.getByRole('button', { name: /Agregar factura|Corregir|Vincular/ })).toHaveCount(0);
      await capture(page, testInfo, 'factura-consolidada');
      await page.getByRole('button', { name: 'Marcar Pagado', exact: true }).click();
      const confirmation = page.getByRole('dialog');
      await expect(confirmation).toContainText('no realiza un pago real');
      await expect(confirmation).toContainText('2 OC vinculadas');
      await confirmation.getByRole('button', { name: 'Confirmar Pagado' }).click();
      await expect(visibleText(page, 'Pagado').first()).toBeVisible();

      const api = await apiAs('COMPRAS');
      try {
        const { data, total } = await api.list<Schemas['PurchaseInvoiceListItem']>(`/purchase-invoices?number=${invoiceNumber}`);
        expect(total).toBe(1);
        expect(data[0]).toMatchObject({ amount: '100000', paymentStatus: 'PAID', orderCount: 2 });
        expect(data[0].links).toEqual(expect.arrayContaining([
          expect.objectContaining({ orderId: order.id, allocatedAmount: '30000' }),
          expect.objectContaining({ orderId: archive.id, allocatedAmount: '70000' }),
        ]));
      } finally {
        await api.dispose();
      }
      await page.context().clearCookies();
      await login(page, 'JEFE_OBRA');
      await page.goto(`/ordenes/${order.id}`);
      await expect(page.getByRole('heading', { name: `OC-${order.number}` })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Facturas', exact: true })).toHaveCount(0);
      await expect(page.getByText(invoiceNumber)).toHaveCount(0);
    });
  });
}

test('elige una factura coincidente y la vincula desde una histórica sin proveedor', async ({ page }) => {
  const { order, unknown, supplier } = await testOrders();
  const number = `ELEGIR-${uid()}`;
  const api = await apiAs('COMPRAS');
  try {
    await api.send('POST', '/purchase-invoices', {
      number, supplierId: supplier.id, amount: '1100.00000001', currency: 'ARS',
      links: [{ orderType: 'OPERATIONAL', orderId: order.id, allocatedAmount: null }],
    }, uid());
  } finally {
    await api.dispose();
  }
  await login(page, 'COMPRAS');
  await page.goto(`/ordenes/historicas/${unknown.id}`);
  await page.getByRole('button', { name: 'Agregar factura', exact: true }).click();
  const picker = page.getByLabel('Proveedor de la factura', { exact: true });
  await picker.fill(supplier.code);
  await page.getByRole('option').filter({ hasText: supplier.code }).click();
  await page.getByLabel('Número de factura', { exact: true }).fill(number);
  await page.getByRole('button', { name: 'Registrar factura', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar facturas coincidentes' }).click();
  await page.getByRole('button', { name: `Elegir factura ${number}` }).click();
  await page.getByRole('button', { name: 'Confirmar vinculación' }).click();
  await expect(page.getByRole('heading', { name: `Factura ${number}` })).toBeVisible();
  const detail = page.locator('section.card').filter({ has: page.getByRole('heading', { name: `Factura ${number}`, exact: true }) });
  await expect(detail.getByText('OC vinculadas', { exact: true }).locator('..')).toContainText('2');
  const verify = await apiAs('COMPRAS');
  try {
    const { data, total } = await verify.list<Schemas['PurchaseInvoiceListItem']>(`/purchase-invoices?number=${number}`);
    expect(total).toBe(1);
    expect(data[0].amount).toBe('1100.00000001');
    expect(data[0].links).toEqual(expect.arrayContaining([
      expect.objectContaining({ orderType: 'OPERATIONAL', orderId: order.id, allocatedAmount: null }),
      expect.objectContaining({ orderType: 'HISTORICAL', orderId: unknown.id, allocatedAmount: null }),
    ]));
    expect((await verify.get<Schemas['HistoricalOrderDetail']>(`/historical-purchase-orders/${unknown.id}`)).supplierId).toBeNull();
  } finally {
    await verify.dispose();
  }
  await page.getByRole('button', { name: 'Corregir o vincular OC' }).click();
  await page.getByLabel('Importe total', { exact: true }).fill('1200,00000001');
  await page.getByRole('button', { name: 'Guardar corrección' }).click();
  await expect(detail.getByText('ARS 1.200,00000001', { exact: true })).toBeVisible();

});

test('la coincidencia cruzada supera filtros operativos anteriores y conserva accesos contextuales', async ({ page }) => {
  const { order } = await testOrders();
  await login(page, 'COMPRAS');
  await page.goto('/ordenes?requestId=pedido-sintetico&status=CANCELLED');
  await expect(page.getByTestId('oc-filter-link')).toBeVisible();
  await page.getByRole('tab', { name: 'Históricas' }).click();
  await page.getByLabel('Proveedor histórico').fill('proveedor sin coincidencia');
  await page.getByLabel('Número de OC').fill(String(order.number));
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Ver coincidencia en Operativas' }).click();
  await expect(visibleText(page, `OC-${order.number}`)).toBeVisible();
  await expect(page.getByTestId('oc-filter-status')).toHaveValue('');
  await page.getByLabel('Número de OC').fill('7321');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Ver coincidencia en Históricas' }).click();
  await expect(visibleText(page, 'OC-7321')).toBeVisible();
  await expect(page.getByLabel('Proveedor histórico')).toHaveValue('');
  await page.goto('/ordenes?requestId=pedido-sintetico');
  await expect(page.getByRole('link', { name: 'pedido', exact: true })).toHaveAttribute('href', '/pedidos/pedido-sintetico');
});

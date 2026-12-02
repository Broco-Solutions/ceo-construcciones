import { expect, test, type Page } from '@playwright/test';
import { apiAs, byCode, chooseOption, login, ORIGIN, uid } from './helpers';
import type { Schemas } from '../lib/api';

const legacy = process.env.TOOLS_E2E_LEGACY === '1';
const path = '/herramientas';
const warehouse = 'Galpón Demo Central';
const work = 'Obra Demo Norte';
const yard = 'Patio Demo';

async function fits(page: Page) {
  const { width, scroll } = await page.evaluate(() => ({
    width: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(width);
}

for (const width of [390, 360]) {
  test(`alta, movimientos, filtros e historial de herramientas a ${width} px`, async ({ page }) => {
    test.skip(legacy);
    await page.setViewportSize({ width, height: 800 });
    await login(page, width === 390 ? 'COMPRAS' : 'GERENCIA');
    await page.goto('/stock');
    await page.getByRole('navigation', { name: 'Secciones de inventario' })
      .getByRole('link', { name: 'Herramientas' }).tap();
    await expect(page.getByRole('heading', { name: 'Herramientas', exact: true })).toBeVisible();
    await fits(page);

    const name = `Taladro móvil ${uid()}${width === 360 ? 'X'.repeat(100) : ''}`;
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Nueva herramienta' }).tap();
    await dialog.getByLabel('Nombre', { exact: true }).fill(name);
    await dialog.getByLabel('Marca o modelo').fill('Bosch');
    await dialog.getByLabel('Número de serie').fill('SER-01');
    await chooseOption(dialog.getByLabel('Ubicación inicial'), { label: warehouse });
    await dialog.getByLabel('Observaciones').fill('Con maletín');
    await fits(page);
    await dialog.getByRole('button', { name: 'Registrar herramienta' }).tap();
    await page.waitForURL('**/herramientas/*');
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();

    const record = page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Historial de movimientos' }) });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^HER-\d+$/);
    await expect(record).toContainText(warehouse);
    await expect(record).toContainText('Sin asignar');
    await expect(history.getByRole('heading', { name: 'Alta', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Entregar', exact: true }).tap();
    await chooseOption(dialog.getByLabel('Ubicación de destino'), { label: work });
    await dialog.getByLabel('Responsable').fill('Juan Pérez');
    await dialog.getByLabel('Observación').fill('Retiro en obra');
    await dialog.getByRole('button', { name: 'Registrar movimiento' }).tap();
    await expect(record).toContainText(work);
    await expect(record).toContainText('Juan Pérez');

    await page.getByRole('button', { name: 'Trasladar', exact: true }).tap();
    await chooseOption(dialog.getByLabel('Ubicación de destino'), { label: yard });
    await expect(dialog.getByLabel('Responsable')).toHaveValue('Juan Pérez');
    await dialog.getByRole('button', { name: 'Registrar movimiento' }).tap();
    await expect(record).toContainText(yard);

    await page.getByRole('button', { name: 'Devolver', exact: true }).tap();
    await chooseOption(dialog.getByLabel('Ubicación de destino'), { label: warehouse });
    await expect(dialog.getByLabel('Responsable')).toBeEmpty();
    await dialog.getByRole('button', { name: 'Registrar movimiento' }).tap();
    await expect(record).toContainText(warehouse);
    await expect(record).toContainText('Sin asignar');

    await page.getByRole('button', { name: 'Cambiar condición', exact: true }).tap();
    await dialog.getByLabel('Condición').selectOption('MALA');
    await dialog.getByLabel('Observación').fill('Mandril dañado');
    await dialog.getByRole('button', { name: 'Registrar movimiento' }).tap();
    await expect(record).toContainText('Mala');
    await expect(record).toContainText(warehouse);
    for (const event of ['Alta', 'Entrega', 'Traslado', 'Devolución', 'Cambio de condición']) {
      await expect(history.getByRole('heading', { name: event, exact: true })).toBeVisible();
    }
    await expect(history).toContainText('Mandril dañado');
    await expect(history).toContainText('Retiro en obra');
    await fits(page);

    const id = new URL(page.url()).pathname.split('/').at(-1);
    await page.goto(path);
    await page.getByLabel('Buscar por nombre o código').fill(name);
    await page.getByLabel('Condición', { exact: true }).selectOption('BUENA');
    await expect(page.getByText('Sin herramientas para mostrar')).toBeVisible();
    await page.getByLabel('Condición', { exact: true }).selectOption('MALA');
    await chooseOption(page.getByLabel('Ubicación', { exact: true }), { label: warehouse });
    await expect(page.locator('main').getByRole('link', { name: new RegExp(name) })).toBeVisible();
    await fits(page);
    await page.locator('main').getByRole('link', { name: new RegExp(name) }).tap();
    await expect(page).toHaveURL(new RegExp(`/herramientas/${id}$`));
  });
}

test.describe('herramientas en escritorio', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test('el Jefe ve sus herramientas en la tabla y la ficha queda en modo lectura', async ({ page }) => {
    test.skip(legacy);
    await login(page, 'GERENCIA');
    const locations = await (await page.request.get('/api/v1/locations')).json();
    const name = `Sierra ${uid()}`;
    const tools = [];
    for (const nameOfLocation of [work, warehouse]) {
      const locationId = locations.data.find((row: { name: string }) => row.name === nameOfLocation).id;
      const response = await page.request.post('/api/v1/tools', {
        headers: { ...ORIGIN, 'Idempotency-Key': uid() },
        data: { name, locationId, condition: 'BUENA' },
      });
      expect(response.status()).toBe(201);
      tools.push((await response.json()).data);
    }
    await page.context().clearCookies();
    await login(page, 'JEFE_OBRA');
    await page.getByRole('button', { name: 'Inventario', exact: true }).click();
    await page.getByRole('navigation', { name: 'Navegación principal' })
      .getByRole('link', { name: 'Herramientas' }).click();
    await page.getByLabel('Buscar por nombre o código').fill(name);
    const table = page.getByRole('table');
    const row = table.getByRole('row').filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(work);
    await expect(page.getByRole('button', { name: 'Nueva herramienta' })).toHaveCount(0);
    await row.getByRole('link', { name: tools[0].code }).click();
    await expect(page.getByRole('heading', { name: 'Historial de movimientos' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Alta', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Entregar|Devolver|Trasladar|Cambiar condición/ })).toHaveCount(0);
    await page.goto(`${path}/${tools[1].id}`);
    await expect(page.locator('main').getByRole('alert')).toContainText(/Herramienta no encontrad/);
    const history = await page.request.get(`/api/v1/tools/${tools[1].id}/history`);
    expect(history.status()).toBe(404);
  });
});

test('el esquema anterior muestra la indisponibilidad y oculta el alta', async ({ page }) => {
  test.skip(!legacy);
  await login(page, 'GERENCIA');
  await page.goto(path);
  await expect(page.locator('main').getByRole('alert')).toContainText('El módulo de herramientas todavía no está habilitado en este entorno.');
  await expect(page.getByRole('button', { name: 'Nueva herramienta' })).toHaveCount(0);
});

test('regresión ID 05: entrega parcial en obra y stock al confirmar una recepción móvil', async ({ page }) => {
  const admin = await apiAs('GERENCIA');
  try {
    const [destination, material, supplier] = await Promise.all([
      byCode<Schemas['Location']>(admin, '/locations', 'OBRA-OBR-DEMO-01'),
      byCode<Schemas['Material']>(admin, '/materials', 'CEM-001'),
      byCode<Schemas['Supplier']>(admin, '/suppliers', 'PROV-DEMO-1'),
    ]);
    const order = await admin.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId: destination.workId, destinationId: destination.id, supplierId: supplier.id,
      currency: 'ARS', taxBasis: 'UNSPECIFIED',
      lines: [{ materialId: material.id, quantity: '2', baseQuantity: '1', unitPrice: '100' }],
    }, uid());
    await admin.send('POST', `/purchase-orders/${order.id}/status`, { status: 'ISSUED' }, uid());
    const stock = async () => Number((await admin.list<Schemas['StockBalance']>(
      `/stock?locationId=${destination.id}&materialId=${material.id}`,
    )).data[0]?.physical ?? 0);
    const initialStock = await stock();

    await page.setViewportSize({ width: 360, height: 800 });
    await login(page, 'JEFE_OBRA');
    await page.goto('/recepciones');
    await page.getByTestId('pending-receipts-ISSUED')
      .getByRole('button', { name: new RegExp(`^OC-${order.number}\\b`) }).tap();
    await expect(page.getByText('Destino de recepción')).toBeVisible();
    await expect(page.getByText(work, { exact: true })).toBeVisible();
    const remito = `REM-${uid()}`;
    await page.getByLabel('N.º de remito').fill(remito);
    await page.getByLabel(/^Cantidad recibida de Cemento portland/).fill('1');
    await fits(page);
    const attempts: { key: string; body: unknown }[] = [];
    await page.route(`**/api/v1/purchase-orders/${order.id}/receipts`, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      attempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (attempts.length > 1) return route.continue();
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort('connectionreset');
    });
    await page.getByRole('button', { name: 'Revisar recepción' }).tap();
    const review = page.getByRole('dialog');
    await expect(review).toContainText(remito);
    await review.getByRole('button', { name: 'Confirmar recepción' }).tap();
    await review.getByRole('button', { name: 'Reintentar', exact: true }).tap();
    await expect(page.getByText('Recepción parcial', { exact: true })).toBeVisible();
    await expect(page.getByTestId('receipt-history').getByText(remito, { exact: false })).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[0].key).toBeTruthy();
    expect(attempts[1]).toEqual(attempts[0]);
    expect(await stock()).toBe(initialStock + 1);
  } finally {
    await admin.dispose();
  }
});

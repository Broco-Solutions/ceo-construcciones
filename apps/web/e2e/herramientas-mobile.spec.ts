import { expect, test, type Page } from '@playwright/test';
import { apiAs, byCode, chooseOption, login, ORIGIN, uid } from './helpers';
import type { Schemas } from '../lib/api';

const legacy = process.env.TOOLS_E2E_LEGACY === '1';
const path = '/herramientas';
const warehouse = 'Galpón Demo Central';
const work = 'Obra Demo Norte';
const yard = 'Patio Demo';

const movementButton = { name: 'Registrar movimiento', exact: true } as const;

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

    const admin = await apiAs('GERENCIA');
    const otherWorkCode = `OBR-TR-${uid()}`;
    const otherWork = `Obra de traslado ${otherWorkCode}`;
    try {
      await admin.send('POST', '/works', { code: otherWorkCode, name: otherWork, status: 'ACTIVE' });
    } finally {
      await admin.dispose();
    }

    const register = record.getByRole('button', movementButton);
    const confirm = dialog.getByRole('button', movementButton);
    const location = dialog.getByLabel('Nueva ubicación');
    const responsible = dialog.getByLabel('Nuevo responsable');
    const condition = dialog.getByLabel('Nueva condición');
    const current = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Estado actual — De dónde sale' }) });
    const summary = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Movimiento a registrar' }) });
    await expect(page.getByRole('button', movementButton)).toHaveCount(1);
    await expect(record.getByRole('button')).toHaveCount(1);

    const id = new URL(page.url()).pathname.split('/').at(-1);
    const movementsPath = `/api/v1/tools/${id}/movements`;
    const attempts: Schemas['ToolMovementInput'][] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === movementsPath) {
        attempts.push(request.postDataJSON());
      }
    });

    const cases = [
      { type: 'DELIVERY', label: 'Entrega', location: work, custodian: 'Omar', condition: 'MALA', observation: 'Retiro en obra' },
      { type: 'DELIVERY', label: 'Entrega', location: work, custodian: 'Juan', condition: 'BUENA' },
      { type: 'RETURN', label: 'Devolución', location: work, custodian: '', condition: 'BUENA' },
      { type: 'DELIVERY', label: 'Entrega', location: work, custodian: 'Omar', condition: 'BUENA' },
      { type: 'TRANSFER', label: 'Traslado', location: otherWork, custodian: 'Omar', condition: 'BUENA' },
      { type: 'RETURN', label: 'Devolución', location: warehouse, custodian: '', condition: 'BUENA' },
      { type: 'TRANSFER', label: 'Traslado', location: yard, custodian: '', condition: 'BUENA' },
      { type: 'CONDITION_CHANGE', label: 'Cambio de condición', location: yard, custodian: '', condition: 'MALA' },
      { type: 'TRANSFER', label: 'Traslado', location: warehouse, custodian: '', condition: 'BUENA', observation: 'Reparada' },
    ] as const;
    let previous: { location: string; custodian: string; condition: 'BUENA' | 'MALA' } =
      { location: warehouse, custodian: '', condition: 'BUENA' };
    const conditionText = { BUENA: 'Buena', MALA: 'Mala' };
    const actor = width === 390 ? 'Compras Demo' : 'Gerencia Demo';

    for (const [index, next] of cases.entries()) {
      await register.tap();
      await expect(dialog).toHaveAccessibleName(`Registrar movimiento — ${name}`);
      await expect(current).toContainText(previous.location);
      await expect(current).toContainText(previous.custodian || 'Sin asignar');
      await expect(current).toContainText(conditionText[previous.condition]);
      await expect(current.locator('input, select, textarea')).toHaveCount(0);
      await expect(location.locator('option:checked')).toContainText(previous.location);
      await expect(responsible).toHaveValue(previous.custodian);
      await expect(condition).toHaveValue(previous.condition);
      await expect(confirm).toBeDisabled();
      if (index === 0) {
        await dialog.getByLabel('Observación').fill('Solo observación');
        await expect(confirm).toBeDisabled();
        await expect(dialog.getByText('Modificá al menos un dato para registrar el movimiento.')).toBeVisible();
      }

      if (next.location !== previous.location) await chooseOption(location, { label: next.location });
      if (next.custodian !== previous.custodian) await responsible.fill(next.custodian);
      if (next.condition !== previous.condition) await condition.selectOption(next.condition);
      if ('observation' in next) await dialog.getByLabel('Observación').fill(next.observation);

      const origin = summary.getByText('Sale de', { exact: true }).locator('..');
      await expect(origin).toContainText(previous.location);
      await expect(origin).toContainText(`Responsable actual: ${previous.custodian || 'Sin asignar'}`);
      const destination = summary.getByText('Pasa a', { exact: true }).locator('..');
      await expect(destination).toContainText(next.location);
      await expect(destination).toContainText(`Nuevo responsable: ${next.custodian || 'Sin asignar'}`);
      await expect(summary).toContainText(`Condición: ${conditionText[previous.condition]} → ${conditionText[next.condition]}`);
      await fits(page);
      expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        await dialog.evaluate((element) => element.clientWidth),
      );

      await expect(confirm).toBeEnabled();
      if (index === 1) {
        await dialog.locator('form').evaluate((form: HTMLFormElement) => {
          form.requestSubmit();
          form.requestSubmit();
        });
      } else {
        await confirm.tap();
      }
      await expect(dialog).toBeHidden();
      await expect(record).toContainText(next.location);
      await expect(record).toContainText(next.custodian || 'Sin asignar');
      await expect(record).toContainText(conditionText[next.condition]);
      await expect(history.getByRole('heading', { level: 3 })).toHaveCount(index + 3);
      const event = history.locator('section').first();
      await expect(event.getByRole('heading')).toHaveText(next.label);
      const before = event.getByText('Antes', { exact: true }).locator('..');
      const after = event.getByText('Después', { exact: true }).locator('..');
      await expect(before).toContainText(previous.location);
      await expect(before).toContainText(previous.custodian || 'Sin asignar');
      await expect(before).toContainText(conditionText[previous.condition]);
      await expect(after).toContainText(next.location);
      await expect(after).toContainText(next.custodian || 'Sin asignar');
      await expect(after).toContainText(conditionText[next.condition]);
      await expect(event).toContainText(actor);
      if ('observation' in next) await expect(event).toContainText(next.observation);
      expect(attempts).toHaveLength(index + 1);
      expect(attempts[index]).toMatchObject({
        type: next.type, condition: next.condition, expectedVersion: index + 1,
      });
      previous = next;
    }
    await fits(page);

    await page.goto(path);
    await page.getByLabel('Buscar por nombre o código').fill(name);
    await page.getByLabel('Condición', { exact: true }).selectOption('MALA');
    await expect(page.getByText('Sin herramientas para mostrar')).toBeVisible();
    await page.getByLabel('Condición', { exact: true }).selectOption('BUENA');
    await chooseOption(page.getByLabel('Ubicación', { exact: true }), { label: warehouse });
    await expect(page.locator('main').getByRole('link', { name: new RegExp(name) })).toBeVisible();
    await fits(page);
    await page.locator('main').getByRole('link', { name: new RegExp(name) }).tap();
    await expect(page).toHaveURL(new RegExp(`/herramientas/${id}$`));
  });
}

test('rechaza el movimiento desde una ficha desactualizada y permite actualizarla', async ({ page }) => {
  test.skip(legacy);
  await login(page, 'GERENCIA');
  const admin = await apiAs('GERENCIA');
  try {
    const location = await byCode<Schemas['Location']>(admin, '/locations', 'GAL-01');
    const tool = await admin.send<Schemas['ToolDetail']>('POST', '/tools', {
      name: `Herramienta concurrente ${uid()}`, locationId: location.id, custodian: 'Omar', condition: 'BUENA',
    }, uid());
    const toolPath = `/tools/${tool.id}`;
    await page.goto(`${path}/${tool.id}`);
    await page.getByRole('button', movementButton).tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nuevo responsable').fill('Juan');
    await admin.send('POST', `${toolPath}/movements`, {
      type: 'CONDITION_CHANGE', condition: 'MALA', expectedVersion: tool.version,
    }, uid());

    const rejected = page.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1${toolPath}/movements`,
    );
    await dialog.getByRole('button', movementButton).tap();
    const response = await rejected;
    expect(response.status()).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'STALE_TOOL' } });
    await expect(dialog.getByRole('alert')).toContainText('La ficha cambió');
    await dialog.getByRole('button', { name: 'Actualizar ficha' }).tap();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Cambio de condición', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Entrega', exact: true })).toHaveCount(0);
    await page.getByRole('button', movementButton).tap();
    await expect(dialog.getByLabel('Nueva condición')).toHaveValue('MALA');
    await expect(dialog.getByLabel('Nuevo responsable')).toHaveValue('Omar');
  } finally {
    await admin.dispose();
  }
});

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
    await expect(page.getByRole('button', movementButton)).toHaveCount(0);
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

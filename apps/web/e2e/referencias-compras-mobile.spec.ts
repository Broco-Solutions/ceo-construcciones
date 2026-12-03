import { expect, test, type Page } from '@playwright/test';
import { apiAs, byCode, chooseOption, login, uid } from './helpers';
import type { Schemas } from '../lib/api';

async function prepare(currency: 'ARS' | 'USD' = 'ARS') {
  const api = await apiAs('GERENCIA');
  const suffix = uid();
  const material = await byCode<Schemas['Material']>(api, '/materials', 'CEM-001');
  const category = await byCode<Schemas['Category']>(api, '/categories', 'REV');
  const work = await api.send<Schemas['Work']>('POST', '/works', {
    code: `Q-${suffix}`, name: `Obra cantidades ${suffix}`,
  });
  const location = (await api.list<Schemas['Location']>(`/locations?workId=${work.id}`)).data[0];
  const supplier = await byCode<Schemas['Supplier']>(api, '/suppliers', 'PROV-DEMO-1');
  const budget = await api.send<Schemas['Budget']>('POST', '/budget-editor', {
    workId: work.id, name: `Presupuesto ${suffix}`,
  }, uid());
  const content: Schemas['EditorContent'] = {
    currency, taxBasis: 'EXCLUDED', markup: '50',
    conditions: '', exclusions: '', observations: '', deadline: '',
    lines: [{
      key: crypto.randomUUID(), itemId: null, code: null, status: 'ACTIVE',
      name: 'Actividad sintética', categoryId: category.id, category: category.name,
      unitId: material.unitId, unit: 'kg', quantity: '100', laborUnitCost: '0', directUnitCost: '0',
      materials: [{
        materialId: material.id, name: material.name, unitId: material.unitId, unit: 'kg',
        coefficient: '1', unitPrice: '20', sourcePriceId: null,
      }],
    }],
  };
  const path = `/budget-editor/${budget.id}`;
  await api.send('PUT', path, { revision: 1, content });
  const issue = await api.send<Schemas['IssuedVersion']>('POST', `${path}/issue`, { revision: 2 }, uid());
  return { api, work, location, supplier, material, category, budget, issue, path };
}

async function fits(page: Page) {
  const { width, scroll } = await page.evaluate(() => ({
    width: window.innerWidth, scroll: document.documentElement.scrollWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(width);
}

for (const width of [390, 360]) {
  test(`Referencia BNA a ${width} px conserva moneda, cálculo y PDF histórico`, async ({ page }) => {
    const { api, budget, issue, path } = await prepare();
    try {
      await page.setViewportSize({ width, height: 844 });
      await login(page, 'GERENCIA');
      const original = await api.get<Schemas['BudgetEditor']>(path);
      const pdfPath = `/api/v1/budget-issues/${issue.id}/pdf`;
      const historical = await (await page.request.get(pdfPath)).body();
      expect(historical.subarray(0, 4).toString()).toBe('%PDF');

      await page.route('**/api/v1/exchange-rates/bna', (route) => route.fulfill(width === 390 ? {
        json: { data: {
          currency: 'USD', referenceCurrency: 'ARS', bank: 'BNA', market: 'BILLETES',
          operation: 'SELL', rate: '800.00', quotedAt: '2026-11-28T17:01:00-03:00', source: 'https://www.bna.com.ar/Personas',
        } },
      } : { status: 503, json: { error: { code: 'BNA_REFERENCE_UNAVAILABLE', message: 'Sin cotización' } } }));

      await page.goto(`/presupuestos/editor/${budget.id}`);
      const internal = page.getByTestId('budget-bna-reference');
      if (width === 390) {
        await expect(internal).toContainText('ARS 800,00');
        await expect(internal).toContainText('28/11/2026');
        await expect(internal).toContainText('USD 2,50');
        await expect(internal).toContainText('USD 3,75');
      } else {
        await expect(internal).toContainText('No se pudo obtener la cotización de referencia del Banco Nación.');
      }
      await expect(page.locator('.budget-summary')).toContainText('ARS 3.000,00');
      await fits(page);
      await page.getByRole('tab', { name: 'Presentación y PDF' }).click();
      await expect(page.getByRole('button', { name: 'Emitir y descargar' })).toBeEnabled();
      const previewRequest = page.waitForRequest((request) => request.url().endsWith(`${path}/preview`));
      await page.getByRole('button', { name: 'Previsualizar' }).click();
      expect((await previewRequest).postDataJSON()).toEqual(original.draft?.content);
      const preview = page.getByRole('dialog', { name: 'Vista previa comercial' });
      await expect(preview.getByTitle('PDF comercial del presupuesto')).toBeVisible();
      await preview.getByRole('button', { name: 'Cerrar' }).click();

      const afterRead = await api.get<Schemas['BudgetEditor']>(path);
      expect(afterRead.versions).toEqual(original.versions);
      expect(afterRead.draft).toEqual(original.draft);
      const downloaded = await (await page.request.get(pdfPath)).body();
      expect(downloaded.equals(historical)).toBe(true);

      if (width === 360) {
        const [saved] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === 'PUT'),
          page.getByRole('button', { name: 'Guardar borrador', exact: true }).click(),
        ]);
        expect(saved.ok()).toBe(true);
        expect((await saved.json()).data.revision).toBeGreaterThan(original.draft!.revision);
        const emit = page.getByRole('button', { name: 'Emitir y descargar' });
        const [download] = await Promise.all([page.waitForEvent('download'), emit.click()]);
        expect(download.suggestedFilename()).toMatch(/\.pdf$/);
      }
    } finally {
      await api.dispose();
    }
  });

  test(`Control de cantidades en revisión y detalle de OC a ${width} px`, async ({ page }) => {
    const { api, work, location, supplier, material, category } = await prepare();
    try {
      await page.setViewportSize({ width, height: 844 });
      const previous = await api.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
        workId: work.id, destinationId: location.id, supplierId: supplier.id,
        currency: 'ARS', taxBasis: 'EXCLUDED',
        lines: [{ materialId: material.id, quantity: '80', baseQuantity: '1', unitPrice: null }],
      }, uid());
      await api.send('POST', `/purchase-orders/${previous.id}/status`, { status: 'ISSUED' });
      const request = await api.send<Schemas['RequestDetail']>('POST', '/requests', {
        workId: work.id, categoryId: category.id, requiredAt: '2027-01-01T00:00:00Z',
        lines: [{ materialId: material.id, quantity: '30' }],
      }, uid());
      await login(page, 'COMPRAS');
      if (width === 360) {
        await page.route('**/api/v1/purchase-orders/quantity-check', (route) => route.fulfill({
          status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Sin comparación' } },
        }), { times: 1 });
      }
      await page.goto(`/ordenes/nueva?requestId=${request.id}`);
      await chooseOption(page.getByLabel('Proveedor', { exact: true }), supplier.id);
      await page.getByRole('button', { name: 'Revisar y crear' }).click();
      const review = page.getByRole('dialog', { name: 'Crear orden de compra' });
      if (width === 390) {
        const warning = review.getByTestId('oc-quantity-warning');
        await expect(warning).toContainText('Exceso10 kg');
        await expect(warning).toContainText('Comprado anteriormente80 kg');
      } else {
        await expect(review).toContainText('No se pudo verificar la comparación de cantidades');
      }
      await fits(page);
      expect(await review.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
      await review.getByRole('button', { name: 'Confirmar' }).click();
      await page.waitForURL(/\/ordenes\/(?!nueva)[^/]+$/);
      const warning = page.getByTestId('oc-quantity-warning');
      await expect(warning).toContainText('Exceso10 kg');
      await page.getByRole('button', { name: 'Emitir', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Emitir', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Actualizar precios' })).toBeVisible();
      await expect(warning).toContainText('Total110 kg');
      expect((await api.get<Schemas['OrderDetail']>(`/purchase-orders/${page.url().split('/').pop()}`)).lines[0].priceStatus).toBe('PENDING');
      await fits(page);

      await page.getByRole('button', { name: 'Anular', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Anular', exact: true }).click();
      await expect(warning).toHaveCount(0);
    } finally {
      await api.dispose();
    }
  });
}

test('Un presupuesto en USD conserva su moneda y omite la consulta BNA', async ({ page }) => {
  const { api, budget } = await prepare('USD');
  try {
    await login(page, 'COMPUTO');
    let requests = 0;
    await page.route('**/api/v1/exchange-rates/bna', (route) => {
      requests++;
      return route.abort();
    });
    await page.goto(`/presupuestos/editor/${budget.id}`);
    await expect(page.locator('.budget-summary')).toContainText('USD 3.000,00');
    await expect(page.getByTestId('budget-bna-reference')).toHaveCount(0);
    expect(requests).toBe(0);
  } finally {
    await api.dispose();
  }
});

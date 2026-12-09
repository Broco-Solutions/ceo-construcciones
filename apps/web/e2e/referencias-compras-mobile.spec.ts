import { expect, test, type Page } from '@playwright/test';
import { apiAs, assignJefe, byCode, chooseOption, login, uid } from './helpers';
import type { Schemas } from '../lib/api';

async function prepare(currency: 'ARS' | 'USD' = 'ARS', quantity = '100', incomplete = false) {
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
    ...(incomplete ? { materialDemandIncomplete: true } : {}),
    conditions: '', exclusions: '', observations: '', deadline: '',
    lines: [{
      key: crypto.randomUUID(), itemId: null, code: null, status: 'ACTIVE',
      name: 'Actividad sintética', categoryId: category.id, category: category.name,
      unitId: material.unitId, unit: 'kg', quantity, laborUnitCost: '0', directUnitCost: '0',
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

const bnaScenarios = [
  {
    label: 'oficial', mobileWidth: 390,
    source: 'https://www.bna.com.ar/Personas', rate: '800.00', quotedAt: '2026-11-28T17:01:00-03:00',
    sourceLabel: 'Fuente: Banco Nación — Billetes', dateLabel: 'Cotización: 28/11/2026',
    displayRate: 'ARS 800,00 por USD', cost: 'USD 2,50', sale: 'USD 3,75',
  },
  {
    label: 'alternativa', mobileWidth: 390,
    source: 'https://dolarapi.com/v1/ambito/dolares/bna', rate: '640.00', quotedAt: '2026-11-27T20:01:00.000Z',
    sourceLabel: 'Fuente: DolarApi (Ámbito Financiero)', dateLabel: 'Última actualización informada: 27/11/2026',
    displayRate: 'ARS 640,00 por USD', cost: 'USD 3,13', sale: 'USD 4,69',
  },
  { label: 'no disponible', mobileWidth: 360, source: null },
] as const;

for (const scenario of bnaScenarios) {
  for (const width of [1440, scenario.mobileWidth]) {
    test(`Referencia BNA ${scenario.label} a ${width} px conserva moneda, cálculo y PDF histórico`, async ({ page }) => {
      const { api, budget, issue, path } = await prepare();
      try {
        await page.setViewportSize({ width, height: 844 });
        await login(page, 'GERENCIA');
        const original = await api.get<Schemas['BudgetEditor']>(path);
        const pdfPath = `/api/v1/budget-issues/${issue.id}/pdf`;
        const historical = await (await page.request.get(pdfPath)).body();
        expect(historical.subarray(0, 4).toString()).toBe('%PDF');

        await page.route('**/api/v1/exchange-rates/bna', (route) => route.fulfill(scenario.source ? {
          json: { data: {
            currency: 'USD', referenceCurrency: 'ARS', bank: 'BNA', market: 'BILLETES',
            operation: 'SELL', rate: scenario.rate, quotedAt: scenario.quotedAt, source: scenario.source,
          } },
        } : { status: 503, json: { error: { code: 'BNA_REFERENCE_UNAVAILABLE', message: 'Sin cotización' } } }));

        await page.goto(`/presupuestos/editor/${budget.id}`);
        const internal = page.getByTestId('budget-bna-reference');
        const unavailable = 'No se pudo obtener la cotización de referencia del Banco Nación.';
        await expect(internal).toContainText('Referencia en dólares — BNA vendedor');
        if (scenario.source) {
          await expect(internal).toContainText(scenario.displayRate);
          await expect(internal).toContainText(scenario.sourceLabel);
          await expect(internal).toContainText(scenario.dateLabel);
          await expect(internal).toContainText(scenario.cost);
          await expect(internal).toContainText(scenario.sale);
          await expect(internal).not.toContainText(unavailable);
        } else {
          await expect(internal).toContainText(unavailable);
          await expect(internal).not.toContainText('Costo total aproximado');
        }
        await expect(page.locator('.budget-summary')).toContainText('ARS 2.000,00');
        await expect(page.locator('.budget-summary')).toContainText('ARS 3.000,00');
        await fits(page);
        await page.getByRole('tab', { name: 'Presentación y PDF' }).click();
        const emit = page.getByRole('button', { name: 'Emitir y descargar' });
        await expect(emit).toBeEnabled();
        const previewRequest = page.waitForRequest((request) => request.url().endsWith(`${path}/preview`));
        await page.getByRole('button', { name: 'Previsualizar' }).click();
        expect((await previewRequest).postDataJSON()).toEqual(original.draft?.content);
        const preview = page.getByRole('dialog', { name: 'Vista previa comercial' });
        await expect(preview.getByTitle('PDF comercial del presupuesto')).toBeVisible();
        await preview.getByRole('button', { name: 'Cerrar' }).click();

        const afterRead = await api.get<Schemas['BudgetEditor']>(path);
        expect(afterRead.versions).toEqual(original.versions);
        expect(afterRead.draft).toEqual(original.draft);
        const [saved] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === 'PUT'),
          page.getByRole('button', { name: 'Guardar borrador', exact: true }).click(),
        ]);
        expect(saved.ok()).toBe(true);
        expect((await saved.json()).data.revision).toBeGreaterThan(original.draft!.revision);
        const [download] = await Promise.all([page.waitForEvent('download'), emit.click()]);
        expect(download.suggestedFilename()).toMatch(/\.pdf$/);
        const downloaded = await (await page.request.get(pdfPath)).body();
        expect(downloaded.equals(historical)).toBe(true);
      } finally {
        await api.dispose();
      }
    });
  }
}

const orderWithin = 'Las cantidades evaluadas están dentro de lo previsto en el presupuesto.';

for (const width of [1440, 1280, 390, 360]) {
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
      const reviewButton = page.getByRole('button', { name: 'Revisar y crear' });
      const quantity = page.getByLabel(/^Cantidad \(/);
      const review = page.getByRole('dialog', { name: 'Crear orden de compra' });
      if (width !== 360) {
        await quantity.fill('20');
        await reviewButton.click();
        await expect(review.getByText(orderWithin)).toBeVisible();
        await expect(review.getByTestId('oc-quantity-warning')).toHaveCount(0);
        await review.getByRole('button', { name: 'Cancelar' }).click();
        await quantity.fill('30');
      }
      await reviewButton.click();
      if (width !== 360) {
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
      if (width === 1440) {
        for (const value of ['20', '30']) {
          await page.getByRole('button', { name: 'Editar borrador' }).click();
          const edit = page.getByRole('dialog', { name: /^Editar OC/ });
          await edit.getByLabel(/^Cantidad \(/).fill(value);
          await edit.getByRole('button', { name: 'Guardar cambios' }).click();
          await expect(edit).toBeHidden();
          if (value === '20') await expect(page.getByText(orderWithin)).toBeVisible();
          else await expect(warning).toContainText('Exceso10 kg');
        }
      }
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

const requestWithin = 'Las cantidades solicitadas están dentro de los faltantes sugeridos.';
const inlineExcess = 'La cantidad solicitada supera el faltante sugerido. Podés continuar.';

function nextStep(page: Page) {
  return page.getByRole('button', { name: 'Siguiente' }).click();
}

async function reviewRequest(page: Page, notes?: string) {
  await nextStep(page);
  const required = page.getByLabel('Fecha requerida');
  await required.fill((await required.getAttribute('min'))!);
  if (notes) await page.getByLabel('Observaciones (opcional)').fill(notes);
  await nextStep(page);
  await expect(page.getByRole('heading', { name: 'Revisá y confirmá' })).toBeVisible();
}

for (const width of [1440, 1280, 390, 360]) {
  test(`Pedido de 150 kg advierte en los tres pasos y se envía una vez a ${width} px`, async ({ page }) => {
    const { api, work, category, material } = await prepare();
    try {
      await assignJefe(api, work.id);
      await page.setViewportSize({ width, height: 844 });
      await login(page, 'JEFE_OBRA');
      const posts: string[] = [];
      const comparisonCalls: string[] = [];
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path === '/api/v1/requests') posts.push(request.url());
        if (path === '/api/v1/purchase-orders/quantity-check') comparisonCalls.push(request.url());
      });
      await page.goto('/pedidos/nuevo');
      await page.getByRole('button', { name: new RegExp(work.name) }).click();
      await page.getByRole('button', { name: new RegExp(category.name) }).click();
      await page.getByLabel(/^Cantidad de Cemento portland/i).fill('150');
      await expect(page.getByText(inlineExcess)).toBeVisible();
      await fits(page);
      const note = `Prueba de cantidad ${work.code}`;
      await reviewRequest(page, note);
      const warning = page.getByTestId('request-quantity-warning');
      for (const value of ['Previsto en la obra100 kg', 'Cubierto0 kg', 'Faltante sugerido100 kg', 'Solicitado en este pedido150 kg', 'Exceso respecto del faltante sugerido50 kg'])
        await expect(warning).toContainText(value);
      await expect(warning).not.toContainText(/ARS|USD|importe|precio/i);
      await fits(page);
      await page.getByRole('button', { name: 'Enviar pedido' }).click();
      const dialog = page.getByRole('dialog', { name: 'Enviar pedido' });
      await expect(dialog.getByTestId('request-quantity-warning')).toContainText('50 kg');
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await dialog.getByRole('button', { name: 'Enviar', exact: true }).click();
      await page.waitForURL(/\/pedidos\/(?!nuevo)[^/]+$/);
      const list = await api.list<Schemas['RequestDetail']>(`/requests?workId=${work.id}`);
      expect(list.total).toBe(1);
      expect(list.data[0]).toMatchObject({ workId: work.id, notes: note });
      const stored = await api.get<Schemas['RequestDetail']>(`/requests/${list.data[0].id}`);
      expect(stored.lines).toMatchObject([{ materialId: material.id, quantity: '150' }]);
      expect(posts).toHaveLength(1);
      expect(comparisonCalls).toHaveLength(0);
    } finally {
      await api.dispose();
    }
  });
}

test('Pedido compara contra la cobertura y actualiza decimales al editar antes de enviar', async ({ page }) => {
  const { api, work, category, material } = await prepare();
  try {
    await api.send('POST', '/requests', {
      workId: work.id, categoryId: category.id, requiredAt: '2027-01-01T12:00:00Z',
      lines: [{ materialId: material.id, quantity: '80' }],
    }, uid());
    await login(page, 'GERENCIA');
    await page.goto(`/pedidos/nuevo?workId=${work.id}`);
    await page.getByRole('button', { name: new RegExp(category.name) }).click();
    const quantity = page.getByLabel(/^Cantidad de Cemento portland/i);
    const inline = page.getByText(inlineExcess);
    const warning = page.getByTestId('request-quantity-warning');
    for (const { input, excess } of [
      { input: '30', excess: '10 kg' },
      { input: '10,5' },
      { input: '20' },
      { input: '20,00000001', excess: '0,00000001 kg' },
      { input: '0,00000001' },
    ]) {
      await quantity.fill(input);
      if (excess) await expect(inline).toBeVisible();
      else await expect(inline).toHaveCount(0);
      await reviewRequest(page);
      if (excess) {
        await expect(warning).toContainText('Cubierto80 kg');
        await expect(warning).toContainText('Faltante sugerido20 kg');
        await expect(warning).toContainText(`Exceso respecto del faltante sugerido${excess}`);
      } else {
        await expect(warning).toHaveCount(0);
        await expect(page.getByText(requestWithin)).toBeVisible();
      }
      await page.getByRole('button', { name: 'Atrás' }).click();
      await page.getByRole('button', { name: 'Atrás' }).click();
    }
    await reviewRequest(page);
    await page.getByRole('button', { name: 'Enviar pedido' }).click();
    const dialog = page.getByRole('dialog', { name: 'Enviar pedido' });
    await expect(dialog.getByText(requestWithin)).toBeVisible();
    await dialog.getByRole('button', { name: 'Enviar', exact: true }).click();
    await page.waitForURL(/\/pedidos\/(?!nuevo)[^/]+$/);
    const stored = await api.get<Schemas['RequestDetail']>(`/requests/${page.url().split('/').pop()}`);
    expect(stored.lines).toMatchObject([{ materialId: material.id }]);
    expect(Number(stored.lines[0].quantity)).toBe(0.00000001);
  } finally {
    await api.dispose();
  }
});

test('Pedido distingue composición incompleta, obra sin referencia y error al cambiar de obra', async ({ page }) => {
  const { api, work, category } = await prepare('ARS', '100', true);
  try {
    const other = await api.send<Schemas['Work']>('POST', '/works', {
      code: `S-${uid()}`, name: `Sin referencia ${uid()}`,
    });
    await login(page, 'COMPRAS');
    await page.goto(`/pedidos/nuevo?workId=${work.id}`);
    const chooseCategory = () => page.getByRole('button', { name: new RegExp(category.name) }).click();
    const back = page.getByRole('button', { name: 'Atrás' });
    const checkCanSend = async () => {
      await page.getByRole('button', { name: 'Enviar pedido' }).click();
      const dialog = page.getByRole('dialog', { name: 'Enviar pedido' });
      await expect(dialog.getByRole('button', { name: 'Enviar', exact: true })).toBeEnabled();
      await dialog.getByRole('button', { name: 'Cancelar' }).click();
    };
    await chooseCategory();
    await page.getByLabel(/^Cantidad de Cemento portland/i).fill('10,5');
    await reviewRequest(page);
    await expect(page.getByText(/faltantes mostrados son orientativos/)).toBeVisible();
    await expect(page.getByText(requestWithin)).toHaveCount(0);
    await checkCanSend();
    for (let i = 0; i < 4; i++) await back.click();

    const needsRoute = (url: URL) => url.pathname.endsWith('/net-needs') && url.searchParams.get('workId') === other.id;
    let release = () => {};
    const paused = new Promise<void>((resolve) => { release = resolve; });
    await page.route(needsRoute, async (route) => {
      await paused;
      await route.continue();
    }, { times: 1 });
    try {
      await page.getByRole('button', { name: new RegExp(other.name) }).click();
      await chooseCategory();
      await page.getByLabel(/^Cantidad de Cemento portland/i).fill('150');
      await reviewRequest(page);
      await expect(page.getByText('Verificando cantidades contra el presupuesto…')).toBeVisible();
      await expect(page.getByTestId('request-quantity-warning')).toHaveCount(0);
    } finally {
      release();
    }
    await expect(page.getByText('Esta obra no tiene un presupuesto de referencia para comparar las cantidades.')).toBeVisible();
    await checkCanSend();
    await page.route(needsRoute, (route) => route.fulfill({
      status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Sin necesidades' } },
    }));
    await page.goto(`/pedidos/nuevo?workId=${other.id}`);
    await chooseCategory();
    await page.getByLabel(/^Cantidad de Cemento portland/i).fill('150');
    await reviewRequest(page);
    await expect(page.getByText('No se pudo verificar el faltante de materiales. Podés continuar con el pedido.')).toBeVisible();
    await page.getByRole('button', { name: 'Enviar pedido' }).click();
    const dialog = page.getByRole('dialog', { name: 'Enviar pedido' });
    await expect(dialog.getByText('No se pudo verificar el faltante de materiales. Podés continuar con el pedido.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Enviar', exact: true }).click();
    await page.waitForURL(/\/pedidos\/(?!nuevo)[^/]+$/);
  } finally {
    await api.dispose();
  }
});

test('OC desde cotización seleccionada advierte 50 kg sin compras anteriores', async ({ page }) => {
  const { api, work, category, material, supplier } = await prepare();
  try {
    const request = await api.send<Schemas['RequestDetail']>('POST', '/requests', {
      workId: work.id, categoryId: category.id, requiredAt: '2027-01-01T12:00:00Z',
      lines: [{ materialId: material.id, quantity: '150' }],
    }, uid());
    await api.send('POST', `/requests/${request.id}/status`, { status: 'PROCESSING' });
    const quote = await api.send<Schemas['QuotationDetail']>('POST', '/quotations', {
      requestId: request.id, supplierId: supplier.id, currency: 'ARS', taxBasis: 'EXCLUDED',
      lines: [{ materialId: material.id, quantity: '150', unitPrice: '50', baseQuantity: '1' }],
    }, uid());
    await api.send('POST', `/quotations/${quote.id}/select`, {});
    await login(page, 'COMPRAS');
    await page.goto(`/ordenes/nueva?requestId=${request.id}&quotationId=${quote.id}`);
    await page.getByRole('button', { name: 'Revisar y crear' }).click();
    const dialog = page.getByRole('dialog', { name: 'Crear orden de compra' });
    const warning = dialog.getByTestId('oc-quantity-warning');
    await expect(warning).toContainText('Comprado anteriormente0 kg');
    await expect(warning).toContainText('Exceso50 kg');
    await dialog.getByRole('button', { name: 'Confirmar' }).click();
    await page.waitForURL(/\/ordenes\/(?!nueva)[^/]+$/);
    await expect(page.getByTestId('oc-quantity-warning')).toContainText('Exceso50 kg');
  } finally {
    await api.dispose();
  }
});

test('OC distingue material sin previsto, composición incompleta y obra sin referencia', async ({ page }) => {
  const complete = await prepare();
  const incomplete = await prepare('ARS', '100', true);
  const { api, supplier, category } = complete;
  try {
    const noReference = await api.send<Schemas['Work']>('POST', '/works', {
      code: `OC-S-${uid()}`, name: `OC sin referencia ${uid()}`,
    });
    const unplanned = await byCode<Schemas['Material']>(api, '/materials', 'CAL-001');
    await login(page, 'COMPRAS');
    for (const { work, message, warns } of [
      { work: complete.work, message: 'Material no previsto en el presupuesto de referencia.', warns: true },
      { work: incomplete.work, message: 'La comparación es orientativa porque faltan composiciones verificadas en el presupuesto de referencia.', warns: false },
      { work: noReference, message: 'Esta obra no tiene un presupuesto de referencia para comparar las cantidades.', warns: false },
    ]) {
      const request = await api.send<Schemas['RequestDetail']>('POST', '/requests', {
        workId: work.id, categoryId: category.id, requiredAt: '2027-01-01T12:00:00Z',
        lines: [{ materialId: unplanned.id, quantity: '30' }],
      }, uid());
      await page.goto(`/ordenes/nueva?requestId=${request.id}`);
      await chooseOption(page.getByLabel('Proveedor', { exact: true }), supplier.id);
      await page.getByRole('button', { name: 'Revisar y crear' }).click();
      const dialog = page.getByRole('dialog', { name: 'Crear orden de compra' });
      await expect(dialog.getByText(message)).toBeVisible();
      await expect(dialog.getByTestId('oc-quantity-warning')).toHaveCount(warns ? 1 : 0);
      await expect(dialog.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
    }
  } finally {
    await Promise.all([api.dispose(), incomplete.api.dispose()]);
  }
});

test('OC general se revisa y se crea sin consultar cantidades de una obra', async ({ page }) => {
  const api = await apiAs('GERENCIA');
  try {
    const supplier = await byCode<Schemas['Supplier']>(api, '/suppliers', 'PROV-DEMO-1');
    const material = await byCode<Schemas['Material']>(api, '/materials', 'CEM-001');
    const warehouse = await byCode<Schemas['Location']>(api, '/locations', 'GAL-01');
    await login(page, 'COMPRAS');
    const checks: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/purchase-orders/quantity-check')) checks.push(request.url());
    });
    await page.goto('/ordenes/nueva');
    await chooseOption(page.getByLabel('Proveedor', { exact: true }), supplier.id);
    await chooseOption(page.getByLabel('Destino de entrega'), warehouse.id);
    await chooseOption(page.getByLabel('Material', { exact: true }), material.id);
    await page.getByLabel(/^Cantidad \(/).fill('150');
    await page.getByRole('button', { name: 'Revisar y crear' }).click();
    const dialog = page.getByRole('dialog', { name: 'Crear orden de compra' });
    await expect(dialog.getByTestId('oc-quantity-warning')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Confirmar' }).click();
    await page.waitForURL(/\/ordenes\/(?!nueva)[^/]+$/);
    await expect(page.getByTestId('oc-quantity-warning')).toHaveCount(0);
    const order = await api.get<Schemas['OrderDetail']>(`/purchase-orders/${page.url().split('/').pop()}`);
    expect(order.workId).toBeNull();
    expect(checks).toHaveLength(0);
  } finally {
    await api.dispose();
  }
});

for (const width of [1440, 390]) {
  test(`Un presupuesto en USD conserva su moneda y omite la consulta BNA a ${width} px`, async ({ page }) => {
    const { api, budget } = await prepare('USD');
    try {
      await page.setViewportSize({ width, height: 844 });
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
}

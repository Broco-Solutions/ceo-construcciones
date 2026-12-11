import { expect, test, type Page } from '@playwright/test';
import { apiAs, byCode, login, uid } from './helpers';

function visibleText(page: Page, text: string, exact = true) {
  return page.getByText(text, { exact }).and(page.locator(':visible'));
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )).toBeLessThanOrEqual(1);
}

for (const width of [1440, 390, 360]) {
  test.describe(`Órdenes históricas a ${width} px`, () => {
    test.use({ viewport: { width, height: width > 400 ? 960 : 844 }, isMobile: width < 400, hasTouch: width < 400 });

    test('encuentra una coincidencia histórica desde Operativas y abre el detalle', async ({ page }, testInfo) => {
      await login(page, 'COMPRAS');
      await page.goto('/ordenes');
      await expect(page.getByRole('tab', { name: 'Operativas' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('link', { name: 'Nueva OC' })).toBeVisible();

      const number = page.getByLabel('Número de OC');
      await number.fill('OC-0');
      await page.getByRole('button', { name: 'Buscar', exact: true }).click();
      await expect(page.getByText('Ingresá un número de OC válido', { exact: false })).toBeVisible();

      await number.fill('OC-7321');
      await page.getByRole('button', { name: 'Buscar', exact: true }).click();
      await page.getByRole('button', { name: 'Ver coincidencia en Históricas' }).click();
      await expect(page.getByRole('tab', { name: 'Históricas' })).toHaveAttribute('aria-selected', 'true');

      await page.getByLabel('Proveedor histórico').fill('aridos sinteticos');
      await page.getByLabel('Obra histórica').fill('ampliacion');
      await expect(visibleText(page, 'Áridos Sintéticos', width > 400)).toBeVisible();
      await expect(page.getByText('1 orden histórica')).toBeVisible();
      await expect(page.getByRole('button', { name: /Exportar|Seleccionar/ })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      const listImage = testInfo.outputPath('listado.png');
      await page.screenshot({ path: listImage, fullPage: true });
      await testInfo.attach('listado histórico', { path: listImage, contentType: 'image/png' });

      await visibleText(page, 'OC-7321').click();
      await expect(page.getByRole('heading', { name: 'OC-7321' })).toBeVisible();
      await expect(page.getByText('Recibida · Histórica')).toBeVisible();
      await expect(page.getByText('No representa una recepción registrada en este sistema.', { exact: false })).toBeVisible();
      await expect(page.getByText('Fecha de registro original')).toBeVisible();
      await expect(page.getByText('Fecha indicada en origen')).toBeVisible();
      await expect(page.getByText('Fecha de importación')).toBeVisible();
      await expect(page.getByText('Comentario original sintético')).toBeVisible();
      await expect(visibleText(page, 'Árido original para relleno')).toBeVisible();
      await expect(visibleText(page, '12,50')).toBeVisible();
      await expect(visibleText(page, '-')).toBeVisible();
      await expect(page.getByRole('button', { name: /Emitir|Recibir|Anular|Editar|Actualizar precios|Descargar PDF|Ver PDF/ })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      const detailImage = testInfo.outputPath('detalle.png');
      await page.screenshot({ path: detailImage, fullPage: true });
      await testInfo.attach('detalle histórico', { path: detailImage, contentType: 'image/png' });

      await page.getByRole('link', { name: 'Volver a órdenes históricas' }).click();
      await expect(page.getByRole('tab', { name: 'Históricas' })).toHaveAttribute('aria-selected', 'true');
      await number.fill('7322');
      await page.getByRole('button', { name: 'Buscar', exact: true }).click();
      await visibleText(page, 'OC-7322').click();
      await expect(page.getByText('No informado', { exact: true })).toHaveCount(2);
      await expect(page.getByText('Esta orden no contiene renglones de materiales en el registro original.')).toBeVisible();
    });
  });
}

test('localiza la coincidencia operativa desde Históricas y conserva los accesos contextuales', async ({ page }) => {
  const api = await apiAs('COMPRAS');
  let order: { number: number };
  let work: { id: string };
  try {
    work = await byCode<{ id: string; code: string }>(api, '/works', 'OBR-DEMO-01');
    const supplier = await byCode<{ id: string; code: string }>(api, '/suppliers', 'PROV-DEMO-1');
    const material = await byCode<{ id: string; code: string }>(api, '/materials', 'CEM-001');
    const destination = (await api.list<{ id: string; workId: string }>('/locations')).data.find(({ workId }) => workId === work.id)!;
    order = await api.send('POST', '/purchase-orders', {
      workId: work.id, supplierId: supplier.id, destinationId: destination.id, currency: 'ARS', taxBasis: 'EXCLUDED',
      lines: [{ materialId: material.id, quantity: '1', baseQuantity: '1' }],
    }, `historical-cross-search-${uid()}`);
  } finally {
    await api.dispose();
  }

  await login(page, 'COMPRAS');
  await page.goto('/ordenes?tab=historicas');
  await page.getByLabel('Número de OC').fill(String(order.number));
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Ver coincidencia en Operativas' }).click();
  await expect(page.getByRole('tab', { name: 'Operativas' })).toHaveAttribute('aria-selected', 'true');
  await expect(visibleText(page, `OC-${order.number}`)).toBeVisible();

  await page.goto(`/ordenes?workId=${work.id}&requestId=pedido-sintetico&quotationId=cotizacion-sintetica`);
  await expect(page.getByRole('tab', { name: 'Operativas' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('oc-filter-link')).toContainText('de la cotización seleccionada');
  await expect(page.getByRole('link', { name: 'pedido', exact: true })).toHaveAttribute('href', '/pedidos/pedido-sintetico');
});

test('Jefe de Obra carece de pestaña y de acceso directo al histórico', async ({ page }) => {
  await login(page, 'JEFE_OBRA');
  await page.goto('/ordenes?tab=historicas&number=7321');
  await expect(page.getByRole('heading', { name: 'Órdenes de compra' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Históricas' })).toHaveCount(0);
  await page.goto('/ordenes/historicas/prueba');
  await expect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
});

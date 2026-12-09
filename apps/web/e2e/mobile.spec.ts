import { chooseOption } from './helpers';
// Jefe de Obra en celular (Pixel 7) contra la API real: accesos rápidos, pedido táctil, recepción y consumo.
// La API directa prepara las OC sintéticas y comprueba permisos y saldos.
import { expect, test, type Page } from '@playwright/test';
import { apiAs, byCode, login, ORIGIN, pickMaterial, uid } from './helpers';
import type { Schemas } from '../lib/api';

test.describe.configure({ mode: 'serial' });

const SUF = `${Date.now().toString(36).slice(-4)}${uid().slice(0, 3)}`.toUpperCase();
const EVID = 'docs/evidencia';
const st: { requestId?: string } = {};

async function noHorizontalScroll(page: Page, label: string) {
  await page.waitForLoadState('networkidle');
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw, `scroll horizontal en ${label}`).toBeLessThanOrEqual(iw);
}
const toast = (page: Page, text: string | RegExp) => expect(page.getByText(text).locator('visible=true').first()).toBeVisible({ timeout: 15_000 });
async function selectByText(sel: import('@playwright/test').Locator, text: string) {
  await chooseOption(sel, {label:text});
}
const tomorrow = (d = 7) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

test('inicio con accesos rápidos y pantallas principales sin scroll horizontal', async ({ page }) => {
  await login(page, 'JEFE_OBRA');
  for (const name of ['Nuevo pedido', 'Recepciones', 'Stock de mi obra', /Consumo/]) {
    await expect(page.locator('#contenido').getByRole('link', { name }).first()).toBeVisible();
  }
  await expect(page.getByRole('navigation', { name: 'Navegación móvil' })).toBeVisible();
  await noHorizontalScroll(page, '/');
  await page.screenshot({ path: `${EVID}/12-movil-inicio-jefe.png` });
  for (const path of ['/pedidos', '/pedidos/nuevo', '/recepciones', '/stock', '/stock/movimientos/nuevo', '/ordenes']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await noHorizontalScroll(page, path);
  }
});

test('pedido nuevo con controles táctiles', async ({ page }) => {
  await login(page, 'JEFE_OBRA');
  await page.locator('#contenido').getByRole('link', { name: 'Nuevo pedido' }).first().tap();
  await page.waitForURL(/\/pedidos\/nuevo/);
  await page.getByRole('button', { name: /OBR-DEMO-01/ }).tap();
  await page.getByRole('button', { name: /Revoques/ }).tap();
  const plus = page.getByRole('button', { name: /^Sumar 1 a Cantidad de Cemento portland/ });
  for (let i = 0; i < 3; i++) await plus.tap();
  await page.getByRole('button', { name: /^Restar 1 a Cantidad de Cemento portland/ }).tap();
  await expect(page.getByLabel(/^Cantidad de Cemento portland/)).toHaveValue('2');
  const box = await plus.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(40); // objetivo táctil
  await noHorizontalScroll(page, 'pedido paso materiales');
  await page.screenshot({ path: `${EVID}/13-movil-pedido-tactil.png` });
  await page.getByRole('button', { name: 'Siguiente' }).tap();
  await page.getByLabel('Fecha requerida').fill(tomorrow());
  await page.getByRole('button', { name: 'Siguiente' }).tap();
  await page.getByRole('button', { name: 'Enviar pedido' }).tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Enviar' }).tap();
  await toast(page, 'Pedido enviado a Compras');
  await page.waitForURL(/\/pedidos\/(?!nuevo)[^/]+$/);
  st.requestId = page.url().split('/').pop()!;
});

test('recepción móvil parcial y completa sin duplicar el stock al reintentar', async ({ page }) => {
  test.skip(!st.requestId, 'requiere el pedido');
  const compras = await apiAs('COMPRAS');
  const gerencia = await apiAs('GERENCIA');
  const req = await compras.get<Schemas['RequestDetail']>(`/requests/${st.requestId}`);
  const [dest, galpon, cal, suppliers, otherWork] = await Promise.all([
    byCode<Schemas['Location']>(compras, '/locations', 'OBRA-OBR-DEMO-01'),
    byCode<Schemas['Location']>(compras, '/locations', 'GAL-01'),
    byCode<Schemas['Material']>(compras, '/materials', 'CAL-001'),
    compras.list<Schemas['Supplier']>('/suppliers?pageSize=100'),
    gerencia.send<Schemas['Work']>('POST', '/works', { code: `MOV-${SUF}`, name: `Obra ajena ${SUF}` }),
  ]);
  const otherDest = await byCode<Schemas['Location']>(gerencia, '/locations', `OBRA-${otherWork.code}`);
  const cement = req.lines[0].materialId;
  async function issue(workId: string, destinationId: string, key: string, lines: Schemas['OrderInput']['lines']) {
    const order = await compras.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId, destinationId,
      supplierId: suppliers.data.find((s) => s.active)!.id,
      currency: 'ARS', taxBasis: 'UNSPECIFIED', lines,
    }, `e2e-oc-${key}-${SUF}`);
    await compras.send('POST', `/purchase-orders/${order.id}/status`, { status: 'ISSUED' }, `e2e-iss-${key}-${SUF}`);
    return order;
  }
  const orderLines = [
    { materialId: cement, quantity: '2', baseQuantity: '1' },
    { materialId: cal.id, quantity: '0.00000008', baseQuantity: '1', unitPrice: '70' },
  ];
  const order = await issue(req.workId, dest.id, 'norte', orderLines);
  const foreign = await issue(otherWork.id, otherDest.id, 'ajena', orderLines);
  const warehouse = await issue(req.workId, galpon.id, 'galpon', orderLines);
  const stock = async (materialId: string) => Number((
    await gerencia.list<Schemas['StockBalance']>(`/stock?locationId=${dest.id}&materialId=${materialId}`)
  ).data[0]?.physical ?? 0);
  const initialCement = await stock(cement);
  const initialCal = await stock(cal.id);
  expect(order.lines.find((line) => line.materialId === cement)?.unitPrice).toBeNull();

  await login(page, 'JEFE_OBRA');
  await page.locator('#contenido').getByRole('link', { name: 'Recepciones' }).first().tap();
  const issued = page.getByTestId('pending-receipts-ISSUED');
  const card = issued.getByRole('button', { name: new RegExp(`^OC-${order.number}\\b`) });
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(card).toContainText('Emitida');
    await expect(card).toContainText('Obra Demo Norte');
    await expect(card).toContainText('Destino: Obra Demo Norte');
    await expect(card).toContainText('Cemento portland');
    await expect(card).toContainText('Cal hidráulica');
    await expect(issued.getByText(`OC-${foreign.number}`, { exact: true })).toHaveCount(0);
    await expect(issued.getByText(`OC-${warehouse.number}`, { exact: true })).toHaveCount(0);
    await noHorizontalScroll(page, `recepciones ${width}px`);
  }
  await card.tap();
  await page.waitForURL(`**/recepciones/${order.id}`);
  const path = `/api/v1/purchase-orders/${order.id}`;
  const detail = await (await page.request.get(path)).json();
  expect(detail.data).not.toHaveProperty('supplierId');
  expect(detail.data).not.toHaveProperty('totalAmount');
  expect(detail.data.lines[1]).not.toHaveProperty('unitPrice');
  expect((await page.request.get(`/api/v1/purchase-orders/${foreign.id}`)).status()).toBe(403);
  for (const unauthorized of [galpon, otherDest]) {
    const denied = await page.request.post(`${path}/receipts`, {
      headers: { ...ORIGIN, 'Idempotency-Key': `e2e-denied-${unauthorized.id}-${SUF}` },
      data: { locationId: unauthorized.id, deliveryNote: 'Sin permiso', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] },
    });
    expect(denied.status()).toBe(403);
  }
  const cementInput = page.getByLabel(/^Cantidad recibida de Cemento portland/);
  const calInput = page.getByLabel(/^Cantidad recibida de Cal hidráulica/);
  const review = page.getByRole('button', { name: 'Revisar recepción' });
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Confirmar recepción' });
  const firstRemito = `RM-${SUF}-1`;
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole('heading', { name: `Recibir OC-${order.number}` })).toBeVisible();
    await expect(page.getByText('Destino de recepción')).toBeVisible();
    await expect(page.getByText('Obra Demo Norte', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Ubicación que recibe')).toHaveCount(0);
    await expect(cementInput).toHaveAttribute('inputmode', 'decimal');
    await expect(page.getByRole('button', { name: 'Actualizar precios' })).toHaveCount(0);
    await noHorizontalScroll(page, `formulario ${width}px`);
  }
  await page.getByLabel('N.º de remito').fill(firstRemito);
  await cementInput.fill('2,00000001');
  await expect(page.getByText('La cantidad supera lo pendiente.')).toBeVisible();
  await expect(review).toBeDisabled();
  await page.locator('.cmp-receipt-line').filter({ has: cementInput }).getByRole('button', { name: 'Todo', exact: true }).tap();
  await expect(cementInput).toHaveValue('2');
  await page.getByRole('button', { name: /^Restar 1 a Cantidad recibida de Cemento portland/ }).tap();
  await expect(cementInput).toHaveValue('1');
  await expect(calInput).toHaveValue('');
  await page.screenshot({ path: `${EVID}/14-movil-recepcion.png`, fullPage: true });

  const sent: { key: string; body: Schemas['ReceiptInput'] }[] = [];
  // El servidor registra la primera recepción y se pierde la respuesta en el navegador.
  await page.route(`**${path}/receipts**`, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    if (sent.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('connectionreset');
  });
  await review.tap();
  await expect(dialog).toContainText(firstRemito);
  await expect(dialog).toContainText('Obra Demo Norte');
  await expect(dialog).toContainText('Cemento portland: 1 kg');
  await expect(dialog).not.toContainText('Cal hidráulica');
  await confirm.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  const retry = dialog.getByRole('button', { name: 'Reintentar', exact: true });
  await expect(retry).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toMatchObject({ deliveryNote: firstRemito, locationId: dest.id, lines: [{ quantity: '1' }] });
  await retry.tap();
  await toast(page, 'Recepción registrada correctamente');
  expect(sent).toHaveLength(2);
  expect(sent[0].key).toBeTruthy();
  expect(sent[1]).toEqual(sent[0]);

  await expect(page.getByText('Recepción parcial', { exact: true })).toBeVisible();
  await expect(page.getByText('Pendiente 1 kg', { exact: true })).toBeVisible();
  const history = page.getByTestId('receipt-history');
  const first = history.getByTestId('receipt-item').filter({ hasText: firstRemito });
  await expect(first).toHaveCount(1);
  await expect(first).toContainText('Jefe Demo');
  expect(await stock(cement)).toBe(initialCement + 1);
  expect(await stock(cal.id)).toBe(initialCal);

  await page.goto('/recepciones');
  const partial = page.getByTestId('pending-receipts-PARTIALLY_RECEIVED');
  await partial.getByRole('button', { name: new RegExp(`^OC-${order.number}\\b`) }).tap();
  const secondRemito = `RM-${SUF}-2`;
  await page.getByLabel('N.º de remito').fill(secondRemito);
  await page.getByRole('button', { name: 'Recibir todo lo pendiente' }).tap();
  await expect(cementInput).toHaveValue('1');
  await expect(calInput).toHaveValue('0,00000008');
  await review.tap();
  await confirm.tap();
  await expect(page.getByText('Recibida', { exact: true })).toBeVisible();
  await expect(history.getByTestId('receipt-item')).toHaveCount(2);
  await expect(history).toContainText(secondRemito);
  expect(await stock(cement)).toBe(initialCement + 2);
  expect(await stock(cal.id)).toBeCloseTo(initialCal + 0.00000008, 9);
  await compras.dispose();
  await gerencia.dispose();
});

test('consumo desde el celular', async ({ page }) => {
  await login(page, 'JEFE_OBRA');
  await page.locator('#contenido').getByRole('link', { name: /Consumo/ }).first().tap();
  await page.waitForURL(/\/stock\/movimientos\/nuevo/);
  await page.getByRole('button', { name: 'Consumo en obra' }).tap();
  await pickMaterial(page, 'CEM-001');
  await selectByText(page.getByLabel('Obra (origen)'), 'OBRA-OBR-DEMO-01');
  await expect(page.getByText(/Saldo actual en/)).toBeVisible();
  await page.getByLabel(/^Cantidad/).fill('1');
  await noHorizontalScroll(page, 'consumo');
  await page.screenshot({ path: `${EVID}/15-movil-consumo.png`, fullPage: true });
  await page.getByRole('button', { name: 'Revisar y confirmar' }).tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar movimiento' }).tap();
  await toast(page, 'Movimiento registrado correctamente', 'Consumo en obra');
});

test('devolución desde el celular: obra → material → galpón → cantidad → confirmar', async ({ page }) => {
  // PREPARACIÓN: saldo conocido en la obra del Jefe (ajuste de Gerencia por API).
  const admin = await apiAs('GERENCIA');
  const loc = await byCode<{ id: string; code: string }>(admin, '/locations', 'OBRA-OBR-DEMO-01');
  const cem = await byCode<{ id: string; code: string }>(admin, '/materials', 'CEM-001');
  await admin.send('POST', '/movements', { type: 'ADJUSTMENT', direction: 'IN', reason: `Preparación devolución ${SUF}`, materialId: cem.id, destinationId: loc.id, quantity: '3' }, `e2e-dev-${SUF}`);
  await admin.dispose();
  const econ: string[] = [];
  page.on('request', (r) => /\/api\/v1\/(users|prices|suppliers|budgets|apu-items)/.test(r.url()) && econ.push(r.url()));

  await login(page, 'JEFE_OBRA');
  await page.goto('/stock/movimientos/nuevo');
  await page.getByRole('button', { name: 'Devolución' }).tap();
  await pickMaterial(page, 'CEM-001');
  await chooseOption(page.getByLabel('Obra (origen)'), loc.id);
  await expect(page.getByText(/Saldo actual en/)).toBeVisible();
  const dest = page.getByLabel('Devolver a (galpón o patio)');
  await chooseOption(dest,{label:'GAL-01'});
  await page.getByLabel(/^Cantidad/).fill('2');
  await noHorizontalScroll(page, 'devolución');
  await page.screenshot({ path: `${EVID}/20-movil-devolucion-jefe.png`, fullPage: true });
  await page.getByRole('button', { name: 'Revisar y confirmar' }).tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar movimiento' }).tap();
  await toast(page, 'Movimiento registrado correctamente', 'Devolución');
  await expect(page.getByTestId('movement-created-source')).toContainText('Obra Demo Norte');
  await expect(page.getByTestId('movement-created-destination')).toContainText('Galpón Demo Central');
  await expect(page.getByTestId('movement-created-actor')).toHaveText('Jefe Demo');
  await page.getByTestId('movement-created').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${EVID}/21-movil-devolucion-registrada.png` });
  // Historial con nombres (sin /users).
  await page.goto('/stock/movimientos');
  await expect(page.getByText('Galpón Demo Central').locator('visible=true').first()).toBeVisible();
  await expect(page.getByText('Jefe Demo').locator('visible=true').first()).toBeVisible();
  await noHorizontalScroll(page, 'movimientos');
  expect(econ).toEqual([]);
});

import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { apiAs, byCode, login, ORIGIN, uid } from './helpers';
import type { Schemas } from '../lib/api';

async function createOrder(workOrder = false) {
  const api = await apiAs('COMPRAS');
  try {
    const [material, supplier, destination] = await Promise.all([
      byCode<Schemas['Material']>(api, '/materials', 'CEM-001'),
      byCode<Schemas['Supplier']>(api, '/suppliers', 'PROV-DEMO-1'),
      byCode<Schemas['Location']>(api, '/locations', workOrder ? 'OBRA-OBR-DEMO-01' : 'GAL-01'),
    ]);
    return await api.send<Schemas['OrderDetail']>('POST', '/purchase-orders', {
      workId: destination.workId ?? undefined, destinationId: destination.id, supplierId: supplier.id,
      currency: 'ARS', taxBasis: 'EXCLUDED',
      lines: [{ materialId: material.id, quantity: '3', unitPrice: '100', baseQuantity: '1' }],
    }, uid());
  } finally {
    await api.dispose();
  }
}

async function issue(order: Schemas['OrderDetail']) {
  const api = await apiAs('COMPRAS');
  try {
    await api.send('POST', `/purchase-orders/${order.id}/status`, { status: 'ISSUED' }, uid());
  } finally {
    await api.dispose();
  }
  return order;
}

type ShareProbe = {
  active: boolean | undefined;
  rejectFile: boolean;
  error: string;
  calls: { keys: string[]; files: { name: string; type: string; bytes: number[]; isFile: boolean }[] }[];
};
declare global {
  interface Window {
    shareProbe: ShareProbe;
  }
}

// Sólo se simula el menú nativo. El PDF llega del backend real por la ruta autenticada.
async function mockShare(page: Page, capability: 'files' | 'links' = 'files') {
  await page.addInitScript((support) => {
    const probe: ShareProbe = { active: true, rejectFile: false, error: '', calls: [] };
    window.shareProbe = probe;
    Object.defineProperty(navigator, 'userActivation', { get: () => probe.active === undefined
      ? undefined
      : { isActive: probe.active } });
    Object.defineProperty(navigator, 'canShare', {
      value: ({ files }: ShareData) =>
        !files?.length || (support === 'files' && (!probe.rejectFile || files[0].size === 5)),
    });
    Object.defineProperty(navigator, 'share', {
      value: async (data: ShareData) => {
        probe.calls.push({
          keys: Object.keys(data),
          files: await Promise.all((data.files ?? []).map(async (file) => ({
            name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())], isFile: file instanceof File,
          }))),
        });
        if (probe.error) throw new DOMException('Menú simulado', probe.error);
      },
    });
  }, capability);
}

const shareButton = (page: Page) => page.getByRole('button', { name: 'Compartir PDF', exact: true });
const preparedButton = (page: Page) => page.getByRole('button', { name: 'Compartir PDF preparado', exact: true });
const downloadButton = (page: Page) => page.getByRole('button', { name: 'PDF', exact: true });
const pdfPath = (order: Schemas['OrderDetail']) => `/api/v1/purchase-orders/${order.id}/pdf`;
const detail = (order: Schemas['OrderDetail']) => `/ordenes/${order.id}`;

for (const width of [390, 360]) {
  test(`Compras comparte los bytes originales del PDF a ${width} px`, async ({ page }) => {
    const order = await issue(await createOrder());
    await mockShare(page);
    await page.setViewportSize({ width, height: 844 });
    await login(page, 'COMPRAS');
    await page.goto(detail(order));
    await expect(shareButton(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    const fetched: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith(pdfPath(order))) fetched.push(request.method());
    });

    let release = () => {};
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let original: Buffer = Buffer.alloc(0);
    await page.route(`**${pdfPath(order)}`, async (route) => {
      await pending;
      const response = await route.fetch();
      original = await response.body();
      await route.fulfill({ response });
    }, { times: 1 });
    const pdfResponse = page.waitForResponse((response) => response.url().endsWith(pdfPath(order)));
    try {
      await shareButton(page).tap();
      await expect(shareButton(page)).toBeDisabled();
      await expect(downloadButton(page)).toBeDisabled();
      if (width === 360) await page.evaluate(() => { window.shareProbe.active = false; });
    } finally {
      release();
    }
    const response = await pdfResponse;
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toBe('application/pdf');
    expect(original.subarray(0, 5).toString()).toBe('%PDF-');

    if (width === 360) {
      await expect(preparedButton(page)).toBeVisible();
      expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.evaluate(() => { window.shareProbe.active = true; });
      await preparedButton(page).tap();
    }
    await expect(shareButton(page)).toBeEnabled();
    expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([{
      keys: ['files'],
      files: [{ name: `OC-${order.number}.pdf`, type: 'application/pdf', bytes: [...original], isFile: true }],
    }]);
    expect(fetched).toEqual(['GET']);
    expect(downloads).toEqual([]);
  });
}

test('Conserva la descarga en escritorio y en móviles sin archivos compartibles', async ({ page, browser, baseURL }) => {
  const order = await issue(await createOrder());
  const desktopContext = await browser.newContext({
    baseURL, hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 },
  });
  const desktop = await desktopContext.newPage();
  try {
    await mockShare(page, 'links');
    await mockShare(desktop);
    for (const view of [page, desktop]) {
      await login(view, 'COMPRAS');
      await view.goto(detail(order));
      await expect(downloadButton(view)).toBeVisible();
      await expect(shareButton(view)).toHaveCount(0);
      const pending = view.waitForEvent('download');
      await downloadButton(view).click();
      const download = await pending;
      expect(download.suggestedFilename()).toBe(`OC-${order.number}.pdf`);
      expect((await readFile(await download.path())).subarray(0, 5).toString()).toBe('%PDF-');
      expect(await view.evaluate(() => window.shareProbe.calls)).toEqual([]);
    }
  } finally {
    await desktopContext.close();
  }
});

test('La cancelación es silenciosa y un error nativo permite reintentar', async ({ page }) => {
  const order = await issue(await createOrder());
  await mockShare(page);
  await login(page, 'COMPRAS');
  await page.goto(detail(order));
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));

  await page.evaluate(() => { window.shareProbe.error = 'AbortError'; });
  await shareButton(page).tap();
  await expect(shareButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.shareProbe.calls.length)).toBe(1);
  await expect(page.getByText('No se pudo compartir el PDF')).toHaveCount(0);
  expect(downloads).toEqual([]);

  await page.evaluate(() => { window.shareProbe.error = 'DataError'; });
  await shareButton(page).tap();
  await expect(page.getByText('No se pudo compartir el PDF')).toBeVisible();
  await expect(page.getByText('Volvé a intentar o descargá el archivo con el botón PDF.')).toBeVisible();
  await expect(downloadButton(page)).toBeEnabled();

  await page.evaluate(() => { window.shareProbe.error = ''; });
  await shareButton(page).tap();
  await expect(shareButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.shareProbe.calls.length)).toBe(3);
  expect(downloads).toEqual([]);

  await page.evaluate(() => {
    window.shareProbe.active = undefined;
    window.shareProbe.error = 'NotAllowedError';
  });
  await shareButton(page).tap();
  await expect(preparedButton(page)).toBeEnabled();
  await page.evaluate(() => { window.shareProbe.error = ''; });
  await preparedButton(page).tap();
  await expect(shareButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.shareProbe.calls.length)).toBe(5);
});

test('Consulta canShare con el archivo real antes de invocar el menú', async ({ page }) => {
  const order = await issue(await createOrder());
  await mockShare(page);
  await login(page, 'COMPRAS');
  await page.goto(detail(order));
  await expect(shareButton(page)).toBeVisible();
  await page.evaluate(() => { window.shareProbe.rejectFile = true; });
  await shareButton(page).tap();
  await expect(page.getByText(/Este dispositivo no puede compartir el archivo/)).toBeVisible();
  await expect(shareButton(page)).toHaveCount(0);
  await expect(downloadButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([]);
});

test('El botón respeta los estados de emisión y recepción', async ({ page }) => {
  const order = await createOrder();
  await mockShare(page);
  await login(page, 'COMPRAS');
  const api = await apiAs('COMPRAS');
  const load = async (status: string, allowed: boolean) => {
    await page.goto(detail(order));
    await expect(page.getByText(status, { exact: true }).first()).toBeVisible();
    await expect(shareButton(page)).toHaveCount(allowed ? 1 : 0);
  };
  try {
    await load('Borrador', false);
    await issue(order);
    await load('Emitida', true);
    const cancelled = await issue(await createOrder());
    await api.send('POST', `/purchase-orders/${cancelled.id}/status`, { status: 'CANCELLED' }, uid());
    await page.goto(detail(cancelled));
    await expect(page.getByText('Anulada', { exact: true }).first()).toBeVisible();
    await expect(shareButton(page)).toHaveCount(0);
    for (const status of ['Recepción parcial', 'Recibida']) {
      await api.send('POST', `/purchase-orders/${order.id}/receipts`, {
        deliveryNote: `RM-${uid()}`, locationId: order.destinationId,
        lines: [{ orderLineId: order.lines[0].id, quantity: status === 'Recepción parcial' ? '1' : '2' }],
      }, uid());
      await load(status, true);
    }
  } finally {
    await api.dispose();
  }
});

test('Un perfil restringido no puede pedir el PDF y la API devuelve 403', async ({ page }) => {
  const order = await issue(await createOrder(true));
  await mockShare(page);
  await login(page, 'JEFE_OBRA');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith(pdfPath(order))) requests.push(request.url());
  });
  await page.goto(detail(order));
  await expect(page.getByRole('heading', { name: `OC-${order.number}` })).toBeVisible();
  await expect(shareButton(page)).toHaveCount(0);
  await expect(downloadButton(page)).toHaveCount(0);
  expect(requests).toEqual([]);
  expect((await page.request.get(pdfPath(order))).status()).toBe(403);
});

test('Gestiona 403 y 401 del PDF sin abrir el menú nativo', async ({ page }) => {
  const order = await issue(await createOrder());
  await mockShare(page);
  await login(page, 'COMPRAS');
  await page.goto(detail(order));
  const routePath = `**${pdfPath(order)}`;
  await page.route(routePath, (route) => route.fulfill({ status: 403, json: {} }), { times: 1 });
  await shareButton(page).tap();
  await expect(page.getByText('No tenés permisos para esta operación.')).toBeVisible();
  await expect(shareButton(page)).toBeEnabled();
  await expect(downloadButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([]);

  expect((await page.request.post('/api/v1/auth/logout', { headers: ORIGIN })).ok()).toBe(true);
  const unauthorized = page.waitForResponse((res) => res.url().endsWith(pdfPath(order)));
  await shareButton(page).tap();
  expect((await unauthorized).status()).toBe(401);
  expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([]);
  await page.waitForURL('**/login?next=*');
});

test('Descarta el archivo preparado al confirmar precios, salir del detalle o cerrar sesión', async ({ page }) => {
  const order = await issue(await createOrder());
  await mockShare(page);
  await login(page, 'COMPRAS');
  await page.goto(detail(order));
  await page.evaluate(() => { window.shareProbe.active = false; });
  await shareButton(page).tap();
  await expect(preparedButton(page)).toBeVisible();

  await page.getByRole('button', { name: 'Actualizar precios' }).tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: /Precio confirmado/ }).fill('123');
  await dialog.getByRole('button', { name: 'Confirmar precios' }).tap();
  await expect(page.getByText('Precios confirmados')).toBeVisible();
  await expect(shareButton(page)).toBeEnabled();
  await expect(preparedButton(page)).toHaveCount(0);

  await shareButton(page).tap();
  await expect(preparedButton(page)).toBeVisible();
  await page.locator('header.top').getByRole('link', { name: 'Órdenes de compra' }).tap();
  await page.waitForURL('**/ordenes');
  await page.goBack();
  await expect(shareButton(page)).toBeEnabled();
  await expect(preparedButton(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.shareProbe.calls)).toEqual([]);

  await shareButton(page).tap();
  await expect(preparedButton(page)).toBeVisible();
  await page.getByRole('button', { name: 'Abrir menú' }).tap();
  await page.getByRole('button', { name: 'Cerrar sesión' }).tap();
  await page.waitForURL('**/login');
  await login(page, 'COMPRAS');
  await page.goto(detail(order));
  await expect(shareButton(page)).toBeEnabled();
  await expect(preparedButton(page)).toHaveCount(0);
});

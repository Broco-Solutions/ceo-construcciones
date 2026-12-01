import { chooseOption } from './helpers';
// Recorrido completo encadenado POR LA UI sobre una obra propia de la corrida:
// Obra → APU → Cómputo → Presupuesto (versión + referencia) → Pedido (Jefe) → Cotización → OC (emisión)
// → Recepción (Jefe) → Reserva → Transferencia → Consumo (Jefe) → Devolución (Jefe) → Reporte.
// El reporte se verifica contra las cantidades realizadas, leyendo valores de la UI y de la API (sin recalcular economía).
// La API directa se usa SÓLO para PREPARACIÓN (asignación del Jefe y stock inicial de galpón) y lectura.
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  apiAs,
  assignJefe,
  byCode,
  confirmModal,
  login,
  pickMaterial,
  SUFFIX,
  toast,
  type Api,
  type RoleKey,
} from './helpers';

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const SUF = SUFFIX();
const W = { code: '', name: `Obra Recorrido ${SUF}` };
const APU = `Revoque recorrido ${SUF}`;
const COMP = `Cómputo recorrido ${SUF}`;
const day = (d: number) =>
  new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
const st: {
  workId?: string;
  locId?: string;
  whId?: string;
  requestId?: string;
  orderId?: string;
  orderNumber?: string;
} = {};

async function pick(select: Locator, text: string) {
  await chooseOption(select, {label:text});
}
async function as(
  browser: Browser,
  role: RoleKey,
  fn: (p: Page) => Promise<void>,
) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    await login(p, role);
    await fn(p);
  } finally {
    await ctx.close();
  }
}

let admin: Api;
test.beforeAll(async () => {
  admin = await apiAs('GERENCIA');
});
test.afterAll(async () => admin?.dispose());

test('recorrido completo de una obra', async ({ browser }) => {
  // 1. Obra (Gerencia)
  await as(browser, 'GERENCIA', async (p) => {
    await p.goto('/obras');
    await p.getByRole('button', { name: 'Nueva obra' }).click();
    const dlg = p.getByRole('dialog');
    await dlg.getByLabel('Nombre').fill(W.name);
    await chooseOption(dlg
      .getByLabel('Cliente principal'), { label: 'CLI-DEMO-01 · Cliente Demo' });
    await pick(dlg.getByLabel('Responsable'), 'jefe@demo.local');
    await dlg.getByRole('button', { name: 'Crear obra' }).click();
    await toast(p, 'Obra creada correctamente');
    await p.waitForURL(/\/obras\/[^/]+$/);
    st.workId = p.url().split('/').pop()!;
    W.code = (await admin.get<{ code: string }>(`/works/${st.workId}`)).code;
    expect(W.code).toMatch(/^OBR-\d{3,}$/);
  });
  // PREPARACIÓN: asignar la obra al Jefe (conserva sus obras actuales) y leer ubicaciones.
  await assignJefe(admin, st.workId!);
  st.locId = (
    await byCode<{ id: string; code: string }>(
      admin,
      '/locations',
      `OBRA-${W.code}`,
    )
  ).id;
  st.whId = (
    await byCode<{ id: string; code: string }>(admin, '/locations', 'GAL-01')
  ).id;

  // 2. APU (Cómputo): 2 kg de cemento por m², mano de obra explícita.
  await as(browser, 'COMPUTO', async (p) => {
    await p.goto('/apu/nuevo');
    await pick(p.getByLabel('Rubro'), 'Revoques');
    await p.getByLabel('Nombre del ítem').fill(APU);
    await pick(p.getByLabel('Unidad de trabajo'), 'Metro cuadrado (m²)');
    await p.getByRole('button', { name: 'Agregar material' }).click();
    await pick(p.getByLabel('Material 1', { exact: true }), 'CEM-001');
    await p
      .getByLabel(/^Consumo/)
      .first()
      .fill('2');
    await p.getByLabel('Importe de mano de obra').fill('150');
    await p.getByLabel('Moneda').selectOption('ARS');
    await chooseOption(p.getByLabel('Base impositiva'), { index: 1 });
    await p.getByRole('button', { name: 'Crear actividad' }).click();
    await toast(p, 'Actividad creada correctamente');
    await p.waitForURL(/\/apu\/(?!nuevo)[^/]+$/);

    // 3. Cómputo: 10 m² → 20 kg previstos.
    await p.goto(`/computos/nuevo?workId=${st.workId}`);
    await p.getByLabel('Nombre').fill(COMP);
    await p.getByRole('button', { name: 'Agregar ítem' }).click();
    await pick(p.getByLabel('Actividad de obra').first(), APU);
    await p
      .getByLabel(/^Cantidad/)
      .first()
      .fill('10');
    await p.getByRole('button', { name: 'Crear cómputo' }).click();
    await toast(p, 'Cómputo creado correctamente');
    await p.waitForURL(/\/computos\/(?!nuevo)[^/]+$/);
  });

  // 4. Presupuesto con versión y referencia (Gerencia).
  await as(browser, 'GERENCIA', async (p) => {
    const computations = await admin.list<{ id: string; name: string }>(
      `/computations?workId=${st.workId}`,
    );
    const computation = computations.data.find((c) => c.name === COMP)!;
    await p.goto(
      `/presupuestos/nuevo?workId=${st.workId}&computationId=${computation.id}`,
    );
    await expect(p.getByLabel('Obra', { exact: true })).toHaveAttribute(
      'data-selected-id',
      st.workId!,
    );
    await expect(p.getByLabel('Cómputo de origen')).toHaveValue(computation.id);
    await expect(p.getByText(`${COMP} · 1 actividad`, { exact: true })).toBeVisible();
    await p.getByLabel('Nombre').fill(`Presupuesto recorrido ${SUF}`);
    await p.getByRole('button', { name: 'Crear presupuesto' }).click();
    await p.waitForURL(/\/presupuestos\/editor\/[^/?]+$/);
    await expect(p.getByText(`${W.name} · Sin emitir`, { exact: true })).toBeVisible();
    await expect(p.getByLabel(`Cantidad · ${APU}`, { exact: true })).toHaveValue('10');
    await p.getByRole('button', { name: APU, exact: true }).click();
    const composition = p.getByRole('dialog', { name: 'Composición del costo' });
    await expect(composition.getByLabel('Cemento portland · consumo por unidad (kg)')).toHaveValue('2');
    // El borrador nace sin IVA y la mano de obra del APU se cargó con IVA.
    await composition.getByLabel('Mano de obra por unidad').fill('150');
    await composition.getByLabel('Cemento portland · precio por kg').fill('1000');
    await composition.getByRole('button', { name: 'Listo', exact: true }).click();

    await p.getByRole('tab', { name: 'Precio de venta', exact: true }).click();
    await expect(p.locator('.budget-summary')).toContainText('21.500,00');
    await p.getByRole('tab', { name: 'Presentación y PDF', exact: true }).click();
    const download = p.waitForEvent('download');
    await p.getByRole('button', { name: 'Emitir y descargar', exact: true }).click();
    expect(await (await download).failure()).toBeNull();
    await toast(p, 'Revisión R1 emitida');
    await p.getByRole('tab', { name: 'Historial', exact: true }).click();
    const revision = p.locator('.row').filter({
      has: p.getByText('Revisión R1', { exact: true }),
    });
    await expect(revision.getByText('Referencia para materiales', { exact: true })).toBeVisible();
  });

  // 5. Pedido (Jefe): 20 kg de cemento, con lo previsto de la referencia a la vista.
  await as(browser, 'JEFE_OBRA', async (p) => {
    await p.goto('/pedidos/nuevo');
    await p.getByRole('button', { name: new RegExp(W.code) }).click();
    await p.getByRole('button', { name: /Revoques/ }).click();
    await expect(p.getByTestId('planned-summary')).toBeVisible();
    await p.getByLabel(/^Cantidad de Cemento portland/).fill('20');
    await p.getByRole('button', { name: 'Siguiente' }).click();
    await p.getByLabel('Fecha requerida').fill(day(10));
    await p.getByRole('button', { name: 'Siguiente' }).click();
    await p.getByRole('button', { name: 'Enviar pedido' }).click();
    await confirmModal(p, 'Enviar');
    await toast(p, 'Pedido enviado a Compras');
    await p.waitForURL(/\/pedidos\/(?!nuevo)[^/]+$/);
    st.requestId = p.url().split('/').pop()!;
  });

  // 6-7. Cotización y OC emitida (Compras).
  await as(browser, 'COMPRAS', async (p) => {
    await p.goto(`/pedidos/${st.requestId}`);
    await p.getByRole('button', { name: 'Tomar en proceso' }).click();
    await confirmModal(p, /Confirmar|Tomar en proceso/);
    await toast(p, 'Pedido marcado en proceso');
    await p.goto(`/cotizaciones/${st.requestId}`);
    await p.getByRole('button', { name: 'Cargar cotización' }).click();
    const dlg = p.getByRole('dialog');
    await chooseOption(dlg
      .getByLabel('Proveedor', {exact:true}), { label: 'Corralón Demo Sur' });
    await dlg.getByLabel('Válida hasta').fill(day(30));
    await dlg
      .getByLabel(/^Precio \(ARS\)/)
      .first()
      .fill('1000');
    await dlg.getByRole('button', { name: 'Guardar cotización' }).click();
    await toast(p, 'Cotización cargada correctamente');
    await p
      .getByRole('button', { name: 'Seleccionar esta oferta' })
      .first()
      .click();
    await confirmModal(p, 'Confirmar');
    await toast(p, 'Cotización de Corralón Demo Sur seleccionada');
    await p
      .getByRole('link', { name: 'Generar OC con la seleccionada' })
      .click();
    await p.waitForURL(/\/ordenes\/nueva/);
    await chooseOption(p.getByLabel('Destino de entrega'), st.locId!);
    await p.getByRole('button', { name: 'Revisar y crear' }).click();
    await confirmModal(p, /Confirmar|Crear/);
    await toast(p, /Orden OC-\d+ creada como borrador/);
    await p.waitForURL(/\/ordenes\/(?!nueva)[^/]+$/);
    st.orderId = p.url().split('/').pop()!;
    await expect(p.getByRole('heading', { level: 1 })).toHaveText(/^OC-\d+$/);
    st.orderNumber = (
      await p.getByRole('heading', { level: 1 }).innerText()
    ).trim();
    await p.getByRole('button', { name: 'Emitir' }).click();
    await confirmModal(p, 'Emitir');
    await toast(p, `Orden ${st.orderNumber} emitida`);
    await expect(p.getByTestId('oc-total-amount')).toHaveText(/ARS 20\.000,00/);
  });

  // 8. Recepción total (Jefe) con historial nominal.
  await as(browser, 'JEFE_OBRA', async (p) => {
    await p.goto(`/recepciones/${st.orderId}`);
    await p.getByLabel('N.º de remito').fill(`RJ-${SUF}`);
    await expect(p.getByText('Destino de recepción')).toBeVisible();
    await expect(p.getByLabel('Ubicación que recibe')).toHaveCount(0);
    await p.getByTestId('receive-all-pending').click();
    await expect(
      p.getByLabel(/^Cantidad recibida de Cemento portland/),
    ).toHaveValue('20');
    await p.getByRole('button', { name: 'Revisar recepción' }).click();
    await confirmModal(p, 'Confirmar recepción');
    await toast(p, 'Recepción registrada correctamente');
    await expect(p.getByTestId('receipt-history')).toContainText('Jefe Demo');
    await expect(p.getByTestId('receipt-history')).toContainText(`RJ-${SUF}`);
  });

  // PREPARACIÓN: stock en galpón para reservar y transferir.
  await admin.send(
    'POST',
    '/movements',
    {
      type: 'ADJUSTMENT',
      direction: 'IN',
      reason: `Preparación recorrido ${SUF}`,
      materialId: (
        await byCode<{ id: string; code: string }>(
          admin,
          '/materials',
          'CEM-001',
        )
      ).id,
      destinationId: st.whId,
      quantity: '10',
    },
    `e2e-jrn-${SUF}`,
  );

  // 9-10. Reserva y transferencia (Compras): 5 kg galpón → obra.
  await as(browser, 'COMPRAS', async (p) => {
    await p.goto('/stock/reservas');
    await p.getByRole('button', { name: /Nueva reserva/ }).click();
    const dlg = p.getByRole('dialog');
    await pick(dlg.getByLabel('Material', { exact: true }), 'CEM-001');
    await chooseOption(dlg.getByLabel('Origen (galpón o patio)'), st.whId!);
    await pick(dlg.getByLabel('Obra destino'), W.code);
    await dlg.getByLabel(/^Cantidad/).fill('5');
    await dlg.getByRole('button', { name: 'Reservar' }).click();
    await toast(p, 'Reserva creada correctamente');
    await p.goto('/stock/movimientos/nuevo?type=TRANSFER');
    await pickMaterial(p, 'CEM-001');
    await chooseOption(p.getByLabel('Origen', { exact: true }), st.whId!);
    await chooseOption(p.getByLabel('Destino', { exact: true }), st.locId!);
    await p.getByLabel(/^Cantidad/).fill('5');
    await pick(p.getByLabel('Satisfacer reserva (opcional)'), 'Reservado 5');
    await p.getByRole('button', { name: 'Revisar y confirmar' }).click();
    await confirmModal(p, 'Confirmar movimiento');
    await toast(p, 'Movimiento registrado correctamente', 'Transferencia');
  });

  // 11-12. Consumo 8 kg y devolución 3 kg (Jefe).
  await as(browser, 'JEFE_OBRA', async (p) => {
    await p.goto('/stock/movimientos/nuevo');
    await p.getByRole('button', { name: 'Consumo en obra' }).click();
    await pickMaterial(p, 'CEM-001');
    await chooseOption(p.getByLabel('Obra (origen)'), st.locId!);
    await expect(p.getByText(/Saldo actual en/)).toContainText('25');
    await p.getByLabel(/^Cantidad/).fill('8');
    await chooseOption(p.getByLabel('Rubro (opcional)'), { label: 'Revoques' });
    await p.getByRole('button', { name: 'Revisar y confirmar' }).click();
    await confirmModal(p, 'Confirmar movimiento');
    await toast(p, 'Movimiento registrado correctamente', 'Consumo en obra');
    await p.getByRole('button', { name: 'Devolución' }).click();
    await pickMaterial(p, 'CEM-001');
    await chooseOption(p.getByLabel('Obra (origen)'), st.locId!);
    await chooseOption(p.getByLabel('Devolver a (galpón o patio)'), st.whId!);
    await p.getByLabel(/^Cantidad/).fill('3');
    await p.getByRole('button', { name: 'Revisar y confirmar' }).click();
    await confirmModal(p, 'Confirmar movimiento');
    await toast(p, 'Movimiento registrado correctamente', 'Devolución');
    await expect(p.getByTestId('movement-created-actor')).toHaveText(
      'Jefe Demo',
    );
    await expect(p.getByTestId('movement-created-source')).toContainText(
      W.name,
    );
  });

  // 13. Reporte (Gerencia): coherente con lo realizado.
  const rep = await admin.get<{
    version: { number: number } | null;
    rows: Record<string, string | null>[];
  }>(`/reports/materials?workId=${st.workId}`);
  const row = rep.rows.find((r) => r.code === 'CEM-001')!;
  expect(rep.version?.number).toBe(1);
  const n = (v: string | null) =>
    v === null ? null : v.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  expect(n(row.planned)).toBe('20');
  expect(n(row.requested)).toBe('20');
  expect(n(row.purchased)).toBe('20');
  expect(n(row.received)).toBe('20');
  expect(n(row.consumed)).toBe('8');
  expect(n(row.physical)).toBe('14'); // 20 recibidos + 5 transferidos − 8 consumidos − 3 devueltos
  await as(browser, 'GERENCIA', async (p) => {
    await p.goto(`/reportes?workId=${st.workId}`);
    await expect(p.getByTestId('report-reference-version')).toContainText(
      'versión 1',
    );
    const tr = p
      .locator('#contenido table tbody tr')
      .filter({ hasText: 'CEM-001' })
      .locator('visible=true');
    await expect(tr).toHaveCount(1);
    const cells = await tr.locator('td').allInnerTexts();
    // Previsto, Pedido, Comprado, Recibido, Consumido, Físico obra
    expect(cells.slice(1, 7)).toEqual([
      '20 kg',
      '20 kg',
      '20 kg',
      '20 kg',
      '8 kg',
      '14 kg',
    ]);
    await p.screenshot({
      path: 'docs/evidencia/10-reporte-seguimiento.png',
      fullPage: true,
    });
  });
});

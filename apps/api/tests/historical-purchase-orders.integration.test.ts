import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/core/db";
import { historicalOrderSourceSchema } from "../src/modules/historical-purchase-orders";
import { assertClosureContract, closureFixture } from "./closure-fixture";

const path = "historical-purchase-orders";
const recordedAt = new Date("2021-06-15T12:34:56Z");
const source = {
  num: "00001",
  numOCPDF: 1,
  ts: recordedAt.getTime(),
  estado: "original",
  fecha: "15/06/21",
  fechaEntregaReal: "22/06/21",
  obraId: "obra-sintética",
  provId: "proveedor-sintético",
  responsable: "Responsable de prueba",
  rubro: "Rubro de prueba",
  comentario: "Primera línea\nSegunda línea",
  notas: "  Nota original  ",
  notasInternas: [{ ts: 1623761000000, txt: "Nota interna sintética" }],
  urgente: false,
  cargadaHolistor: true,
};
const items = [
  { desc: "  Cemento sintético · bolsa (50 kg)  ", cant: "12,50", unit: "" },
  { desc: "Material libre\nNueva línea", cant: "-", unit: "un" },
  { desc: "Arena sintética", cant: "0.5000", unit: "m³" },
];

it("valida el JSON histórico sin normalizar sus textos y excluye facturas", () => {
  expect(historicalOrderSourceSchema.parse({ ...source, items })).toEqual({ ...source, items });
  expect(historicalOrderSourceSchema.parse(source)).not.toHaveProperty("items");
  expect(historicalOrderSourceSchema.safeParse({ ...source, factura: "sintética" }).success).toBe(false);
  expect(historicalOrderSourceSchema.safeParse({ ...source, facturas: [] }).success).toBe(false);
  expect(historicalOrderSourceSchema.safeParse({ ...source, items: [{ ...items[0], materialId: "otro" }] }).success).toBe(false);
  expect(historicalOrderSourceSchema.safeParse({ ...source, items: [{ ...items[0], cant: 1 }] }).success).toBe(false);
  expect(historicalOrderSourceSchema.safeParse({ ...source, notasInternas: [{ ...source.notasInternas[0], actor: "otro" }] }).success).toBe(false);
});

describe.skipIf(process.env.RUN_INTEGRATION !== "1")("Órdenes históricas en PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof closureFixture>>;
  let workId: string, supplierId: string, materialId: string, destinationId: string;
  let order: { id: string; number: number; lines: { id: string }[] };
  let linkedId: string, unlinkedId: string;
  let firstHistorical: Parameters<typeof db.historicalPurchaseOrder.create>[0]["data"];
  let snapshot: Awaited<ReturnType<typeof operationalSnapshot>>;

  function receiptBody() {
    return {
      locationId: destinationId,
      deliveryNote: f.tag,
      lines: [{ orderLineId: order.lines[0].id, quantity: "2" }],
    };
  }

  async function operationalSnapshot() {
    return {
      balances: await db.stockBalance.findMany({ where: { materialId }, orderBy: { id: "asc" } }),
      movements: await db.stockMovement.findMany({ where: { materialId }, orderBy: { id: "asc" } }),
      receipts: await db.receipt.findMany({ where: { order: { workId } }, orderBy: { id: "asc" } }),
      reservations: await db.reservation.findMany({ where: { materialId }, orderBy: { id: "asc" } }),
      report: await f.data(`reports/materials?workId=${workId}`),
      netNeeds: await f.data(`net-needs?workId=${workId}`),
      warning: await f.data("purchase-orders/quantity-check", "POST", {
        workId, lines: [{ materialId, quantity: "8" }],
      }),
    };
  }

  beforeAll(async () => {
    f = await closureFixture();
    const actor = await f.data("auth/me");
    const chief = await f.data("auth/me", "GET", undefined, undefined, "JEFE_OBRA");
    const unit = await db.unit.create({ data: { code: f.tag, name: "Unidad sintética" } });
    const category = await db.category.create({ data: { code: f.tag, name: "Rubro sintético" } });
    const material = await db.material.create({
      data: { code: f.tag, name: "Material sintético", unitId: unit.id },
    });
    materialId = material.id;
    const supplier = await db.supplier.create({
      data: { code: f.tag, name: "Proveedor del catálogo" },
    });
    supplierId = supplier.id;
    const work = await db.work.create({ data: {
      code: f.tag, name: "Obra del catálogo",
      assignments: { create: { userId: chief.id } },
      location: { create: { code: f.tag, name: "Destino de prueba", kind: "WORK" } },
    }, include: { location: true } });
    workId = work.id;
    destinationId = work.location!.id;

    await db.budget.create({ data: {
      workId, name: "Presupuesto de prueba",
      versions: { create: {
        number: 1, status: "REFERENCE", currency: "ARS", precision: 2, roundingMode: "HALF_UP",
        createdById: actor.id, snapshot: { materialDemandIncomplete: false },
        materials: { create: { materialId, categoryId: category.id, unitId: unit.id, quantity: "10" } },
      } },
    } });

    order = await f.data("purchase-orders", "POST", {
      workId, supplierId, destinationId, currency: "ARS", taxBasis: "EXCLUDED",
      lines: [{ materialId, quantity: "5", unitPrice: "1", baseQuantity: "1" }],
    });
    await f.data(`purchase-orders/${order.id}/status`, "POST", { status: "ISSUED" });
    await f.data(`purchase-orders/${order.id}/receipts`, "POST", receiptBody());
    const warehouse = await db.location.create({
      data: { code: `GAL-${f.tag}`, name: "Galpón sintético", kind: "WAREHOUSE" },
    });
    await db.stockBalance.create({
      data: { materialId, locationId: warehouse.id, physical: "7", reserved: "0" },
    });
    await f.data("reservations", "POST", { materialId, sourceId: warehouse.id, workId, quantity: "3" });
    snapshot = await operationalSnapshot();

    firstHistorical = {
      sourceId: f.tag, number: 2000000000 + order.number, workName: "Ampliación  NORTE",
      supplierName: `ÁRIDOS del Sur ${f.tag}`, workId, supplierId, recordedAt,
      sourceData: historicalOrderSourceSchema.parse({ ...source, items }),
      importedById: actor.id,
    };
    linkedId = (await db.historicalPurchaseOrder.create({ data: firstHistorical })).id;
    // El mismo número puede existir en los dos orígenes hasta el corte.
    const { fechaEntregaReal: _delivery, notasInternas: _notes, ...unlinkedSource } = source;
    unlinkedId = (await db.historicalPurchaseOrder.create({ data: {
      sourceId: `sin-vinculo-${f.tag}`, number: order.number,
      supplierName: "", workName: "", recordedAt, importedById: actor.id,
      sourceData: unlinkedSource,
    } })).id;
    await db.historicalPurchaseOrder.create({ data: {
      ...firstHistorical, sourceId: `otro-${f.tag}`, number: firstHistorical.number + 1,
      workName: "Ampliación ESTE", sourceData: { ...source, items: [] },
    } });
  });

  afterAll(() => db.$disconnect());

  it("proyecta vínculos, datos originales y renglones libres sin exponer sourceData", async () => {
    const result = await f.data(`${path}?number=${firstHistorical.number}`);
    expect(result).toEqual([{
      id: linkedId, number: firstHistorical.number, supplierName: firstHistorical.supplierName,
      workName: firstHistorical.workName, workId, supplierId, recordedAt: recordedAt.toISOString(),
    }]);
    expect(await f.data(`${path}/${linkedId}`)).toEqual({
      ...result[0], sourceId: firstHistorical.sourceId, originalStatus: source.estado,
      originalDate: source.fecha, actualDeliveryDate: source.fechaEntregaReal,
      responsible: source.responsable, category: source.rubro, comment: source.comentario,
      notes: source.notas, internalNotes: source.notasInternas, lines: items,
      importedAt: expect.any(String),
    });

    const unlinked = await f.data(`${path}/${unlinkedId}`);
    expect(unlinked).toMatchObject({
      supplierId: null, workId: null, supplierName: "", workName: "",
      actualDeliveryDate: null, lines: [], internalNotes: [],
    });
    const stored = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { id: unlinkedId } });
    expect(stored.sourceData).not.toHaveProperty("items");
    expect(unlinked.importedAt).toBe(stored.importedAt.toISOString());
  });

  it("filtra antes de contar y paginar, con coincidencia literal sin tildes ni mayúsculas", async () => {
    const query = `${path}?supplierName=${encodeURIComponent(`aridos del SUR ${f.tag}`)}&pageSize=1`;
    const page = async (number: number) => {
      const response = await f.call(`${query}&page=${number}`);
      expect(response.status).toBe(200);
      const body = await response.json();
      assertClosureContract(path, "GET", 200, body);
      return body;
    };
    expect(await page(1)).toMatchObject({
      data: [{ number: firstHistorical.number + 1 }], pagination: { page: 1, pageSize: 1, total: 2 },
    });
    expect(await page(2)).toMatchObject({
      data: [{ id: linkedId }], pagination: { page: 2, pageSize: 1, total: 2 },
    });
    expect(await page(3)).toMatchObject({ data: [], pagination: { total: 2 } });
    expect(await f.data(`${query}&workName=AMPLIACION%20norte`)).toMatchObject([{ id: linkedId }]);
    expect(await f.data(`${query}&workName=este&number=${firstHistorical.number}`)).toEqual([]);
    expect(await f.data(`${path}?workName=%25`)).toEqual([]);
    for (const filter of ["number=0", "number=1.5", "number=1e2", "number=2147483648", "number=", "page=0", "pageSize=101", `workName=${"a".repeat(201)}`])
      expect((await f.call(`${path}?${filter}`)).status).toBe(422);
  });

  it("rechaza identificador y número duplicados, y exige número positivo en SQL", async () => {
    await expect(db.historicalPurchaseOrder.create({ data: {
      ...firstHistorical, number: firstHistorical.number + 2,
    } })).rejects.toMatchObject({ code: "P2002", meta: { target: ["sourceId"] } });
    await expect(db.historicalPurchaseOrder.create({ data: {
      ...firstHistorical, sourceId: `dup-${f.tag}`,
    } })).rejects.toMatchObject({ code: "P2002", meta: { target: ["number"] } });
    await expect(db.historicalPurchaseOrder.create({ data: {
      ...firstHistorical, sourceId: `zero-${f.tag}`, number: 0,
    } })).rejects.toThrow(/HistoricalPurchaseOrder_number_positive/);
  });

  it("autoriza únicamente los perfiles económicos para listado y detalle", async () => {
    for (const role of ["GERENCIA", "COMPRAS", "COMPUTO"] as const) {
      expect(await f.data(`${path}?number=${firstHistorical.number}`, "GET", undefined, undefined, role))
        .toMatchObject([{ id: linkedId }]);
      expect(await f.data(`${path}/${linkedId}`, "GET", undefined, undefined, role))
        .toMatchObject({ id: linkedId });
    }
    for (const role of ["JEFE_OBRA", "ADMINISTRACION"] as const) {
      for (const url of [path, `${path}/${linkedId}`]) {
        const response = await f.call(url, "GET", undefined, undefined, role);
        expect(response.status).toBe(403);
        assertClosureContract(url, "GET", 403, await response.json());
      }
    }
    expect((await f.call(`${path}/inexistente-${f.tag}`)).status).toBe(404);
  });

  it("mantiene el histórico de sólo lectura y fuera de compras, stock, reportes y faltantes", async () => {
    expect((await f.call(path, "POST", {})).status).toBe(404);
    expect((await f.call(`${path}/${linkedId}`, "PATCH", {})).status).toBe(404);
    expect((await f.call(`${path}/${linkedId}`, "DELETE")).status).toBe(404);
    expect((await f.call(`purchase-orders/${linkedId}`, "PATCH", { notes: "Prueba" })).status).toBe(404);
    expect((await f.call(`purchase-orders/${linkedId}/status`, "POST", { status: "ISSUED" })).status).toBe(404);
    expect((await f.call(`purchase-orders/${linkedId}/receipts`, "POST", receiptBody())).status).toBe(404);
    expect(snapshot.balances).not.toHaveLength(0);
    expect(snapshot.movements).not.toHaveLength(0);
    expect(snapshot.receipts).not.toHaveLength(0);
    expect(snapshot.reservations).not.toHaveLength(0);
    expect(snapshot.report.rows).toContainEqual(expect.objectContaining({ materialId, planned: "10", purchased: "5" }));
    expect(snapshot.netNeeds.rows).toContainEqual(expect.objectContaining({ materialId, planned: "10" }));
    expect(snapshot.warning.warnings).toMatchObject([{ materialId, purchased: "5", excess: "3" }]);
    expect(await operationalSnapshot()).toEqual(snapshot);
  });

  it("busca órdenes operativas por número y conserva los filtros y el acceso por obra", async () => {
    const query = `purchase-orders?number=${order.number}`;
    expect(await f.data(query)).toMatchObject([{ id: order.id, number: order.number }]);
    expect(await f.data(`${query}&workId=${workId}&supplierId=${supplierId}&destinationId=${destinationId}&status=PARTIALLY_RECEIVED&ids=${order.id}`))
      .toMatchObject([{ id: order.id }]);
    expect(await f.data(`${query}&status=DRAFT`)).toEqual([]);
    expect(await f.data(query, "GET", undefined, undefined, "JEFE_OBRA")).toMatchObject([{ id: order.id }]);

    const foreignWork = await db.work.create({
      data: {
        code: `ajena-${f.tag}`, name: "Otra obra",
        location: { create: { code: `ajena-${f.tag}`, name: "Otro destino", kind: "WORK" } },
      },
      include: { location: true },
    });
    const hidden = await f.data("purchase-orders", "POST", {
      workId: foreignWork.id, supplierId, destinationId: foreignWork.location!.id, currency: "ARS", taxBasis: "EXCLUDED",
      lines: [{ materialId, quantity: "1", unitPrice: "1", baseQuantity: "1" }],
    });
    expect(await f.data(`purchase-orders?number=${hidden.number}`, "GET", undefined, undefined, "JEFE_OBRA")).toEqual([]);
    expect((await f.call("purchase-orders?number=-1")).status).toBe(422);
  });
});

describe.skipIf(process.env.RUN_HISTORICAL_LEGACY_TEST !== "1")("Compatibilidad previa a la migración histórica", () => {
  afterAll(() => db.$disconnect());

  it("responde 503 sólo para el nuevo recurso, con las órdenes operativas disponibles", async () => {
    const f = await closureFixture();
    for (const url of [path, `${path}/inexistente`]) {
      const response = await f.call(url);
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.error.code).toBe("FEATURE_NOT_ENABLED");
      assertClosureContract(url, "GET", 503, body);
    }
    expect(await f.data("purchase-orders?number=1234")).toEqual([]);
  });
});

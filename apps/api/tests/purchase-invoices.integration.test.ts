import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/core/db";
import { normalizeInvoiceNumber } from "../src/modules/purchase-invoices";
import { assertClosureContract, closureFixture } from "./closure-fixture";

const resource = "purchase-invoices";
const operational = (orderId: string, allocatedAmount: string | null = null) => ({ orderType: "OPERATIONAL", orderId, allocatedAmount });
const historical = (orderId: string, allocatedAmount: string | null = null) => ({ orderType: "HISTORICAL", orderId, allocatedAmount });

async function fixture() {
  const f = await closureFixture();
  const actor = await f.data("auth/me");
  const unit = await db.unit.create({ data: { code: f.tag, name: "Unidad de prueba" } });
  const material = await db.material.create({ data: { code: f.tag, name: "Material sintético", unitId: unit.id } });
  const supplier = await db.supplier.create({ data: { code: f.tag, name: `Proveedor ${f.tag}` } });
  const other = await db.supplier.create({ data: { code: `Otro-${f.tag}`, name: "Otro proveedor" } });
  const work = await db.work.create({
    data: { code: f.tag, name: `Obra operativa ${f.tag}`,
      location: { create: { code: f.tag, name: "Destino sintético", kind: "WORK" } } },
    include: { location: true },
  });
  const order = (supplierId = supplier.id) => f.data("purchase-orders", "POST", {
    supplierId, workId: work.id, destinationId: work.location!.id, currency: "ARS", taxBasis: "EXCLUDED",
    lines: [{ materialId: material.id, quantity: "4", baseQuantity: "1", unitPrice: "25" }],
  }) as Promise<{ id: string; number: number; lines: { id: string }[] }>;
  const archived = async (number: number, supplierId: string | null) => db.historicalPurchaseOrder.create({
    data: { number, sourceId: randomUUID(), supplierId, supplierName: "Proveedor histórico", workId: work.id,
      workName: `Obra histórica ${f.tag}`, recordedAt: new Date("2022-01-10"), sourceData: {},
      importedById: actor.id },
  });
  return { ...f, actor, order, archived, supplier, other, work, material };
}

describe.skipIf(process.env.RUN_INTEGRATION !== "1" || process.env.RUN_INVOICE_LEGACY_TEST === "1")("Facturas compartidas", () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let one: Awaited<ReturnType<typeof f.order>>;
  let two: typeof one;
  let archive: Awaited<ReturnType<typeof f.archived>>;
  let unlinked: typeof archive;
  let otherOrder: typeof one;
  const make = (number: string, links: ReturnType<typeof operational>[] = [], amount: string | null = "100", currency = amount === null ? null : "ARS") =>
    ({ supplierId: f.supplier.id, number, links, amount, currency });

  beforeAll(async () => {
    f = await fixture();
    one = await f.order();
    two = await f.order();
    otherOrder = await f.order(f.other.id);
    archive = await f.archived(1900000000 + one.number, f.supplier.id);
    unlinked = await f.archived(1950000000 + one.number, null);
  });
  afterAll(() => db.$disconnect());

  it("conserva dos comprobantes por OC, el número original y la diferencia entre cero y nulo", async () => {
    const first = await f.data(resource, "POST", make(" 0001-00001234 ", [operational(one.id, "0")], "0"));
    expect(first).toMatchObject({ number: "0001-00001234", amount: "0", orderCount: 1, paymentStatus: null,
      links: [{ orderType: "OPERATIONAL", orderId: one.id, allocatedAmount: "0" }] });
    const second = await f.data(resource, "POST", make("Fact-A / Á", [operational(one.id)], null));
    expect(second).toMatchObject({ amount: null, currency: null, links: [{ allocatedAmount: null }] });
    expect(await f.data(`${resource}?orderId=${one.id}`)).toHaveLength(2);
    expect(await f.data(`${resource}?number=1-1234&orderId=${one.id}`)).toMatchObject([{ id: first.id }]);
    expect(await normalizeInvoiceNumber(db, "  0001 - 00001234 ")).toBe(await normalizeInvoiceNumber(db, "1-1234"));
    expect(await normalizeInvoiceNumber(db, " ab /   Á-00 ")).toBe("AB / Á-00");
    expect(await f.data(`purchase-orders/${one.id}`)).toMatchObject({ invoiceNumber: null, invoiceLoadedAt: null });
    for (const [path, input] of [
      [`purchase-orders/${one.id}/invoice-reference`, { invoiceNumber: "otra" }],
      [`order-administration/${one.id}/invoice`, { invoiceNumber: "otra", amount: "1", currency: "ARS" }],
      [`order-administration/${one.id}/payment`, { paymentStatus: "PAID" }],
    ] as const) {
      const response = await f.call(path, "PUT", input);
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe("USE_PURCHASE_INVOICES");
    }
  });

  it("los endpoints individuales completan una referencia sin reemplazar otro comprobante", async () => {
    const order = await f.order();
    await f.data(`purchase-orders/${order.id}/invoice-reference`, "PUT", { invoiceNumber: "0008-000123" });
    await f.data(`order-administration/${order.id}/invoice`, "PUT", {
      invoiceNumber: "8-123", amount: "123.45", currency: "USD",
    });
    expect(await f.data(`order-administration/${order.id}`)).toMatchObject({
      invoiceNumber: "8-123", invoiceInfo: { amount: "123.45", currency: "USD", paymentStatus: null },
    });
    const response = await f.call(`purchase-orders/${order.id}/invoice-reference`, "PUT", { invoiceNumber: "8-124" });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("USE_PURCHASE_INVOICES");
    expect(await f.data(`${resource}?orderId=${order.id}`)).toMatchObject([{ number: "8-123", amount: "123.45" }]);
    expect(await db.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ invoiceNumber: null });
    expect(await db.orderInvoiceInfo.findUnique({ where: { orderId: order.id } })).toBeNull();
  });

  it("vincula operativas e históricas incluso sin proveedor conciliado y filtra por las asociaciones", async () => {
    const managed = await f.order();
    const invoice = await f.data(resource, "POST", make("CONSOLIDADA", [
      operational(managed.id), historical(archive.id), historical(unlinked.id),
    ], "100000"));
    expect(invoice).toMatchObject({ orderCount: 3, amount: "100000", paymentStatus: null });
    expect(invoice.links.map((link: { allocatedAmount: string | null }) => link.allocatedAmount)).toEqual([null, null, null]);
    expect(await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { id: unlinked.id } })).toEqual(unlinked);
    for (const filter of [
      `workId=${f.work.id}&orderNumber=${managed.number}&orderType=OPERATIONAL`,
      `workName=${encodeURIComponent(archive.workName)}&orderNumber=${archive.number}&orderType=HISTORICAL`,
      `supplierId=${f.supplier.id}&supplierName=${f.tag}&orderId=${unlinked.id}&paymentStatus=UNKNOWN`,
    ]) {
      const response = await f.call(`${resource}?pageSize=1&${filter}`);
      const result = await response.json();
      assertClosureContract(resource, "GET", 200, result);
      expect(result).toMatchObject({ data: [{ id: invoice.id, orderCount: 3 }], pagination: { total: 1 } });
    }
    expect(await f.data(`${resource}?workName=${encodeURIComponent(archive.workName)}&orderNumber=${managed.number}`)).toEqual([]);
    expect(await f.data(`order-administration/${managed.id}`)).toMatchObject({
      invoiceNumber: invoice.number, invoiceInfo: { amount: "100000", paymentStatus: null },
    });
    expect((await f.call(`order-administration/${managed.id}/payment`, "PUT", { paymentStatus: "PAID" })).status).toBe(409);
  });

  it("almacena una distribución completa de 31 órdenes y devuelve una sola fila", async () => {
    const orders = await Promise.all(Array.from({ length: 30 }, (_, index) => f.archived(1800000000 + one.number * 40 + index, f.supplier.id)));
    const links = [...orders.map((order) => historical(order.id, "0.00000001")), operational(two.id, "9999999999999999.00000001")];
    const invoice = await f.data(resource, "POST", make("CONSOLIDADA 31", links, "9999999999999999.00000031"));
    expect(invoice).toMatchObject({ orderCount: 31, amount: "9999999999999999.00000031" });
    expect(invoice.links).toEqual(expect.arrayContaining(links.map((link) => expect.objectContaining(link))));
    const list = await f.call(`${resource}?supplierId=${f.supplier.id}&number=consolidada%2031&pageSize=1`);
    expect(await list.json()).toMatchObject({ data: [{ id: invoice.id, orderCount: 31 }], pagination: { total: 1 } });
  });

  it("rechaza sobreasignación, proveedor incompatible, moneda ausente y vínculos duplicados", async () => {
    for (const [body, code] of [
      [make("exceso", [operational(one.id, "100.00000001")]), "INVOICE_OVERALLOCATED"],
      [make("proveedor", [operational(otherOrder.id)]), "INVOICE_SUPPLIER_MISMATCH"],
      [make("sin moneda", [operational(one.id)], "10", null), "VALIDATION_ERROR"],
      [make("vínculo repetido", [operational(one.id), operational(one.id)]), "DUPLICATE_INVOICE_LINK"],
    ] as const) {
      const response = await f.call(resource, "POST", body);
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe(code);
    }
    expect(await f.data(`${resource}?supplierId=${f.supplier.id}&number=exceso`)).toEqual([]);
  });

  it("reproduce POST idempotente y evita duplicados concurrentes de compradores distintos", async () => {
    const key = randomUUID();
    const body = make("0002-00099999", [operational(one.id)]);
    const duplicate = () => f.data(resource, "POST", body, key, "COMPRAS");
    const [first, replay] = await Promise.all([duplicate(), duplicate()]);
    expect(first).toEqual(replay);
    const outcomes = await Promise.all([
      f.call(resource, "POST", { ...make("0003-000001", [operational(one.id)]), documentType: 1 }, undefined, "GERENCIA"),
      f.call(resource, "POST", make("3-1", [operational(two.id)]), undefined, "COMPRAS"),
    ]);
    expect(outcomes.map((response) => response.status).sort()).toEqual([201, 409]);
    const failed = outcomes.find((response) => response.status === 409)!;
    expect((await failed.json()).error.code).toBe("INVOICE_MATCH");
    const created = (await outcomes.find((response) => response.status === 201)!.json()).data;
    const missingOrder = created.links[0].orderId === one.id ? two.id : one.id;
    const linked = await f.data(`${resource}/${created.id}`, "PUT", {
      changedAt: created.changedAt, links: [...created.links.map(({ orderId }: { orderId: string }) => operational(orderId)), operational(missingOrder)],
    });
    expect(linked).toMatchObject({ orderCount: 2, amount: "100", currency: "ARS", paymentStatus: null });
    expect(await f.data(`${resource}?supplierId=${f.supplier.id}&number=3-1`)).toHaveLength(1);
    expect((await f.call(resource, "POST", make("2-99999"))).status).toBe(409);
    const other = await f.data(resource, "POST", { ...make("2-99999", [operational(otherOrder.id)]), supplierId: f.other.id });
    expect(other.id).not.toBe(first.id);
  });

  it("distingue tipos conocidos y pide revisión cuando el tipo no permite una identidad inequívoca", async () => {
    for (const documentType of [1, 6])
      await f.data(resource, "POST", { ...make("10-002"), documentType, issuerTaxId: "30-12345678-1", issuedAt: "2026-12-11" });
    const response = await f.call(resource, "POST", make("0010-2"));
    expect(response.status).toBe(409);
    expect((await response.json()).error.details).toHaveLength(2);
    expect(await f.data(`${resource}?supplierId=${f.supplier.id}&number=010-2`)).toHaveLength(2);
  });

  it("detecta por CUIT y número normalizados referencias históricas sin proveedor, y conserva importes y pagos", async () => {
    const issuerTaxId = "30000000007";
    const number = "4-12001";
    const numberKey = await normalizeInvoiceNumber(db, number);
    const legacy = await db.purchaseInvoice.create({
      data: { number, numberKey, issuerTaxId, supplierName: "Proveedor del histórico",
        amount: "19.25", currency: "USD", paymentStatus: "PAID", createdById: f.actor.id, changedById: f.actor.id },
    });
    const distinctType = await f.data(resource, "POST", { ...make("4-12002"), issuerTaxId, documentType: 6 });
    await expect(f.data(`${resource}?issuerTaxId=30-00000000-7&number=00004-00012001`))
      .resolves.toMatchObject([{ id: legacy.id, supplierId: null, amount: "19.25", currency: "USD", paymentStatus: "PAID" }]);
    expect((await f.call(`${resource}?issuerTaxId=inválido`)).status).toBe(422);
    expect(await f.data(`${resource}?issuerTaxId=30000000008&number=4-12001`)).toEqual([]);

    const input = { ...make("00004-00012001", [operational(one.id)], "125000.50"), issuerTaxId, documentType: 1 };
    const duplicate = await f.call(resource, "POST", input);
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error).toMatchObject({ code: "INVOICE_MATCH", details: [{ id: legacy.id }] });

    const linked = await f.data(`${resource}/${legacy.id}`, "PUT", {
      changedAt: legacy.changedAt.toISOString(), supplierId: f.supplier.id, links: input.links,
    });
    expect(linked).toMatchObject({ amount: "19.25", paymentStatus: "PAID", orderCount: 1, supplierId: f.supplier.id });
    const compatible = await db.purchaseInvoice.create({
      data: { number, numberKey, issuerTaxId, supplierName: "Otra referencia histórica",
        createdById: f.actor.id, changedById: f.actor.id },
    });
    const matches = await f.call(resource, "POST", input);
    expect((await matches.json()).error.details).toEqual(expect.arrayContaining([{ id: legacy.id }, { id: compatible.id }]));
    const corrected = await f.data(`${resource}/${legacy.id}`, "PUT", {
      changedAt: linked.changedAt, number: "00004-00012001", issuedAt: "2026-12-01", issuerTaxId,
      links: [...input.links, historical(archive.id)],
    });
    expect(corrected).toMatchObject({ issuedAt: "2026-12-01", orderCount: 2, amount: "19.25", paymentStatus: "PAID" });
    expect((await db.purchaseInvoice.findUniqueOrThrow({ where: { id: compatible.id } })).identityKey).toBeNull();

    const incompatible = await f.data(resource, "POST", { ...make("4-12002"), issuerTaxId, documentType: 1 });
    expect(incompatible.id).not.toBe(distinctType.id);
    const correctionMatch = await f.call(`${resource}/${incompatible.id}`, "PUT", {
      changedAt: incompatible.changedAt, number, documentType: 1,
    });
    expect(correctionMatch.status).toBe(409);
    expect((await correctionMatch.json()).error.code).toBe("INVOICE_MATCH");
  });

  it("rechaza el CUIT QR incompatible con un proveedor fiscal y encuentra el CUIT con guiones", async () => {
    const supplier = await db.supplier.create({
      data: { code: `FISCAL-${f.tag}`, name: "Emisor de prueba", taxId: "30-00000000-7" },
    });
    expect(await f.data("suppliers?search=30000000007")).toEqual(expect.arrayContaining([expect.objectContaining({ id: supplier.id })]));
    const input = { ...make("00004-00012003"), supplierId: supplier.id, issuerTaxId: "20123456786" };
    const rejected = await f.call(resource, "POST", input);
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error.code).toBe("INVOICE_SUPPLIER_MISMATCH");
    const invoice = await f.data(resource, "POST", { ...input, issuerTaxId: "30-00000000-7" });
    const update = await f.call(`${resource}/${invoice.id}`, "PUT", {
      changedAt: invoice.changedAt, issuerTaxId: input.issuerTaxId,
    });
    expect(update.status).toBe(422);
    expect((await update.json()).error.code).toBe("INVOICE_SUPPLIER_MISMATCH");
  });

  it("preserva el pago único, la autorización y la seguridad de correcciones concurrentes", async () => {
    const a = await f.order(), b = await f.order();
    const invoice = await f.data(resource, "POST", make("PAGO SIMPLE", [operational(a.id, "40"), operational(b.id, "60")]));
    const route = `${resource}/${invoice.id}`;
    const forbidden = await f.call(route, "PUT", { changedAt: invoice.changedAt, amount: "9999" }, undefined, "ADMINISTRACION");
    expect(forbidden.status).toBe(403);
    for (const role of ["JEFE_OBRA", "COMPUTO"] as const) {
      expect((await f.call(resource, "GET", undefined, undefined, role)).status).toBe(403);
      expect((await f.call(route, "GET", undefined, undefined, role)).status).toBe(403);
    }
    for (const paymentStatus of ["PAID", "PENDING"]) {
      const result = await f.data(`${route}/payment`, "PUT", { paymentStatus }, undefined, "ADMINISTRACION");
      expect(result).toMatchObject({ paymentStatus, changedByName: "Actor sintético ADMINISTRACION" });
      expect(JSON.stringify(result)).not.toMatch(/sourceData|unitPrice|stock|notes|password|email|identityKey/);
      for (const order of [a, b]) {
        expect(await f.data(`order-administration/${order.id}`, "GET", undefined, undefined, "ADMINISTRACION"))
          .toMatchObject({ invoiceInfo: { paymentStatus } });
      }
    }
    const current = await f.data(route);
    const writes = await Promise.all([
      f.call(route, "PUT", { changedAt: current.changedAt, amount: "150", links: [operational(a.id, "40")] }),
      f.call(route, "PUT", { changedAt: current.changedAt, amount: "160" }),
    ]);
    expect(writes.map((response) => response.status).sort()).toEqual([200, 409]);
    const next = await f.data(route);
    await f.data(route, "PUT", { changedAt: next.changedAt, links: [] });
    const audits = await db.auditLog.findMany({ where: { entityType: "PurchaseInvoice", entityId: invoice.id } });
    expect(audits.map((row) => row.action)).toEqual(expect.arrayContaining(["CREATE", "UPDATE", "INVOICE_LINK", "INVOICE_UNLINK", "PAYMENT_INFORMATION"]));
    expect(audits.filter((row) => row.action === "PAYMENT_INFORMATION")).toHaveLength(2);
    expect(await db.purchaseInvoice.count({ where: { id: invoice.id } })).toBe(1);
  });

  it("mantiene el PDF emitido y aísla recepciones, stock, reservas, reportes y necesidades", async () => {
    const order = await f.order();
    await f.data(`purchase-orders/${order.id}/status`, "POST", { status: "ISSUED" });
    await f.data(`purchase-orders/${order.id}/receipts`, "POST", {
      locationId: f.work.location!.id, deliveryNote: "Remito de prueba", lines: [{ orderLineId: order.lines[0].id, quantity: "2" }],
    });
    const warehouse = await db.location.create({ data: { code: `GAL-${f.tag}`, name: "Galpón sintético", kind: "WAREHOUSE" } });
    await db.stockBalance.create({ data: { materialId: f.material.id, locationId: warehouse.id, physical: "7", reserved: "0" } });
    await f.data("reservations", "POST", { materialId: f.material.id, sourceId: warehouse.id, workId: f.work.id, quantity: "3" });
    const snapshot = async () => ({
      order: await db.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } }),
      receipts: await db.receipt.findMany({ where: { orderId: order.id }, include: { lines: true } }),
      stock: await db.stockBalance.findMany({ where: { materialId: f.material.id }, orderBy: { id: "asc" } }),
      movements: await db.stockMovement.findMany({ where: { materialId: f.material.id }, orderBy: { id: "asc" } }),
      reservations: await db.reservation.findMany({ where: { materialId: f.material.id } }),
      needs: await f.data(`net-needs?workId=${f.work.id}`),
      report: await f.data(`reports/materials?workId=${f.work.id}`),
    });
    const before = await snapshot();
    async function pdf() {
      const response = await f.call(`purchase-orders/${order.id}/pdf`);
      expect(response.status).toBe(200);
      return Buffer.from(await response.arrayBuffer());
    }
    const issued = await pdf();
    await f.data(resource, "POST", { ...make("00004-00012004", [operational(order.id)], "125000.50"),
      issuerTaxId: "30000000007", documentType: 1, issuedAt: "2026-12-01" });
    expect(await pdf()).toEqual(issued);
    expect(await snapshot()).toEqual(before);
  });

  it("aplica las restricciones SQL aunque se escriba sin pasar por la API", async () => {
    const invoice = await f.data(resource, "POST", make("CHECK SQL", [operational(one.id)]));
    for (const data of [{ amount: "-1" }, { currency: "ars" }, { paymentStatus: "UNKNOWN" }])
      await expect(db.purchaseInvoice.update({ where: { id: invoice.id }, data })).rejects.toThrow(/PurchaseInvoice_.*_check/);
    for (const data of [
      { invoiceId: invoice.id },
      { invoiceId: invoice.id, purchaseOrderId: two.id, historicalPurchaseOrderId: archive.id },
      { invoiceId: invoice.id, historicalPurchaseOrderId: archive.id, allocatedAmount: "-1" },
    ]) await expect(db.purchaseInvoiceLink.create({ data })).rejects.toThrow(/PurchaseInvoiceLink_.*_check/);
    await expect(db.purchaseInvoiceLink.create({ data: { invoiceId: invoice.id, purchaseOrderId: one.id } })).rejects.toMatchObject({ code: "P2002" });
  });
});

describe.skipIf(process.env.RUN_INVOICE_LEGACY_TEST !== "1")("Migración de referencias en PostgreSQL anterior", () => {
  afterAll(() => db.$disconnect());

  it("sirve el circuito anterior y conserva actores, fechas, importes y referencias ambiguas al migrar", async () => {
    const f = await fixture();
    const buyer = await f.data("auth/me", "GET", undefined, undefined, "COMPRAS");
    const a = await f.order(), b = await f.order(), c = await f.order();
    const response = await f.call(resource);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error.code).toBe("FEATURE_NOT_ENABLED");
    assertClosureContract(resource, "GET", 503, body);

    await f.data(`purchase-orders/${a.id}/invoice-reference`, "PUT", { invoiceNumber: "0001-00001234" });
    await f.data(`order-administration/${b.id}/invoice`, "PUT", {
      invoiceNumber: "1-1234", amount: "987654321.12345678", currency: "USD",
    });
    await f.data(`order-administration/${b.id}/payment`, "PUT", { paymentStatus: "PAID" }, undefined, "COMPRAS");
    await f.data(`purchase-orders/${c.id}/invoice-reference`, "PUT", { invoiceNumber: "LEGACY-SIN-MONEDA" });
    const loaded = new Date("2024-02-24T13:04:05.123Z");
    const changed = new Date("2024-02-25T14:15:16.555Z");
    await db.purchaseOrder.updateMany({ where: { id: { in: [a.id, b.id, c.id] } }, data: { invoiceLoadedAt: loaded } });
    await db.orderInvoiceInfo.update({ where: { orderId: b.id }, data: { changedAt: changed } });
    await db.orderInvoiceInfo.create({ data: { orderId: c.id, amount: "0", changedById: buyer.id, changedAt: changed } });
    const before = await db.purchaseOrder.findMany({ where: { id: { in: [a.id, b.id, c.id] } }, include: { invoiceInfo: true }, orderBy: { id: "asc" } });
    const audits = await db.auditLog.count();

    execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { cwd: resolve(import.meta.dirname, ".."), stdio: "pipe" });
    const canonical = await db.purchaseInvoice.findMany({ include: { links: true }, where: { legacyOrderId: { in: [a.id, b.id, c.id] } } });
    expect(canonical).toHaveLength(3);
    for (const [order, amount, currency, paymentStatus] of [
      [a, null, null, null], [b, "987654321.12345678", "USD", "PAID"], [c, "0", null, "PENDING"],
    ] as const) {
      const migrated = canonical.find((invoice) => invoice.legacyOrderId === order.id)!;
      expect(migrated).toMatchObject({
        id: `legacy_invoice_${order.id}`, identityKey: null, supplierId: f.supplier.id,
        createdAt: loaded, createdById: f.actor.id,
        changedAt: order === a ? loaded : changed, changedById: order === a ? f.actor.id : buyer.id,
        issuedAt: null, issuerTaxId: null, currency, paymentStatus,
        links: [{ purchaseOrderId: order.id, allocatedAmount: null }],
        sourceData: { origin: "PurchaseOrder", invoiceLoadedById: f.actor.id },
      });
      expect(migrated.amount?.toFixed() ?? null).toBe(amount);
    }
    expect(canonical.filter((invoice) => invoice.numberKey === "1-1234")).toHaveLength(2);
    expect(await db.auditLog.count()).toBe(audits);
    expect(await db.purchaseOrder.findMany({ where: { id: { in: [a.id, b.id, c.id] } }, include: { invoiceInfo: true }, orderBy: { id: "asc" } })).toEqual(before);
    await expect.poll(async () => (await f.call(resource)).status, { timeout: 13000, interval: 500 }).toBe(200);
    const conflict = await f.call(resource, "POST", { number: "01-01234", supplierId: f.supplier.id, amount: null, currency: null, links: [] });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.details).toHaveLength(2);
  }, 30000);
});

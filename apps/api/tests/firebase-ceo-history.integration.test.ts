import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/core/db";
import { assertLocalTestTarget, runFirebaseHistory } from "../scripts/import-firebase-ceo-history";
import { firebaseHistoryScope } from "../scripts/firebase-ceo-history";
import { closureFixture } from "./closure-fixture";

async function operationalSnapshot() {
  const orderBy = { id: "asc" } as const;
  return db.$transaction([
    db.purchaseOrder.findMany({ orderBy }), db.purchaseOrderLine.findMany({ orderBy }),
    db.receipt.findMany({ orderBy }), db.receiptLine.findMany({ orderBy }),
    db.stockBalance.findMany({ orderBy }), db.stockMovement.findMany({ orderBy }),
    db.reservation.findMany({ orderBy }), db.materialRequest.findMany({ orderBy }),
    db.requestLine.findMany({ orderBy }),
  ]);
}

describe.skipIf(process.env.RUN_INTEGRATION !== "1" || process.env.RUN_INVOICE_LEGACY_TEST === "1")("Importación Firebase en PostgreSQL aislado", () => {
  let f: Awaited<ReturnType<typeof closureFixture>>;
  let actorId: string;
  let actorEmail: string;
  let orderNumber: number;
  let supplierId: string;
  let supplierName: string;
  let workId: string;
  let destinationId: string;
  let materialId: string;
  let firstNumber: number;

  const ts = 1778666800000;
  const row = (n: number, suffix: string, fields: Record<string, unknown> = {}) => ({
    id: `${f.tag}-${suffix}`, num: String(n), numOCPDF: n, estado: "original", ts, fecha: "",
    obra: "Obra del histórico", proveedor: supplierName, obraId: f.tag, provId: f.tag,
    responsable: "", rubro: "", comentario: "", notas: "", ...fields,
  });
  const file = (rows: ReturnType<typeof row>[], nextOCNum = firstNumber + 10) => Buffer.from(JSON.stringify({
    ordenes: Object.fromEntries(rows.map((entry) => [entry.id, entry])), config: { nextOCNum },
  }));
  async function confirm(bytes: Buffer, email = actorEmail) {
    const dry = await runFirebaseHistory(bytes);
    return { actorEmail: email, expectedSha256: dry.report.sha256, expectedPlanSha256: dry.report.planSha256 };
  }

  beforeAll(async () => {
    assertLocalTestTarget();
    f = await closureFixture();
    const actor = await f.data("auth/me");
    actorId = actor.id;
    actorEmail = actor.email;
    supplierName = `Proveedor sintético ${f.tag}`;
    const supplier = await db.supplier.create({ data: { code: f.tag, name: supplierName } });
    supplierId = supplier.id;
    const work = await db.work.create({ data: { code: f.tag, name: "Obra del histórico",
      location: { create: { code: f.tag, name: "Destino sintético", kind: "WORK" } },
    }, include: { location: true } });
    workId = work.id;
    destinationId = work.location!.id;
    const material = await db.material.create({ data: { code: f.tag, name: "Material sintético",
      unit: { create: { code: f.tag, name: "Unidad sintética" } } } });
    materialId = material.id;
    const request = await db.materialRequest.create({ data: { workId, requestedById: actorId,
      lines: { create: { materialId: material.id, quantity: "5.25" } },
    }, include: { lines: true } });
    const order = await db.purchaseOrder.create({ data: { workId, destinationId, supplierId, requestId: request.id,
      createdById: actorId, currency: "ARS", status: "PARTIALLY_RECEIVED",
      lines: { create: { materialId: material.id, quantity: "4.5", receivedQuantity: "2", unitPrice: "3.05" } },
    }, include: { lines: true } });
    const receipt = await db.receipt.create({ data: { orderId: order.id, locationId: destinationId, receivedById: actorId,
      idempotencyKey: f.tag, lines: { create: { orderLineId: order.lines[0].id, quantity: "2" } },
    }, include: { lines: true } });
    await db.stockMovement.create({ data: { type: "RECEIPT", materialId: material.id, destinationId,
      workId, receiptLineId: receipt.lines[0].id, quantity: "2", createdById: actorId, idempotencyKey: f.tag } });
    await db.stockBalance.create({ data: { materialId: material.id, locationId: destinationId, physical: "2", reserved: "1" } });
    await db.reservation.create({ data: { materialId: material.id, sourceId: destinationId, workId,
      requestLineId: request.lines[0].id, quantity: "1", createdById: actorId } });
    orderNumber = order.number;
    const highest = await db.historicalPurchaseOrder.aggregate({ _max: { number: true } });
    firstNumber = Math.max(orderNumber + 1000, (highest._max.number ?? 0) + 100);
  });
  afterAll(() => db.$disconnect());

  it("ensaya, importa, consulta el histórico y deduplica con otro actor sin modificar valores operativos", async () => {
    const bytes = file([
      row(firstNumber, "first", { factura: { num: "0001-00001901", cuit: "", total: 17.38, importe: 1, ts },
        items: [{ desc: "Insumo libre", cant: "una caja", unit: "" }] }),
      row(firstNumber + 1, "second", { factura: { num: "1-1901", cuit: "", total: 17.38, importe: 16.38, ts } }),
      row(firstNumber + 2, "without", { proveedor: "", provId: undefined,
        factura: { num: "sin factura", cuit: "", total: 30, ts } }),
    ]);
    const before = await operationalSnapshot();
    for (const table of before) expect(table.length).toBeGreaterThan(0);
    const needs = await f.data(`net-needs?workId=${workId}`);
    const dry = await runFirebaseHistory(bytes);
    expect(dry).toMatchObject({ status: "dry-run", report: {
      toCreate: { orders: 3, invoices: 1, links: 2 },
      counts: { nonInvoiceReferences: 1, consolidatedInvoices: 1 },
    } });
    expect(await db.historicalPurchaseOrder.count({ where: { number: firstNumber } })).toBe(0);
    const execute = await runFirebaseHistory(bytes, { confirmation: await confirm(bytes) });
    expect(execute.status).toBe("imported");
    const archived = await f.data(`historical-purchase-orders?number=${firstNumber}`);
    const id = archived[0].id;
    const detail = await f.data(`historical-purchase-orders/${id}`);
    expect(detail).toMatchObject({ number: firstNumber, supplierId, workId, recordedAt: new Date(ts).toISOString(),
      originalDate: "", lines: [{ desc: "Insumo libre", cant: "una caja", unit: "" }] });
    expect(detail).not.toHaveProperty("sourceData");
    expect(detail).not.toHaveProperty("hasNonInvoiceReference");
    const incomplete = await f.data(`historical-purchase-orders?number=${firstNumber + 2}`);
    expect(await f.data(`historical-purchase-orders/${incomplete[0].id}`)).toMatchObject({
      hasNonInvoiceReference: true, supplierId: null, lines: [],
    });
    const invoices = await f.data(`purchase-invoices?orderType=HISTORICAL&orderId=${id}&number=1-1901`);
    const invoice = await f.data(`purchase-invoices/${invoices[0].id}`);
    expect(invoice).toMatchObject({ number: "0001-00001901", amount: "17.38", currency: null, paymentStatus: null, orderCount: 2 });
    expect(invoice.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ orderType: "HISTORICAL", allocatedAmount: "1" }),
      expect.objectContaining({ orderType: "HISTORICAL", allocatedAmount: "16.38" }),
    ]));
    expect(await db.purchaseInvoiceLink.findMany({ where: { invoiceId: invoice.id } })).toHaveLength(2);
    expect(await db.purchaseInvoiceLink.count({ where: { invoiceId: invoice.id, purchaseOrderId: null } })).toBe(2);
    const corrected = await db.purchaseInvoice.update({ where: { id: invoice.id }, data: { paymentStatus: "PAID" } });
    const another = await closureFixture();
    const repeat = await runFirebaseHistory(bytes, { confirmation: await confirm(bytes, (await another.data("auth/me")).email) });
    expect(repeat).toMatchObject({ status: "already-imported", report: { previouslyImported: { orders: 3, invoices: 1, links: 2 } } });
    expect(await db.purchaseInvoice.findUnique({ where: { id: invoice.id } })).toEqual(corrected);
    expect(await db.historicalPurchaseOrder.count({ where: { number: { gte: firstNumber, lte: firstNumber + 2 } } })).toBe(3);
    expect(await db.auditLog.findMany({ where: { actorId, action: "IMPORT_FIREBASE_HISTORY" } }))
      .toMatchObject([{ after: { sha256: dry.report.sha256, result: "imported" } }]);
    expect(await operationalSnapshot()).toEqual(before);
    expect(await f.data(`net-needs?workId=${workId}`)).toEqual(needs);
    expect((await runFirebaseHistory(bytes)).report.numbering.sequence).toEqual(dry.report.numbering.sequence);

    const removed = await db.purchaseInvoiceLink.findFirstOrThrow({ where: { invoiceId: invoice.id } });
    await db.purchaseInvoiceLink.delete({ where: { id: removed.id } });
    expect((await runFirebaseHistory(bytes)).report.conflicts).toMatchObject([
      { code: "lote anterior incompleto o con asociaciones modificadas" },
    ]);
    await db.purchaseInvoiceLink.create({ data: removed });
  });

  it("bloquea numeración ocupada, procedencia ajena, identidad modificada y confirmaciones obsoletas", async () => {
    const collision = file([row(orderNumber, "collision")]);
    expect((await runFirebaseHistory(collision)).report.numberCollisions).toMatchObject([{ type: "operativa", number: orderNumber }]);
    await expect(runFirebaseHistory(collision, { confirmation: await confirm(collision) })).rejects.toThrow(/conflictos bloqueantes/);
    const historicalCollision = file([row(firstNumber, "another-id")]);
    expect((await runFirebaseHistory(historicalCollision)).report.numberCollisions).toMatchObject([{ type: "histórica", number: firstNumber }]);
    const changed = file([row(firstNumber, "first", { notas: "Contenido distinto" })]);
    expect((await runFirebaseHistory(changed)).report.conflicts).toMatchObject([{ code: "identidad histórica o comprobante de otra procedencia" }]);

    const priorInvoice = await db.purchaseInvoice.create({ data: {
      number: "0002-003003", numberKey: "2-3003", supplierId, supplierName, amount: "19",
      createdById: actorId, changedById: actorId,
    } });
    const foreign = file([row(firstNumber + 3, "foreign", { factura: { num: "2-3003", total: 19, cuit: "", ts } })]);
    expect((await runFirebaseHistory(foreign)).report.conflicts).toMatchObject([
      { code: "identidad histórica o comprobante de otra procedencia", details: { invoices: [priorInvoice.id] } },
    ]);
    expect(await db.purchaseInvoice.findUnique({ where: { id: priorInvoice.id } })).toEqual(priorInvoice);
    const stale = file([row(firstNumber + 4, "stale")]);
    const confirmation = await confirm(stale);
    await expect(runFirebaseHistory(Buffer.concat([stale, Buffer.from(" ")]), { confirmation })).rejects.toThrow(/hash del archivo/);
    await expect(runFirebaseHistory(stale, { externalMax: firstNumber + 100, confirmation })).rejects.toThrow(/huella del plan cambió/);
    await expect(runFirebaseHistory(stale, { confirmation: { ...confirmation, actorEmail: `${f.tag}-COMPRAS@test.invalid` } }))
      .rejects.toThrow(/activo de Gerencia/);
    expect(await db.historicalPurchaseOrder.count({ where: { number: firstNumber + 4 } })).toBe(0);
    expect(() => assertLocalTestTarget("postgresql://remote.invalid/ceo_test")).toThrow();
  });

  it("revierte el lote completo cuando falla la auditoría final", async () => {
    const bytes = file([row(firstNumber + 5, "rollback", { factura: { num: "ROLLBACK", total: 1, cuit: "", ts } })]);
    const confirmation = await confirm(bytes);
    const before = await db.$transaction([
      db.historicalPurchaseOrder.count(), db.purchaseInvoice.count(), db.purchaseInvoiceLink.count(),
      db.idempotencyRecord.count({ where: { scope: firebaseHistoryScope } }), db.auditLog.count(),
    ]);
    await db.$executeRaw`CREATE FUNCTION reject_firebase_import_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'forced import rollback'; END $$`;
    await db.$executeRaw`CREATE TRIGGER reject_firebase_import_test BEFORE INSERT ON "AuditLog"
      FOR EACH ROW WHEN (NEW.action = 'IMPORT_FIREBASE_HISTORY') EXECUTE FUNCTION reject_firebase_import_test()`;
    try {
      await expect(runFirebaseHistory(bytes, { confirmation })).rejects.toThrow(/forced import rollback/);
    } finally {
      await db.$executeRaw`DROP TRIGGER reject_firebase_import_test ON "AuditLog"`;
      await db.$executeRaw`DROP FUNCTION reject_firebase_import_test()`;
    }
    expect(await db.$transaction([
      db.historicalPurchaseOrder.count(), db.purchaseInvoice.count(), db.purchaseInvoiceLink.count(),
      db.idempotencyRecord.count({ where: { scope: firebaseHistoryScope } }), db.auditLog.count(),
    ])).toEqual(before);
    expect((await runFirebaseHistory(bytes, { confirmation })).status).toBe("imported");
  });

  it("sustituye sólo un lote verificado y conserva el lote anterior si falla la auditoría", async () => {
    const old = file([
      row(firstNumber + 30, "replace-stable", { factura: { num: "PROVISORIO", total: 23, cuit: "", ts } }),
      row(firstNumber + 31, "replace-removed"),
    ]);
    const next = file([
      row(firstNumber + 30, "replace-stable", { notas: "Fuente posterior" }),
      row(firstNumber + 32, "replace-added"),
    ]);
    const before = await operationalSnapshot();
    const unrelated = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { number: firstNumber } });
    const initial = await runFirebaseHistory(old, { confirmation: await confirm(old) });
    expect(initial.status).toBe("imported");
    const existing = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { number: firstNumber + 30 } });
    const invoice = await db.purchaseInvoice.findFirstOrThrow({ where: { links: { some: { historicalPurchaseOrderId: existing.id } } } });
    const replaceSha256 = initial.report.sha256;
    const plan = await runFirebaseHistory(next, { replaceSha256 });
    expect(plan).toMatchObject({ status: "dry-run", report: { replacement: { toRetire: { orders: 2, invoices: 1, links: 1 } } } });
    const confirmation = { actorEmail, expectedSha256: plan.report.sha256, expectedPlanSha256: plan.report.planSha256 };

    await db.$executeRaw`CREATE FUNCTION reject_firebase_replace_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'forced replacement rollback'; END $$`;
    await db.$executeRaw`CREATE TRIGGER reject_firebase_replace_test BEFORE INSERT ON "AuditLog"
      FOR EACH ROW WHEN (NEW.action = 'IMPORT_FIREBASE_HISTORY') EXECUTE FUNCTION reject_firebase_replace_test()`;
    try {
      await expect(runFirebaseHistory(next, { replaceSha256, confirmation })).rejects.toThrow(/forced replacement rollback/);
      expect(await db.historicalPurchaseOrder.findUnique({ where: { id: existing.id } })).toEqual(existing);
      expect(await db.purchaseInvoice.findUnique({ where: { id: invoice.id } })).toEqual(invoice);
      expect((await runFirebaseHistory(next, { replaceSha256 })).report.planSha256).toBe(plan.report.planSha256);
    } finally {
      await db.$executeRaw`DROP TRIGGER reject_firebase_replace_test ON "AuditLog"`;
      await db.$executeRaw`DROP FUNCTION reject_firebase_replace_test()`;
    }

    expect((await runFirebaseHistory(next, { replaceSha256, confirmation })).status).toBe("imported");
    expect(await db.historicalPurchaseOrder.findUnique({ where: { id: existing.id } })).toMatchObject({
      sourceData: { notas: "Fuente posterior" },
    });
    expect(await db.historicalPurchaseOrder.findUnique({ where: { number: firstNumber + 31 } })).toBeNull();
    expect(await db.historicalPurchaseOrder.findUnique({ where: { number: firstNumber + 32 } })).toBeTruthy();
    expect(await db.purchaseInvoice.findUnique({ where: { id: invoice.id } })).toBeNull();
    expect(await db.historicalPurchaseOrder.findUnique({ where: { id: unrelated.id } })).toEqual(unrelated);
    expect((await runFirebaseHistory(old)).report.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "la fuente corresponde a un lote ya sustituido" }),
    ]));
    expect((await runFirebaseHistory(next, { confirmation: await confirm(next) })).status).toBe("already-imported");
    expect(await operationalSnapshot()).toEqual(before);
  });

  it("bloquea facturas nuevas, correcciones manuales y vínculos ajenos en un reemplazo", async () => {
    const old = file([row(firstNumber + 40, "replace-protected", { factura: { num: "PROTEGIDO", total: 19, cuit: "", ts } })]);
    const initial = await runFirebaseHistory(old, { confirmation: await confirm(old) });
    const next = file([row(firstNumber + 41, "replace-later")]);
    const replaceSha256 = initial.report.sha256;
    const archive = await db.historicalPurchaseOrder.findUniqueOrThrow({ where: { number: firstNumber + 40 } });
    const imported = await db.purchaseInvoice.findFirstOrThrow({ where: { links: { some: { historicalPurchaseOrderId: archive.id } } } });
    const newInvoice = await db.purchaseInvoice.create({ data: {
      number: "MANUAL", numberKey: "manual", supplierName, createdById: actorId, changedById: actorId,
    } });
    const operational = await db.purchaseOrder.findUniqueOrThrow({ where: { number: orderNumber } });
    const added = await db.purchaseInvoiceLink.create({ data: { invoiceId: newInvoice.id, historicalPurchaseOrderId: archive.id } });
    const external = await db.purchaseInvoiceLink.create({ data: { invoiceId: imported.id, purchaseOrderId: operational.id } });
    await db.purchaseInvoice.update({ where: { id: imported.id }, data: { paymentStatus: "PAID" } });

    const dry = await runFirebaseHistory(next, { replaceSha256 });
    expect(dry.status).toBe("blocked");
    expect(dry.report.conflicts).toEqual(expect.arrayContaining([
      { code: "filas modificadas, faltantes o con vínculos externos", details: { group: "invoices", ids: [imported.id] } },
      { code: "filas modificadas, faltantes o con vínculos externos", details: { group: "links", ids: [added.id, external.id].sort() } },
    ]));
    await expect(runFirebaseHistory(next, {
      replaceSha256, confirmation: { actorEmail, expectedSha256: dry.report.sha256, expectedPlanSha256: dry.report.planSha256 },
    })).rejects.toThrow(/conflictos bloqueantes/);
    expect(await db.historicalPurchaseOrder.findUnique({ where: { id: archive.id } })).toEqual(archive);
    expect(await db.purchaseInvoiceLink.count({ where: { id: { in: [added.id, external.id] } } })).toBe(2);
    expect(await db.historicalPurchaseOrder.count({ where: { number: firstNumber + 41 } })).toBe(0);
  });

  it.skipIf(process.env.RUN_FIREBASE_SEQUENCE_TEST !== "1")("ensaya por separado la continuidad con ALTER SEQUENCE y dos altas concurrentes", async () => {
    const bytes = file([row(firstNumber + 7, "continuity")]);
    const externalMax = firstNumber + 60;
    const dry = await runFirebaseHistory(bytes, { externalMax });
    const next = dry.report.numbering.proposedNext;
    expect(next).toBe(externalMax + 1);
    expect(Number.isSafeInteger(next)).toBe(true);
    const restart = `ALTER SEQUENCE public."PurchaseOrder_number_seq" RESTART WITH ${next}`;
    await expect(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(restart); // fixed identifier and validated integer from the isolated plan
      throw Error("revertir cambio de secuencia");
    })).rejects.toThrow(/revertir cambio/);
    expect((await runFirebaseHistory(bytes, { externalMax })).report.numbering.sequence).toEqual(dry.report.numbering.sequence);
    await db.$executeRawUnsafe(restart);
    const another = await closureFixture();
    const created = await Promise.all([f, another].map(async (buyer) => {
      const order = await buyer.data("purchase-orders", "POST", {
        supplierId, workId, destinationId, currency: "ARS", taxBasis: "EXCLUDED",
        lines: [{ materialId, quantity: "2", baseQuantity: "1", unitPrice: "1" }],
      }, undefined, "COMPRAS") as { id: string; number: number };
      const issued = await buyer.data(`purchase-orders/${order.id}/status`, "POST", { status: "ISSUED" }, undefined, "COMPRAS");
      expect(issued).toMatchObject({ status: "ISSUED" });
      return order;
    }));
    const issuedNumbers = created.map((order) => order.number);
    expect(new Set(issuedNumbers).size).toBe(2);
    expect(Math.min(...issuedNumbers)).toBeGreaterThanOrEqual(next);
    expect((await runFirebaseHistory(bytes, { externalMax })).report.numbering.proposedNext)
      .toBeGreaterThan(Math.max(...issuedNumbers));
  });
});

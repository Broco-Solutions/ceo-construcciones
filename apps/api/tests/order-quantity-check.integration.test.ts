import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "../src/core/db";
import { closureFixture } from "./closure-fixture";

const path = "purchase-orders/quantity-check";

describe.skipIf(process.env.RUN_INTEGRATION !== "1")("Comparación de cantidades de OC", () => {
  let f: Awaited<ReturnType<typeof closureFixture>>;
  let unitId: string, materialId: string, unplannedId: string, supplierId: string;
  let warehouseId: string, categoryId: string, actorId: string, presentationId: string;

  beforeAll(async () => {
    f = await closureFixture();
    actorId = (await f.data("auth/me")).id;
    unitId = (await db.unit.create({ data: { code: f.tag, name: "kg de prueba" } })).id;
    const base = { name: "Cemento sintético", unitId };
    materialId = (await db.material.create({ data: { ...base, code: f.tag } })).id;
    unplannedId = (await db.material.create({ data: { ...base, code: `X-${f.tag}` } })).id;
    supplierId = (await db.supplier.create({ data: { code: f.tag, name: "Proveedor sintético" } })).id;
    presentationId = (await db.presentation.create({
      data: { materialId, supplierId, name: "Bolsa de 50", baseQuantity: "50" },
    })).id;
    categoryId = (await db.category.create({ data: { code: f.tag, name: "Rubro sintético" } })).id;
    warehouseId = (await db.location.create({ data: { code: f.tag, name: "Galpón sintético", kind: "WAREHOUSE" } })).id;
  });

  afterAll(() => db.$disconnect());

  async function work() {
    const result = await db.work.create({ data: { code: randomUUID(), name: "Obra sintética" } });
    return result.id;
  }

  async function reference(workId: string, quantity: string | null, materialDemandIncomplete = false) {
    return db.budget.create({
      data: {
        workId, name: "Presupuesto sintético",
        versions: { create: {
          number: 1, status: "REFERENCE", currency: "ARS", precision: 2, roundingMode: "HALF_UP",
          createdById: actorId, snapshot: { materialDemandIncomplete },
          materials: quantity === null ? undefined : { create: { materialId, categoryId, unitId, quantity } },
        } },
      },
      include: { versions: true },
    }).then(({ versions }) => versions[0]);
  }

  async function order(workId: string | undefined, quantity: string, requestId?: string) {
    return f.data("purchase-orders", "POST", {
      workId, requestId, supplierId, destinationId: warehouseId,
      currency: "ARS", taxBasis: "EXCLUDED", lines: [{ materialId, quantity, presentationId, baseQuantity: "50" }],
    }, undefined, "COMPRAS");
  }

  function status(orderId: string, value: "ISSUED" | "CANCELLED") {
    return f.data(`purchase-orders/${orderId}/status`, "POST", { status: value }, undefined, "COMPRAS");
  }

  function check(workId: string, quantity: string, excludeOrderId?: string, material = materialId) {
    return f.data(path, "POST", { workId, excludeOrderId, lines: [{ materialId: material, quantity }] }, undefined, "COMPRAS");
  }

  it("suma sólo cantidades de OC vigentes, sin duplicar pedidos, remitos ni la propia OC", async () => {
    const workId = await work();
    const revision = await reference(workId, "100");
    expect(await check(workId, "80")).toEqual({
      referenceVersionId: revision.id, materialDemandIncomplete: false, warnings: [],
    });
    expect((await check(workId, "150")).warnings).toMatchObject([
      { materialId, planned: "100", purchased: "0", proposed: "150", total: "150", excess: "50" },
    ]);

    await order(workId, "200"); // Borrador de otra OC.
    const cancelled = await order(workId, "200");
    await status(cancelled.id, "CANCELLED");
    await status((await order(undefined, "200")).id, "ISSUED");
    await status((await order(await work(), "200")).id, "ISSUED");

    const request = await f.data("requests", "POST", {
      workId, categoryId, requiredAt: "2027-01-01T00:00:00Z", lines: [{ materialId, quantity: "80" }],
    });
    const previous = await order(workId, "80", request.id);
    expect(previous.lines[0].priceStatus).toBe("PENDING");
    expect((await status(previous.id, "ISSUED")).status).toBe("ISSUED");

    expect((await check(workId, "20")).warnings).toEqual([]);
    const checkExcess = async () => expect((await check(workId, "30")).warnings).toEqual([
      { materialId, code: f.tag, name: "Cemento sintético", unit: f.tag,
        purchased: "80", planned: "100", proposed: "30", total: "110", excess: "10" },
    ]);
    await checkExcess();

    for (const [quantity, expectedStatus] of [["30", "PARTIALLY_RECEIVED"], ["50", "RECEIVED"]]) {
      await f.data(`purchase-orders/${previous.id}/receipts`, "POST", {
        locationId: warehouseId, deliveryNote: randomUUID(), lines: [{ orderLineId: previous.lines[0].id, quantity }],
      });
      expect((await f.data(`purchase-orders/${previous.id}`)).status).toBe(expectedStatus);
      await checkExcess();
    }

    const newOrder = await order(workId, "30");
    await status(newOrder.id, "ISSUED");
    expect((await check(workId, "30", newOrder.id)).warnings[0]).toMatchObject({ purchased: "80", total: "110", excess: "10" });
    expect((await check(workId, "5")).warnings[0]).toMatchObject({ purchased: "110", total: "115", excess: "15" });
    expect((await f.call(path, "POST", {
      workId: await work(), excludeOrderId: newOrder.id, lines: [{ materialId, quantity: "30" }],
    })).status).toBe(404);
  });

  it("respeta la referencia vigente y distingue ausencia, composición incompleta y material sin previsto", async () => {
    const workId = await work();
    expect(await check(workId, "1")).toEqual({
      referenceVersionId: null, materialDemandIncomplete: false, warnings: [],
    });
    const first = await reference(workId, "0.00000002", true);
    const exact = await f.data(path, "POST", { workId, lines: [
      { materialId, quantity: "0.00000001" }, { materialId, quantity: "0.00000002" },
    ] });
    expect(exact).toMatchObject({
      referenceVersionId: first.id, materialDemandIncomplete: true,
      warnings: [{ planned: "0.00000002", proposed: "0.00000003", excess: "0.00000001" }],
    });
    expect((await check(workId, "1", undefined, unplannedId)).warnings).toEqual([]);

    await db.budgetVersion.update({ where: { id: first.id }, data: { status: "ARCHIVED" } });
    const latest = await reference(workId, "100");
    expect(await check(workId, "1")).toEqual({
      referenceVersionId: latest.id, materialDemandIncomplete: false, warnings: [],
    });
    expect((await check(workId, "1", undefined, unplannedId)).warnings).toMatchObject([
      { materialId: unplannedId, planned: null, excess: null, purchased: "0", proposed: "1", total: "1" },
    ]);
  });

  it("exige una obra y limita el control a Gerencia y Compras", async () => {
    const body = { workId: await work(), lines: [{ materialId, quantity: "1" }] };
    for (const role of ["JEFE_OBRA", "ADMINISTRACION", "COMPUTO"] as const)
      expect((await f.call(path, "POST", body, undefined, role)).status).toBe(403);
    expect((await f.call(path, "POST", { lines: body.lines })).status).toBe(422);
    for (const quantity of ["texto", "0", "-1", "0.000000001"]) {
      expect((await f.call(path, "POST", { ...body, lines: [{ materialId, quantity }] })).status).toBe(422);
    }
    expect((await f.call(path, "POST", body)).status).toBe(200);
  });
});

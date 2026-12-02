import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { db, schemaCapabilities } from "../src/core/db";
import { closureFixture } from "./closure-fixture";

const legacy = process.env.TOOLS_LEGACY_SCHEMA === "1";

describe.skipIf(process.env.RUN_INTEGRATION !== "1")("herramientas individuales en PostgreSQL aislado", () => {
  let api: Awaited<ReturnType<typeof closureFixture>>;
  let chiefId: string;
  let workId: string;
  let workLocationId: string;
  let foreignLocationId: string;
  let warehouseId: string;
  let yardId: string;

  beforeAll(async () => {
    api = await closureFixture();
    chiefId = (await api.data("auth/me", "GET", undefined, undefined, "JEFE_OBRA")).id;
    const work = await db.work.create({ data: { code: `TOOL-W-${api.tag}`, name: "Obra asignada" } });
    const foreignWork = await db.work.create({ data: { code: `TOOL-O-${api.tag}`, name: "Obra ajena" } });
    workId = work.id;
    await db.workAssignment.create({ data: { userId: chiefId, workId } });
    const locations = await Promise.all([
      db.location.create({ data: { code: `TOOL-A-${api.tag}`, name: work.name, kind: "WORK", workId } }),
      db.location.create({ data: { code: `TOOL-B-${api.tag}`, name: foreignWork.name, kind: "WORK", workId: foreignWork.id } }),
      db.location.create({ data: { code: `TOOL-C-${api.tag}`, name: "Galpón de herramientas", kind: "WAREHOUSE" } }),
      db.location.create({ data: { code: `TOOL-D-${api.tag}`, name: "Patio de herramientas", kind: "YARD" } }),
    ]);
    [workLocationId, foreignLocationId, warehouseId, yardId] = locations.map(({ id }) => id);
  });

  const create = (name: string, locationId = warehouseId) => api.data("tools", "POST", {
    name, locationId, condition: "BUENA",
  });

  async function error(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
  }

  it.skipIf(legacy)("crea dos fichas homónimas, asigna códigos únicos y pagina y filtra desde el servidor", async () => {
    const name = `Taladro eléctrico ${api.tag}`;
    const first = await create(name);
    const second = await create(name);
    expect(first.code).toMatch(/^HER-\d{3,}$/);
    expect(second.code).not.toBe(first.code);
    expect(first).toMatchObject({ locationId: warehouseId, location: { id: warehouseId }, condition: "BUENA", version: 1 });
    await expect(db.toolAsset.create({
      data: { code: first.code, name, locationId: warehouseId, condition: "BUENA" },
    })).rejects.toMatchObject({ code: "P2002" });

    const query = `tools?search=${encodeURIComponent(`ELECTRICO   TALADRO ${api.tag}`)}&locationId=${warehouseId}&condition=BUENA&pageSize=1`;
    const match = await (await api.call(query)).json();
    const next = await (await api.call(`${query}&page=2`)).json();
    expect(match.pagination).toEqual({ page: 1, pageSize: 1, total: 2 });
    expect(new Set([match.data[0].id, next.data[0].id])).toEqual(new Set([first.id, second.id]));
    expect(await api.data(`tools?search=${second.code.toLowerCase()}`)).toMatchObject([{ id: second.id }]);
    expect(await api.data(`tools?search=${name}&condition=MALA`)).toEqual([]);
    expect(await api.data(`tools?search=${name}&locationId=${yardId}`)).toEqual([]);
  });

  it.skipIf(legacy)("registra el ciclo completo con actor, fecha, estados y observaciones sin tocar materiales", async () => {
    const actor = await api.data("auth/me", "GET", undefined, undefined, "COMPRAS");
    const unit = await db.unit.create({ data: { code: `TOOL-${api.tag}`, name: "Unidad" } });
    const material = await db.material.create({ data: { code: `TOOL-${api.tag}`, name: "Cemento", unitId: unit.id } });
    await db.stockBalance.create({ data: { materialId: material.id, locationId: warehouseId, physical: "50" } });
    const stock = () => Promise.all([
      db.stockBalance.findMany({ orderBy: { id: "asc" } }),
      db.stockMovement.count(),
    ]);
    const stockBefore = await stock();
    const input = {
      name: "Taladro percutor", serialNumber: "SER-123", brandModel: "Bosch",
      locationId: warehouseId, condition: "BUENA", notes: "Incluye maletín",
    };
    const tool = await api.data("tools", "POST", input, undefined, "COMPRAS");
    const move = (event: Record<string, unknown>) =>
      api.data(`tools/${tool.id}/movements`, "POST", event, undefined, "COMPRAS");

    const delivered = await move({ type: "DELIVERY", expectedVersion: 1, locationId: workLocationId, custodian: "Juan Pérez", observation: "Retira en mano" });
    expect(delivered).toMatchObject({ locationId: workLocationId, custodian: "Juan Pérez", version: 2 });
    const transferred = await move({ type: "TRANSFER", expectedVersion: 2, locationId: foreignLocationId });
    expect(transferred).toMatchObject({ locationId: foreignLocationId, custodian: "Juan Pérez", version: 3 });
    const returned = await move({ type: "RETURN", expectedVersion: 3, locationId: yardId });
    expect(returned).toMatchObject({ locationId: yardId, custodian: null, version: 4 });
    const damaged = await move({ type: "CONDITION_CHANGE", expectedVersion: 4, condition: "MALA", observation: "Mandril dañado" });
    expect(damaged).toMatchObject({ locationId: yardId, custodian: null, condition: "MALA", version: 5 });
    expect(await api.data(`tools/${tool.id}`)).toEqual(damaged);

    const state = (id: string, custodian: string | null, condition: string) => ({ location: { id }, custodian, condition });
    const initial = state(warehouseId, null, "BUENA");
    const assigned = state(workLocationId, "Juan Pérez", "BUENA");
    const moved = state(foreignLocationId, "Juan Pérez", "BUENA");
    const cleared = state(yardId, null, "BUENA");
    const history = await api.data(`tools/${tool.id}/history`);
    expect(history).toMatchObject([
      { type: "CONDITION_CHANGE", before: cleared, after: { ...state(yardId, null, "MALA"), observation: "Mandril dañado" } },
      { type: "RETURN", before: moved, after: { ...cleared, observation: null } },
      { type: "TRANSFER", before: assigned, after: { ...moved, observation: null } },
      { type: "DELIVERY", before: initial, after: { ...assigned, observation: "Retira en mano" } },
      { type: "CREATE", before: null, after: { ...initial, observation: "Incluye maletín" } },
    ]);
    for (const event of history) {
      expect(event).toMatchObject({ actorId: actor.id, actorName: actor.name });
      expect(Date.parse(event.createdAt)).toBeGreaterThan(0);
    }
    expect(await stock()).toEqual(stockBefore);
  });

  it.skipIf(legacy)("permite quitar al responsable en la misma ubicación y rechaza una devolución sin cambios", async () => {
    const tool = await api.data("tools", "POST", {
      name: "Taladro a devolver", locationId: workLocationId, custodian: "Omar", condition: "BUENA",
    });
    const path = `tools/${tool.id}/movements`;
    const body = { type: "RETURN", expectedVersion: tool.version, locationId: workLocationId, custodian: null };
    const returned = await api.data(path, "POST", body);
    expect(returned).toMatchObject({ locationId: workLocationId, custodian: null, condition: "BUENA", version: 2 });
    await error(await api.call(path, "POST", { ...body, expectedVersion: returned.version }), 409, "CONFLICT");
    expect(await api.data(`tools/${tool.id}/history`)).toMatchObject([
      {
        type: "RETURN",
        before: { location: { id: workLocationId }, custodian: "Omar", condition: "BUENA" },
        after: { location: { id: workLocationId }, custodian: null, condition: "BUENA" },
      },
      { type: "CREATE" },
    ]);
  });

  it.skipIf(legacy)("repite altas y movimientos con la misma clave y rechaza el cambio de intención", async () => {
    const input = { name: "Llave de prueba", locationId: warehouseId, condition: "BUENA" };
    const createKey = randomUUID();
    const [first, second] = await Promise.all([
      api.data("tools", "POST", input, createKey),
      api.data("tools", "POST", input, createKey),
    ]);
    expect(second).toEqual(first);
    const path = `tools/${first.id}/movements`;
    const key = randomUUID();
    const body = { type: "TRANSFER", expectedVersion: 1, locationId: yardId };
    const [moved, replay] = await Promise.all([
      api.data(path, "POST", body, key),
      api.data(path, "POST", body, key),
    ]);
    expect(replay).toEqual(moved);
    expect(moved.version).toBe(2);
    await error(await api.call(path, "POST", { ...body, locationId: workLocationId }, key), 409, "CONFLICT");
    await error(await api.call(path, "POST", body, ""), 422, "IDEMPOTENCY_REQUIRED");
    expect(await api.data(`tools/${first.id}/history`)).toHaveLength(2);
  });

  it.skipIf(legacy)("rechaza un movimiento desactualizado cuando dos operadores concurren", async () => {
    const tool = await create("Amoladora");
    const path = `tools/${tool.id}/movements`;
    const results = await Promise.all([
      api.call(path, "POST", { type: "DELIVERY", expectedVersion: 1, locationId: yardId, custodian: "Ana" }),
      api.call(path, "POST", { type: "DELIVERY", expectedVersion: 1, locationId: workLocationId, custodian: "Juan" }, undefined, "COMPRAS"),
    ]);
    const winner = results.find((response) => response.status === 201);
    const loser = results.find((response) => response.status === 409);
    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    await error(loser!, 409, "STALE_TOOL");
    const { data } = await winner!.json();
    expect(data.version).toBe(2);
    expect(await api.data(`tools/${tool.id}`)).toEqual(data);
    expect(await api.data(`tools/${tool.id}/history`)).toHaveLength(2);
  });

  it.skipIf(legacy)("limita listado, ficha e historial a la obra actual del Jefe y bloquea mutaciones", async () => {
    const own = await create(`Llave RBAC ${api.tag}`, workLocationId);
    const other = await create(`Llave RBAC ${api.tag}`, foreignLocationId);
    const storage = await create(`Llave RBAC ${api.tag}`);
    const chief = "JEFE_OBRA";
    expect(await api.data(`tools?search=${api.tag}`, "GET", undefined, undefined, chief)).toMatchObject([{ id: own.id }]);
    expect(await api.data(`tools?locationId=${foreignLocationId}`, "GET", undefined, undefined, chief)).toEqual([]);
    expect(await api.data(`tools/${own.id}`, "GET", undefined, undefined, chief)).toMatchObject({ id: own.id });
    expect(await api.data(`tools/${own.id}/history`, "GET", undefined, undefined, chief)).toHaveLength(1);
    for (const id of [other.id, storage.id]) {
      await error(await api.call(`tools/${id}`, "GET", undefined, undefined, chief), 404, "NOT_FOUND");
      await error(await api.call(`tools/${id}/history`, "GET", undefined, undefined, chief), 404, "NOT_FOUND");
    }
    for (const role of [chief, "COMPUTO", "ADMINISTRACION"] as const) {
      await error(await api.call("tools", "POST", {}, undefined, role), 403, "FORBIDDEN");
      await error(await api.call(`tools/${own.id}/movements`, "POST", {}, undefined, role), 403, "FORBIDDEN");
      if (role !== chief) {
        for (const path of ["tools", `tools/${own.id}`, `tools/${own.id}/history`])
          await error(await api.call(path, "GET", undefined, undefined, role), 403, "FORBIDDEN");
      }
    }
    await api.data(`tools/${own.id}/movements`, "POST", { type: "TRANSFER", expectedVersion: 1, locationId: foreignLocationId });
    await error(await api.call(`tools/${own.id}/history`, "GET", undefined, undefined, chief), 404, "NOT_FOUND");
  });

  it.runIf(legacy)("con ambas migraciones pendientes, devuelve 503 para herramientas y conserva OC y recepción móvil", async () => {
    expect(await schemaCapabilities()).toMatchObject({ toolAssets: false, orderPrices: false });
    for (const [path, method] of [
      ["tools", "GET"], ["tools", "POST"], ["tools/missing", "GET"],
      ["tools/missing/history", "GET"], ["tools/missing/movements", "POST"],
    ]) {
      await error(await api.call(path, method), 503, "FEATURE_NOT_ENABLED");
    }

    const unit = await db.unit.create({ data: { code: `LEG-U-${api.tag}`, name: "Unidad" } });
    const material = await db.material.create({ data: { code: `LEG-M-${api.tag}`, name: "Cemento", unitId: unit.id } });
    const supplier = await db.supplier.create({ data: { code: `LEG-S-${api.tag}`, name: "Proveedor" } });
    const orderInput = {
      supplierId: supplier.id, workId, destinationId: workLocationId, currency: "ARS", taxBasis: "UNSPECIFIED",
      lines: [{ materialId: material.id, quantity: "2", baseQuantity: "1" }],
    };
    await error(await api.call("purchase-orders", "POST", orderInput), 409, "CONFLICT");
    const order = await api.data("purchase-orders", "POST", {
      ...orderInput, lines: [{ ...orderInput.lines[0], unitPrice: "100" }],
    });
    await api.data(`purchase-orders/${order.id}/status`, "POST", { status: "ISSUED" });
    await error(await api.call(`purchase-orders/${order.id}/prices`, "PUT", {
      lines: [{ orderLineId: order.lines[0].id, unitPrice: "110" }],
    }), 409, "CONFLICT");
    const orderForChief = await api.data(`purchase-orders/${order.id}`, "GET", undefined, undefined, "JEFE_OBRA");
    expect(orderForChief.lines[0]).not.toHaveProperty("unitPrice");
    const receipt = {
      deliveryNote: "Remito parcial", locationId: workLocationId,
      lines: [{ orderLineId: order.lines[0].id, quantity: "1" }],
    };
    const path = `purchase-orders/${order.id}/receipts`;
    const key = randomUUID();
    const first = await api.data(path, "POST", receipt, key, "JEFE_OBRA");
    expect(await api.data(path, "POST", receipt, key, "JEFE_OBRA")).toEqual(first);
    const updated = await api.data(`purchase-orders/${order.id}`, "GET", undefined, undefined, "JEFE_OBRA");
    expect(updated.status).toBe("PARTIALLY_RECEIVED");
    expect(updated.lines[0].pendingQuantity).toBe("1");
    const stock = await db.stockBalance.findUniqueOrThrow({
      where: { materialId_locationId: { materialId: material.id, locationId: workLocationId } },
    });
    expect(stock.physical.toFixed()).toBe("1");
  });
});

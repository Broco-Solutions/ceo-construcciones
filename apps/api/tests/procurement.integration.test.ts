import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { db } from "../src/core/db";
import { hashPassword, sessionHash } from "../src/core/auth";
import { dispatch } from "../src/router";
import { pdfText, pdfEvidence } from "./helpers/pdf-fixture";

const tag = randomUUID();
const httpOrigin = process.env.PROCUREMENT_HTTP_ORIGIN;
const origin = httpOrigin ?? process.env.APP_ORIGIN ?? "http://localhost:3001";
let admin = "",
  buyer = "",
  secondBuyer = "",
  buyerId = "",
  secondBuyerId = "",
  chief = "",
  chiefId = "",
  work = "",
  otherWork = "",
  location = "",
  otherLocation = "",
  material = "",
  category = "",
  supplier = "",
  requestId = "",
  cancelledRequest = "",
  quoteId = "",
  orderId = "",
  duplicateOrderId = "",
  lineId = "";
const users: string[] = [];
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  token = admin,
  key?: string,
) {
  const request = new Request(`${origin}/api/v1/${path}`, {
    method,
    headers: {
      origin,
      cookie: `ceo_session=${token}`,
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return httpOrigin ? fetch(request) : dispatch(request, path.split("?")[0].split("/"));
}
async function success(response: Response) {
  const json = await response.json();
  expect(response.status, JSON.stringify(json)).toBeLessThan(300);
  return json;
}
describe.skipIf(process.env.RUN_INTEGRATION !== "1")(
  "compras: DTO, filtros, trazabilidad y límites por obra",
  () => {
    beforeAll(async () => {
      const target = new URL(process.env.DATABASE_URL ?? "");
      if (
        !["localhost", "127.0.0.1"].includes(target.hostname) ||
        !target.pathname.includes("test")
      )
        throw new Error("Solo PostgreSQL local aislado test");
      if (httpOrigin && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(httpOrigin))
        throw new Error("El origen HTTP de Compras debe ser local");
      const passwordHash = await hashPassword(`Test-password-${tag}`);
      for (const [role, name] of [
        ["GERENCIA", "Actor GERENCIA"],
        ["JEFE_OBRA", "Actor JEFE_OBRA"],
        ["COMPRAS", "Actor COMPRAS"],
        ["COMPRAS", "Actor COMPRAS 2"],
      ] as const) {
        const user = await db.user.create({
          data: {
            email: `${name.replaceAll(" ", "-")}-${tag}@example.test`,
            name,
            role,
            passwordHash,
          },
        });
        users.push(user.id);
        const token = randomBytes(32).toString("hex");
        await db.session.create({
          data: {
            tokenHash: sessionHash(token),
            userId: user.id,
            expiresAt: new Date(Date.now() + 3600000),
          },
        });
        if (role === "GERENCIA") admin = token;
        else if (name === "Actor COMPRAS") {
          buyer = token;
          buyerId = user.id;
        } else if (role === "COMPRAS") {
          secondBuyer = token;
          secondBuyerId = user.id;
        } else {
          chief = token;
          chiefId = user.id;
        }
      }
      const w = await db.work.create({
        data: { code: `proc-${tag}`, name: "Obra compras" },
      });
      work = w.id;
      const w2 = await db.work.create({
        data: { code: `proc2-${tag}`, name: "Obra ajena" },
      });
      otherWork = w2.id;
      location = (
        await db.location.create({
          data: {
            code: `proc-l-${tag}`,
            name: "Ubicación obra",
            kind: "WORK",
            workId: work,
          },
        })
      ).id;
      otherLocation = (
        await db.location.create({
          data: {
            code: `proc-l2-${tag}`,
            name: "Ubicación ajena",
            kind: "WORK",
            workId: otherWork,
          },
        })
      ).id;
      await db.workAssignment.create({
        data: { workId: work, userId: chiefId },
      });
      const unit = await db.unit.create({
        data: { code: `proc-${tag}`, name: "Unidad" },
      });
      category = (
        await db.category.create({
          data: { code: `proc-${tag}`, name: "Rubro" },
        })
      ).id;
      material = (
        await db.material.create({
          data: {
            code: `proc-${tag}`,
            name: "Material",
            unitId: unit.id,
            categoryId: category,
          },
        })
      ).id;
      supplier = (
        await db.supplier.create({
          data: { code: `proc-${tag}`, name: "Proveedor" },
        })
      ).id;
      requestId = (
        await success(
          await call(
            "requests",
            "POST",
            {
              workId: work,
              categoryId: category,
              requiredAt: "2026-12-01T00:00:00Z",
              lines: [{ materialId: material, quantity: "15" }],
            },
            chief,
          ),
        )
      ).data.id;
      cancelledRequest = (
        await db.materialRequest.create({
          data: {
            workId: work,
            categoryId: category,
            requiredAt: new Date(),
            requestedById: users[0],
            status: "CANCELLED",
          },
        })
      ).id;
      await db.materialRequest.create({
        data: {
          workId: otherWork,
          categoryId: category,
          requiredAt: new Date(),
          requestedById: users[0],
          status: "SUBMITTED",
        },
      });
      const presentation = await db.presentation.create({
        data: {
          materialId: material,
          supplierId: supplier,
          name: "Bulto",
          baseQuantity: "10",
        },
      });
      const line = {
        materialId: material,
        presentationId: presentation.id,
        quantity: "15",
        unitPrice: "120",
        baseQuantity: "10",
      };
      quoteId = (
        await success(
          await call("quotations", "POST", {
            supplierId: supplier,
            requestId,
            currency: "ARS",
            taxBasis: "EXCLUDED",
            lines: [line],
          }),
        )
      ).data.id;
      await success(await call(`quotations/${quoteId}/select`, "POST"));
      const order = {
        supplierId: supplier,
        requestId,
        quotationId: quoteId,
        workId: work,
        destinationId: location,
        currency: "ARS",
        taxBasis: "EXCLUDED",
        lines: [line],
      };
      const result = (
        await success(
          await call("purchase-orders", "POST", order, admin, randomUUID()),
        )
      ).data;
      orderId = result.id;
      lineId = result.lines[0].id;
      duplicateOrderId = (
        await success(
          await call("purchase-orders", "POST", order, admin, randomUUID()),
        )
      ).data.id;
      await success(
        await call(`purchase-orders/${orderId}/status`, "POST", {
          status: "ISSUED",
        }),
      );
      await success(
        await call(
          "purchase-orders",
          "POST",
          {
            ...order,
            requestId: undefined,
            quotationId: undefined,
            workId: otherWork,
            destinationId: otherLocation,
          },
          admin,
          randomUUID(),
        ),
      );
    }, 30000);
    afterAll(async () => {
      if (users.length)
        await db.session.deleteMany({ where: { userId: { in: users } } });
      await db.$disconnect();
    });
    it("filtra pedidos y OC en servidor antes de paginar y conserva el aislamiento", async () => {
      const page = await success(
        await call(
          `requests?categoryId=${category}&status=SUBMITTED&pageSize=1`,
          "GET",
          undefined,
          chief,
        ),
      );
      expect(page.pagination.total).toBe(1);
      expect(page.data.map((r: { id: string }) => r.id)).toEqual([requestId]);
      const cancelled = await success(
        await call(`requests?workId=${work}&status=CANCELLED`),
      );
      expect(cancelled.data.map((r: { id: string }) => r.id)).toEqual([
        cancelledRequest,
      ]);
      const orders = await success(
        await call(
          `purchase-orders?requestId=${requestId}&quotationId=${quoteId}&destinationId=${location}&status=DRAFT&pageSize=1`,
        ),
      );
      expect(orders.pagination.total).toBe(1);
      expect(orders.data[0].id).toBe(duplicateOrderId);
      const deniedScope = await success(
        await call(
          `purchase-orders?workId=${otherWork}&status=DRAFT`,
          "GET",
          undefined,
          chief,
        ),
      );
      expect(deniedScope.pagination.total).toBe(0);
      for (const resource of ["requests", "purchase-orders", "quotations"])
        expect((await call(`${resource}?status=UNKNOWN`)).status).toBe(422);
    });
    it("calcula importes desde precio/base y expone descripciones seguras sin filtrar economía al Jefe", async () => {
      const order = (await success(await call(`purchase-orders/${orderId}`)))
        .data;
      expect(order.lines[0]).toMatchObject({
        pendingQuantity: "15",
        lineAmount: "180",
      });
      expect(order).toMatchObject({
        totalAmount: "180",
        amountWarning: null,
        createdByName: "Actor GERENCIA",
        invoiceLoadedByName: null,
      });
      expect(order.supplier.name).toBe("Proveedor");
      expect(order.destination.name).toBe("Ubicación obra");
      const safe = (
        await success(
          await call(`purchase-orders/${orderId}`, "GET", undefined, chief),
        )
      ).data;
      expect(safe.destination.id).toBe(location);
      expect(safe.createdByName).toBe("Actor GERENCIA");
      for (const field of [
        "unitPrice",
        "lineAmount",
        "totalAmount",
        "amountWarning",
        "supplier",
        "currency",
        "invoice",
        "taxBasis",
        "email",
        "passwordHash",
      ])
        expect(JSON.stringify(safe)).not.toContain(field);
      expect(JSON.stringify(order)).not.toContain("email");
    });
    it("T54: OC nueva redondea por renglón; OC histórica sin política conserva aviso", async () => {
      const presentation = await db.presentation.create({
        data: {
          materialId: material,
          supplierId: supplier,
          name: "Tercio",
          baseQuantity: "3",
        },
      });
      const body = {
        supplierId: supplier,
        workId: work,
        destinationId: location,
        currency: "ARS",
        taxBasis: "INCLUDED",
        lines: [
          {
            materialId: material,
            presentationId: presentation.id,
            quantity: "1",
            unitPrice: "1",
            baseQuantity: "3",
          },
        ],
      };
      const order = (
        await success(
          await call("purchase-orders", "POST", body, admin, randomUUID()),
        )
      ).data;
      expect(order.lines[0].lineAmount).toBe("0.33");
      expect(order.totalAmount).toBe("0.33");
      expect(order.amountWarning).toBeNull();
      const historical = await db.purchaseOrder.create({
        data: {
          supplierId: supplier,
          workId: work,
          destinationId: location,
          currency: "ARS",
          taxBasis: "INCLUDED",
          createdById: users[0],
          status: "ISSUED",
          lines: { create: body.lines },
        },
      });
      const legacy = (
        await success(await call(`purchase-orders/${historical.id}`))
      ).data;
      expect(legacy.totalAmount).toBeNull();
      expect(legacy.amountWarning).toBe("ROUNDING_POLICY_REQUIRED");
      expect(
        await db.auditLog.count({
          where: { entityId: historical.id, action: "PDF_PRESENTATION" },
        }),
      ).toBe(0);
      const legacyResponse = await call(`purchase-orders/${historical.id}/pdf`);
      expect(legacyResponse.status).toBe(200);
      const legacyBytes = new Uint8Array(await legacyResponse.arrayBuffer());
      const legacyText = await pdfText(legacyBytes);
      expect(legacyText).toContain(
        "Total sin calcular: validar politica de redondeo",
      );
      expect(legacyText).not.toContain("Suma exacta de importes registrados");
      await pdfEvidence("OC-historica-sin-politica.pdf", legacyBytes);
      const { data: confirmed } = await success(await call(`purchase-orders/${historical.id}/prices`, "PUT", {
        lines: [{ orderLineId: legacy.lines[0].id, unitPrice: "3" }],
      }, buyer));
      expect(confirmed.totalAmount).toBe("1");
      const historicalPdf = await call(`purchase-orders/${historical.id}/pdf`);
      expect(await pdfText(new Uint8Array(await historicalPdf.arrayBuffer()))).toBe(legacyText);
    });
    it("PDF OC V2 congela presentación, publica sólo notas autorizadas y descargar no escribe", async () => {
      const unit = await db.unit.create({
        data: {
          code: `pdf-unit-${tag}`,
          name: "Unidad sintética PDF",
          symbol: "kg",
        },
      });
      const vendor = await db.supplier.create({
        data: {
          code: `pdf-supplier-${tag}`,
          name: "Proveedor sintético áéíóú ñ de materiales y terminaciones",
          taxId: `30-${String(parseInt(tag.slice(0, 8), 16) % 100000000).padStart(8, "0")}-0`,
          address: "Dirección sintética 123, Córdoba",
        },
      });
      const mats = await Promise.all(
        [0, 1].map((i) =>
          db.material.create({
            data: {
              code: `PDF-${i}-${tag}`,
              name: `Material ${i} sintético con ñ, m² y m³`,
              unitId: unit.id,
            },
          }),
        ),
      );
      const presentation = await db.presentation.create({
        data: {
          materialId: mats[0].id,
          supplierId: vendor.id,
          name: "Bolsa sintética de 3 kg",
          baseQuantity: "3",
        },
      });
      const yard = await db.location.create({
        data: {
          code: `pdf-yard-${tag}`,
          name: "Patio sintético",
          kind: "YARD",
        },
      });
      const lines = [
        {
          materialId: mats[0].id,
          presentationId: presentation.id,
          quantity: "1",
          unitPrice: "1",
          baseQuantity: "3",
        },
        {
          materialId: mats[1].id,
          quantity: "1",
          unitPrice: "0.335",
          baseQuantity: "1",
        },
      ];
      const create = async (general: boolean) =>
        (
          await success(
            await call(
              "purchase-orders",
              "POST",
              {
                supplierId: vendor.id,
                destinationId: general ? yard.id : location,
                ...(general ? {} : { workId: work }),
                currency: "ARS",
                taxBasis: "EXCLUDED",
                notes: general
                  ? "Entrega pública coordinada en patio"
                  : "PRIVADO-OC-7391",
                notesPublic: general,
                lines,
              },
              admin,
              randomUUID(),
            ),
          )
        ).data;
      const download = async (id: string) => {
        const response = await call(`purchase-orders/${id}/pdf`);
        expect(response.status).toBe(200);
        return Buffer.from(await response.arrayBuffer());
      };
      const order = await create(false),
        general = await create(true);
      for (const o of [order, general])
        await success(
          await call(`purchase-orders/${o.id}/status`, "POST", {
            status: "ISSUED",
          }),
        );
      await db.purchaseOrder.update({
        where: { id: order.id },
        data: {
          invoiceNumber: "PRIVADO-FACTURA-7391",
          invoiceLoadedAt: new Date(),
          invoiceLoadedById: users[0],
        },
      });
      const before = await db.purchaseOrder.findUniqueOrThrow({
        where: { id: order.id },
        include: { lines: true },
      });
      const movements = await db.stockMovement.count(),
        auditCount = await db.auditLog.count();
      const first = await download(order.id),
        publicGeneral = await download(general.id);
      const text = await pdfText(first),
        generalText = await pdfText(publicGeneral);
      for (const expected of [
        vendor.name,
        vendor.taxId!,
        vendor.address!,
        "Ubicación obra",
        "Obra compras",
        "Bolsa sintética de 3 kg",
        "0,33",
        "0,34",
        "ARS 0,67",
        "IVA no incluido",
      ])
        expect(text).toContain(expected);
      for (const m of mats) {
        expect(text.replace(/\s/g, "")).toContain(m.name.replace(/\s/g, ""));
        expect(text.replace(/\s/g, "")).toContain(m.code);
      }
      expect(text).toContain("1,00 / 3 kg");
      expect(text).toContain("0,335 / 1 kg");
      expect(text + first.toString("latin1")).not.toMatch(
        /PRIVADO-OC-7391|PRIVADO-FACTURA-7391|invoiceNumber|notesPublic/,
      );
      expect(generalText).toContain("Compra general · sin obra");
      expect(generalText).toContain("Patio sintético");
      expect(generalText).toContain("Entrega pública coordinada en patio");
      expect(await download(order.id)).toEqual(first);
      expect(
        await db.purchaseOrder.findUniqueOrThrow({
          where: { id: order.id },
          include: { lines: true },
        }),
      ).toEqual(before);
      expect(await db.stockMovement.count()).toBe(movements);
      expect(await db.auditLog.count()).toBe(auditCount);
      await db.supplier.update({
        where: { id: vendor.id },
        data: {
          name: "Proveedor cambiado",
          address: "Domicilio cambiado",
          taxId: vendor.taxId!.replace(/^30/, "31"),
        },
      });
      await db.material.update({
        where: { id: mats[0].id },
        data: { name: "Material cambiado" },
      });
      await db.presentation.update({
        where: { id: presentation.id },
        data: { name: "Presentación cambiada" },
      });
      expect(await download(order.id)).toEqual(first);
      expect(await download(general.id)).toEqual(publicGeneral);
      await success(
        await call(`purchase-orders/${order.id}/status`, "POST", {
          status: "CANCELLED",
        }),
      );
      const cancelled = await download(order.id);
      expect((await pdfText(cancelled)).replace("CANCELADA", "EMITIDA")).toBe(
        text,
      );
      await pdfEvidence("OC-V2-simple-obra.pdf", first);
      await pdfEvidence("OC-V2-general-patio.pdf", publicGeneral);
      await pdfEvidence("OC-V2-simple-cancelada.pdf", cancelled);
    });
    it("vincula recepciones en historia de OC e identifica actores sin emails", async () => {
      const receipt = (
        await success(
          await call(
            `purchase-orders/${orderId}/receipts`,
            "POST",
            {
              locationId: location,
              deliveryNote: "PROC-R1",
              lines: [{ orderLineId: lineId, quantity: "4" }],
            },
            chief,
            randomUUID(),
          ),
        )
      ).data;
      expect(receipt).toMatchObject({
        actorName: "Actor JEFE_OBRA",
        location: { id: location, name: "Ubicación obra" },
      });
      const replay = (
        await success(
          await call(
            `purchase-orders/${orderId}/receipts`,
            "POST",
            {
              locationId: location,
              deliveryNote: "PROC-R1",
              lines: [{ orderLineId: lineId, quantity: "4" }],
            },
            chief,
            randomUUID(),
          ),
        )
      ).data;
      // A different intention is a distinct legitimate receipt; history must include both.
      const history = (
        await success(await call(`purchase-orders/${orderId}/history`))
      ).data;
      const events = history.filter(
        (event: { entityType: string }) => event.entityType === "Receipt",
      );
      expect(
        events.map((event: { entityId: string }) => event.entityId).sort(),
      ).toEqual([receipt.id, replay.id].sort());
      expect(
        events.every(
          (event: { actorName: string; after: { orderId: string } }) =>
            event.actorName === "Actor JEFE_OBRA" &&
            event.after.orderId === orderId,
        ),
      ).toBe(true);
      expect(JSON.stringify(history)).not.toContain("email");
      expect(
        (
          await call(
            `purchase-orders/${orderId}/history`,
            "GET",
            undefined,
            chief,
          )
        ).status,
      ).toBe(403);
      const invoice = (
        await success(
          await call(`purchase-orders/${orderId}/invoice-reference`, "PUT", {
            invoiceNumber: "REF-PROC",
          }),
        )
      ).data;
      expect(invoice.invoiceLoadedByName).toBe("Actor GERENCIA");
      const reqHistory = (
        await success(
          await call(`requests/${requestId}/history`, "GET", undefined, chief),
        )
      ).data;
      expect(reqHistory[0].actorName).toBe("Actor JEFE_OBRA");
      const updated = (
        await success(
          await call(`purchase-orders/${orderId}`, "GET", undefined, chief),
        )
      ).data;
      expect(updated.lines[0].pendingQuantity).toBe("7");
    });
    it("declara comparación cronológica determinista y alreadyRequested incluye el pedido actual", async () => {
      const first = await db.quotation.findUniqueOrThrow({
        where: { id: quoteId },
      });
      const second = await db.quotation.create({
        data: {
          supplierId: supplier,
          requestId,
          currency: "ARS",
          taxBasis: "EXCLUDED",
          status: "RECEIVED",
          createdAt: first.createdAt,
        },
      });
      const comparison = (
        await success(await call(`quotations/${requestId}/comparison`))
      ).data;
      expect(
        comparison.quotations.map((quote: { id: string }) => quote.id),
      ).toEqual([first.id, second.id].sort());
      expect(comparison.quotations.find((quote: { id: string }) => quote.id === first.id).lines[0])
        .toMatchObject({ quantity: "15", unitPrice: "120", baseQuantity: "10", baseUnitPrice: "12", lineAmount: "180" });
      const needs = (
        await success(
          await call(`requests/${requestId}/needs`, "GET", undefined, chief),
        )
      ).data;
      expect(needs.lines[0].alreadyRequested).toBe("15");
    });

    it("compara importes exactos por renglón sin mezclar monedas ni IVA", async () => {
      for (const [currency, taxBasis, quantity, unitPrice, baseQuantity] of [
        ["ARS", "EXCLUDED", "100", "10000", "50"],
        ["ARS", "INCLUDED", "1", "1", "3"],
        ["USD", "EXCLUDED", "100", "10", "50"],
      ]) {
        const presentation = await db.presentation.create({
          data: { materialId: material, supplierId: supplier, name: `Bulto de ${baseQuantity}`, baseQuantity },
        });
        await success(await call("quotations", "POST", {
          supplierId: supplier,
          requestId,
          currency,
          taxBasis,
          lines: [{ materialId: material, presentationId: presentation.id, quantity, unitPrice, baseQuantity }],
        }));
      }
      const { data: comparison } = await success(await call(`quotations/${requestId}/comparison`));
      expect(comparison.comparable).toBe(false);
      expect(comparison.quotations).toEqual(expect.arrayContaining([
        expect.objectContaining({ currency: "ARS", taxBasis: "EXCLUDED", lines: [expect.objectContaining({ baseUnitPrice: "200", lineAmount: "20000" })] }),
        expect.objectContaining({ currency: "ARS", taxBasis: "INCLUDED", lines: [expect.objectContaining({ lineAmount: null })] }),
        expect.objectContaining({ currency: "USD", taxBasis: "EXCLUDED", lines: [expect.objectContaining({ lineAmount: "20" })] }),
      ]));
    });
    it("ID 04: emite y recibe con precio pendiente, confirma importes y preserva el PDF y la auditoría", async () => {
      const unitId = (await db.material.findUniqueOrThrow({ where: { id: material } })).unitId;
      const [estimated, free] = await Promise.all(["estimado", "cero"].map((name) =>
        db.material.create({ data: { code: `${name}-${tag}`, name, unitId } }),
      ));
      const orderBody = {
        supplierId: supplier, destinationId: location, workId: work,
        currency: "ARS", taxBasis: "EXCLUDED",
        lines: [
          { materialId: material, quantity: "5", baseQuantity: "1" },
          { materialId: estimated.id, quantity: "2", baseQuantity: "1", unitPrice: "3.25" },
          { materialId: free.id, quantity: "1", baseQuantity: "1", unitPrice: "0" },
        ],
      };
      const path = "purchase-orders";
      const { data: draft } = await success(await call(path, "POST", orderBody, buyer, randomUUID()));
      const orderPath = `${path}/${draft.id}`;
      expect(draft).toMatchObject({ totalAmount: null, amountWarning: "PRICE_PENDING" });
      expect(draft.lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ materialId: material, unitPrice: null, priceStatus: "PENDING", lineAmount: null }),
        expect.objectContaining({ materialId: estimated.id, unitPrice: "3.25", priceStatus: "ESTIMATED", lineAmount: "6.5" }),
        expect.objectContaining({ materialId: free.id, unitPrice: "0", priceStatus: "ESTIMATED", lineAmount: "0" }),
      ]));
      const { data: edited } = await success(await call(orderPath, "PATCH", {
        lines: [{ ...orderBody.lines[0], unitPrice: null }, ...orderBody.lines.slice(1)],
      }, buyer));
      const pendingLine = edited.lines.find((line: { materialId: string }) => line.materialId === material).id;
      const estimateLine = edited.lines.find((line: { materialId: string }) => line.materialId === estimated.id).id;
      const freeLine = edited.lines.find((line: { materialId: string }) => line.materialId === free.id).id;
      const confirm = { lines: [{ orderLineId: pendingLine, unitPrice: "8.125" }] };
      const confirmPath = `${orderPath}/prices`;
      expect((await call(confirmPath, "PUT", confirm, buyer)).status).toBe(409);
      await success(await call(`${orderPath}/status`, "POST", { status: "ISSUED" }, buyer));
      const download = async () => {
        const response = await call(`${orderPath}/pdf`);
        expect(response.status).toBe(200);
        return Buffer.from(await response.arrayBuffer());
      };
      const originalPdf = await download();
      const originalText = await pdfText(originalPdf);
      expect(originalText.match(/Pendiente/g)).toHaveLength(2);
      expect(originalText).toContain("Estimativo");
      expect(originalText).toContain("Total pendiente de completar");
      expect(originalText).not.toContain("ARS 6,50");
      const receive = (quantity: string, key = randomUUID()) => call(`${orderPath}/receipts`, "POST", {
        locationId: location, deliveryNote: `ID04-${quantity}`, lines: [{ orderLineId: pendingLine, quantity }],
      }, chief, key);
      const receiptKey = randomUUID();
      const [first, replay] = await Promise.all([receive("2", receiptKey), receive("2", receiptKey)]);
      expect((await success(first)).data.id).toBe((await success(replay)).data.id);
      for (const [suffix, method, body] of [
        ["/prices", "PUT", confirm], ["/history", "GET", undefined], ["/pdf", "GET", undefined],
      ] as const)
        expect((await call(orderPath + suffix, method, body, chief)).status).toBe(403);
      for (const query of [orderPath, `${path}?workId=${work}`]) {
        const { data: safe } = await success(await call(query, "GET", undefined, chief));
        expect(JSON.stringify(safe)).not.toMatch(/unitPrice|confirmedUnitPrice|priceEstimated|priceStatus|lineAmount|totalAmount|amountWarning/);
      }
      expect((await call(orderPath, "PATCH", { lines: orderBody.lines }, buyer)).status).toBe(409);
      expect((await call(confirmPath, "PUT", {
        lines: [...confirm.lines, { orderLineId: lineId, unitPrice: "10" }],
      }, buyer)).status).toBe(409);
      expect((await success(await call(orderPath))).data.totalAmount).toBeNull();

      const { data: partial } = await success(await call(confirmPath, "PUT", confirm, buyer));
      expect(partial).toMatchObject({ status: "PARTIALLY_RECEIVED", totalAmount: "47.13", amountWarning: null });
      expect(partial.lines.find((line: { id: string }) => line.id === pendingLine)).toMatchObject({
        unitPrice: null, confirmedUnitPrice: "8.125", priceStatus: "CONFIRMED",
        quantity: "5", receivedQuantity: "2", pendingQuantity: "3", lineAmount: "40.63",
      });
      expect(await download()).toEqual(originalPdf);
      const { data: corrected } = await success(await call(confirmPath, "PUT", {
        lines: [{ orderLineId: pendingLine, unitPrice: "9" }, { orderLineId: estimateLine, unitPrice: "4" }, { orderLineId: freeLine, unitPrice: "0" }],
      }, buyer));
      expect(corrected.totalAmount).toBe("53");
      expect(corrected.lines.every((line: { priceStatus: string }) => line.priceStatus === "CONFIRMED")).toBe(true);
      const { data: history } = await success(await call(`${orderPath}/history`));
      const changes = history.filter((entry: { action: string }) => entry.action === "CONFIRM_PRICES");
      expect(changes).toHaveLength(2);
      expect(changes[0]).toMatchObject({
        actorName: "Actor COMPRAS", createdAt: expect.any(String),
        before: { lines: [{ orderLineId: pendingLine, unitPrice: null, priceStatus: "PENDING" }] },
        after: { lines: [{ orderLineId: pendingLine, unitPrice: "8.125", priceStatus: "CONFIRMED" }] },
      });
      expect(changes[1].before.lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ orderLineId: pendingLine, unitPrice: "8.125", priceStatus: "CONFIRMED" }),
        expect.objectContaining({ orderLineId: estimateLine, unitPrice: "3.25", priceStatus: "ESTIMATED" }),
      ]));
      await success(await receive("3"));
      await success(await call(`${orderPath}/receipts`, "POST", {
        locationId: location, deliveryNote: "ID04-final",
        lines: [{ orderLineId: estimateLine, quantity: "2" }, { orderLineId: freeLine, quantity: "1" }],
      }, chief, randomUUID()));
      const { data: received } = await success(await call(confirmPath, "PUT", confirm, buyer));
      expect(received.status).toBe("RECEIVED");
      expect(received.lines.every((line: { pendingQuantity: string }) => line.pendingQuantity === "0")).toBe(true);
      expect(await download()).toEqual(originalPdf);

      const { data: unknown } = await success(await call(path, "POST", {
        ...orderBody, lines: [orderBody.lines[0]],
      }, buyer, randomUUID()));
      await success(await call(`${path}/${unknown.id}/status`, "POST", { status: "ISSUED" }, buyer));
      await success(await call(`${path}/${unknown.id}/receipts`, "POST", {
        locationId: location, deliveryNote: "ID04-completa-pendiente",
        lines: [{ orderLineId: unknown.lines[0].id, quantity: "5" }],
      }, chief, randomUUID()));
      expect((await success(await call(`${path}/${unknown.id}`))).data)
        .toMatchObject({ status: "RECEIVED", totalAmount: null });
    });

    it("ID 15: dos compradores crean y emiten simultáneamente, y el segundo registra la factura del primero", async () => {
      const warehouse = await db.location.create({
        data: { code: `proc-gal-${tag}`, name: "Galpón de compras", kind: "WAREHOUSE" },
      });
      const path = "purchase-orders";
      const common = {
        supplierId: supplier, currency: "ARS", taxBasis: "EXCLUDED",
        lines: [{ materialId: material, quantity: "5", baseQuantity: "1" }],
      };
      const general = { ...common, destinationId: warehouse.id };
      const forWork = { ...common, destinationId: location, workId: work };
      const firstKey = randomUUID();
      const secondKey = randomUUID();
      const [first, second] = await Promise.all([
        call(path, "POST", general, buyer, firstKey),
        call(path, "POST", forWork, secondBuyer, secondKey),
      ].map(async (response) => {
        const result = await response;
        const { data } = await success(result);
        expect(result.status).toBe(201);
        return data;
      }));
      expect(first).toMatchObject({ status: "DRAFT", workId: null, destinationId: warehouse.id });
      expect(second).toMatchObject({ status: "DRAFT", workId: work, destinationId: location });
      expect(first.id).not.toBe(second.id);
      expect(first.number).not.toBe(second.number);

      const actors = [
        { order: first, token: buyer, id: buyerId, name: "Actor COMPRAS" },
        { order: second, token: secondBuyer, id: secondBuyerId, name: "Actor COMPRAS 2" },
      ];
      await Promise.all(actors.map(async ({ order, token }) => {
        const { data } = await success(await call(`${path}/${order.id}/status`, "POST", { status: "ISSUED" }, token));
        expect(data).toMatchObject({ status: "ISSUED", number: order.number, amountWarning: "PRICE_PENDING" });
      }));
      const { data: retried } = await success(await call(path, "POST", general, buyer, firstKey));
      expect(retried).toMatchObject({ id: first.id, number: first.number });
      expect(await db.purchaseOrder.count({ where: { supplierId: supplier, destinationId: warehouse.id } })).toBe(1);

      for (const { token } of actors) {
        for (const { order } of actors) {
          const { data } = await success(await call(`${path}?number=${order.number}`, "GET", undefined, token));
          expect(data).toEqual([expect.objectContaining({ id: order.id, status: "ISSUED" })]);
        }
      }
      const { data: invoice } = await success(await call("purchase-invoices", "POST", {
        number: `ID15-${tag}`, supplierId: supplier, amount: "500", currency: "ARS",
        links: [{ orderType: "OPERATIONAL", orderId: first.id, allocatedAmount: "500" }],
      }, secondBuyer, randomUUID()));
      expect(invoice).toMatchObject({
        paymentStatus: null, createdByName: "Actor COMPRAS 2",
        links: [{ orderId: first.id, orderNumber: first.number, allocatedAmount: "500" }],
      });
      const { data: invoices } = await success(await call(
        `purchase-invoices?orderType=OPERATIONAL&orderId=${first.id}`, "GET", undefined, buyer,
      ));
      expect(invoices).toEqual([expect.objectContaining({ id: invoice.id })]);

      for (const { order, id, name } of actors) {
        const { data: history } = await success(await call(`${path}/${order.id}/history`, "GET", undefined, secondBuyer));
        for (const action of ["CREATE", "STATUS"]) {
          expect(history.filter((entry: { action: string }) => entry.action === action)).toEqual([
            expect.objectContaining({ actorId: id, actorName: name, createdAt: expect.any(String) }),
          ]);
        }
        if (order.id === first.id)
          expect(history).toContainEqual(expect.objectContaining({
            action: "INVOICE_LINK", actorId: secondBuyerId, actorName: "Actor COMPRAS 2",
            after: { invoiceId: invoice.id },
          }));
      }
    });

    it("ID 04: exige precio en cotizaciones y conserva la correspondencia de la OC seleccionada", async () => {
      const quote = await db.quotation.findUniqueOrThrow({ where: { id: quoteId }, include: { lines: true } });
      const source = quote.lines[0];
      const line = { materialId: source.materialId, quantity: "10", baseQuantity: source.baseQuantity.toFixed(), presentationId: source.presentationId };
      expect((await call("quotations", "POST", {
        supplierId: supplier, requestId, currency: quote.currency, taxBasis: quote.taxBasis,
        lines: [line],
      }, buyer)).status).toBe(422);
      const body = {
        supplierId: supplier, requestId, quotationId: quoteId, workId: work,
        destinationId: location, currency: quote.currency, taxBasis: quote.taxBasis,
      };
      for (const invalid of [
        line, { ...line, unitPrice: null }, { ...line, unitPrice: "0" },
        { ...line, unitPrice: source.unitPrice.toFixed(), baseQuantity: "1", presentationId: undefined },
      ])
        expect((await call("purchase-orders", "POST", { ...body, lines: [invalid] }, buyer, randomUUID())).status).toBe(409);
    });
  },
);

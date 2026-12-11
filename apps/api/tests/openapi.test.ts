import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { document } from "../../../scripts/generate-openapi";
import {
  workSchema,
  supplierSchema,
  materialSchema,
  materialPatchSchema,
  presentationSchema,
  priceSchema,
} from "../src/modules/catalog";
import { reserveSchema, moveSchema } from "../src/modules/inventory";
import {
  itemSchema,
  computationSchema,
  computationPatchSchema,
  budgetSchema,
  valuationSchema,
  versionSchema,
} from "../src/modules/budgets";
import {
  requestSchema,
  quotationSchema,
  orderSchema,
  receiptSchema,
} from "../src/modules/procurement";
import { schemas as importSchemas, inputSchema } from "../src/modules/imports";

const path = resolve(import.meta.dirname, "../../../docs/api/openapi.json");
const disk = JSON.parse(readFileSync(path, "utf8"));
type S = Record<string, any>;
function resolved(schema: S): S {
  return schema.$ref
    ? disk.components.schemas[schema.$ref.split("/").pop()]
    : schema;
}
function fieldNames(schema: S, seen = new Set<string>()): string[] {
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return [];
    seen.add(schema.$ref);
    return fieldNames(resolved(schema), seen);
  }
  return [
    ...Object.keys(schema.properties ?? {}),
    ...Object.values(schema.properties ?? {}).flatMap((value) =>
      fieldNames(value as S, seen),
    ),
    ...(schema.items ? fieldNames(schema.items, seen) : []),
    ...(schema.anyOf ?? []).flatMap((value: S) => fieldNames(value, seen)),
  ];
}
describe("contrato OpenAPI completo y sincronizado", () => {
  it("es OpenAPI 3.1 válido y coincide con el generador", async () => {
    expect(disk).toEqual(document);
    await expect(
      SwaggerParser.validate(structuredClone(disk)),
    ).resolves.toHaveProperty("openapi", "3.1.0");
  });
  it("limita el histórico a consultas económicas y publica sólo sus DTO", () => {
    const routes = ["/historical-purchase-orders", "/historical-purchase-orders/{id}"];
    for (const route of routes) {
      expect(Object.keys(disk.paths[route])).toEqual(["get"]);
      const operation = disk.paths[route].get;
      expect(operation["x-roles"]).toEqual(["GERENCIA", "COMPRAS", "COMPUTO"]);
      expect(operation.responses[503].description).toContain("FEATURE_NOT_ENABLED");
      expect(fieldNames(operation.responses[200].content["application/json"].schema))
        .not.toEqual(expect.arrayContaining(["sourceData"]));
    }
    expect(disk.components.schemas).not.toHaveProperty("HistoricalPurchaseOrder");
    expect(disk.paths[routes[0]].get.parameters.map((p: S) => p.name))
      .toEqual(["page", "pageSize", "number", "supplierName", "workName", "supplierId", "includeUnmatchedSupplier"]);
    for (const route of [routes[0], "/purchase-orders"]) {
      expect(disk.paths[route].get.parameters.find((p: S) => p.name === "number")?.schema)
        .toMatchObject({ type: "integer", minimum: 1 });
    }
  });
  it("publica DTO de facturas acotados y las operaciones según perfil", () => {
    const { get, post } = disk.paths["/purchase-invoices"];
    const { put } = disk.paths["/purchase-invoices/{id}"];
    const payment = disk.paths["/purchase-invoices/{id}/payment"].put;
    expect(get["x-roles"]).toEqual(["GERENCIA", "COMPRAS", "ADMINISTRACION"]);
    expect(payment["x-roles"]).toEqual(get["x-roles"]);
    expect(get.parameters).toContainEqual(expect.objectContaining({ name: "issuerTaxId", in: "query", required: false }));
    expect(post["x-roles"]).toEqual(["GERENCIA", "COMPRAS"]);
    expect(put["x-roles"]).toEqual(post["x-roles"]);
    expect(post.parameters).toContainEqual(expect.objectContaining({ name: "Idempotency-Key", required: true }));
    expect(resolved(put.requestBody.content["application/json"].schema).required).toContain("changedAt");
    for (const operation of [get, post, put, payment])
      expect(operation.responses[503].description).toContain("FEATURE_NOT_ENABLED");
    const invoiceFields = fieldNames(disk.components.schemas.PurchaseInvoiceDetail);
    for (const field of ["sourceData", "identityKey", "legacyOrderId", "unitPrice", "notes", "email"])
      expect(invoiceFields).not.toContain(field);
    expect(disk.components.schemas).not.toHaveProperty("PurchaseInvoice");
    expect(disk.components.schemas).not.toHaveProperty("PurchaseInvoiceLink");
  });
  it("documenta todos los recursos y acciones V1 con schemas de éxito y permisos", () => {
    const expected: Record<string, string[]> = {
      "/auth/login": ["post"],
      "/auth/logout": ["post"],
      "/auth/me": ["get"],
      "/exchange-rates/bna": ["get"],
      "/purchase-orders/quantity-check": ["post"],
      "/historical-purchase-orders": ["get"],
      "/historical-purchase-orders/{id}": ["get"],
      "/purchase-invoices": ["get", "post"],
      "/purchase-invoices/{id}": ["get", "put"],
      "/purchase-invoices/{id}/payment": ["put"],
      "/users": ["get", "post"],
      "/users/{id}": ["patch"],
      "/users/{id}/assignments": ["get", "put"],
      "/works": ["get", "post"],
      "/works/{id}": ["get", "patch"],
      "/clients": ["get", "post"],
      "/clients/{id}": ["get", "patch"],
      "/budget-editor": ["post"],
      "/budget-editor/{id}": ["get", "put"],
      "/budget-editor/{id}/calculate": ["post"],
      "/budget-editor/{id}/issue": ["post"],
      "/budget-editor/{id}/preview": ["post"],
      "/budget-editor/{id}/price-updates": ["post"],
      "/budget-editor/{id}/cost-review": ["post"],
      "/budget-editor/{id}/apply-cost-review": ["post"],
      "/budget-templates/base": ["get", "post"],
      "/budget-issues/{id}/pdf": ["get"],
      "/budget-templates": ["get", "post"],
      "/quantity-expression": ["post"],
      "/order-administration": ["get"],
      "/order-administration/{id}": ["get"],
      "/order-administration/{id}/invoice": ["put"],
      "/order-administration/{id}/payment": ["put"],
      "/reception-delegations/{id}": ["get", "put"],
      "/receipt-desk": ["get"],
      "/price-files": ["post"],
      "/labor-resources": ["get", "post"],
      "/labor-resources/{id}": ["get","patch"],
      "/labor-rates": ["get", "post"],
      "/activity-costing/{id}": ["get", "put"],
      "/activity-costing/{id}/preview": ["post"],
      "/price-mapping": ["post"],
      "/price-comparison": ["get"],
      "/price-review/{id}": ["post"],
      "/net-needs": ["get"],
      "/reports/clients": ["get"],
      "/reports/clients/export": ["get"],
      "/reports/purchases": ["get"],
      "/reports/purchases/export": ["get"],
      "/locations": ["get", "post"],
      "/locations/{id}": ["get", "patch"],
      "/tools": ["get", "post"],
      "/tools/{id}": ["get"],
      "/tools/{id}/movements": ["post"],
      "/tools/{id}/history": ["get"],
      "/units": ["get", "post"],
      "/units/{id}": ["get", "patch"],
      "/categories": ["get", "post"],
      "/categories/{id}": ["get", "patch"],
      "/materials": ["get", "post"],
      "/materials/{id}": ["get", "patch"],
      "/suppliers": ["get", "post"],
      "/suppliers/{id}": ["get", "patch"],
      "/presentations": ["get", "post"],
      "/presentations/{id}": ["get", "patch"],
      "/prices": ["get", "post"],
      "/prices/{id}": ["get"],
      "/audit": ["get"],
      "/apu-items": ["get", "post"],
      "/apu-items/{id}": ["get", "patch"],
      "/apu-items/{id}/calculate": ["post"],
      "/computations": ["get", "post"],
      "/computations/{id}": ["get", "patch"],
      "/budgets": ["get", "post"],
      "/budgets/{id}": ["get"],
      "/budgets/{id}/versions": ["post"],
      "/budget-versions/{id}": ["get"],
      "/budget-versions/{id}/materials": ["get"],
      "/budget-versions/{id}/reference": ["post"],
      "/requests": ["get", "post"],
      "/requests/{id}": ["get"],
      "/requests/{id}/needs": ["get"],
      "/requests/{id}/status": ["post"],
      "/requests/{id}/history": ["get"],
      "/quotations": ["get", "post"],
      "/quotations/{id}": ["get"],
      "/quotations/{requestId}/comparison": ["get"],
      "/quotations/{id}/select": ["post"],
      "/purchase-orders": ["get", "post"],
      "/purchase-orders/{id}": ["get", "patch"],
      "/purchase-orders/{id}/status": ["post"],
      "/purchase-orders/{id}/prices": ["put"],
      "/purchase-orders/{id}/invoice-reference": ["put"],
      "/purchase-orders/{id}/receipts": ["get", "post"],
      "/purchase-orders/{id}/pdf": ["get"],
      "/purchase-orders/{id}/history": ["get"],
      "/stock": ["get"],
      "/stock/alerts": ["get"],
      "/stock/{locationId}/minimum": ["put"],
      "/reservations": ["get", "post"],
      "/reservations/{id}": ["get"],
      "/reservations/{id}/cancel": ["post"],
      "/movements": ["get", "post"],
      "/selections": ["post"],
      "/selections/export": ["post"],
      "/stock-minimum-batches": ["post"],
      "/stock-minimum-batches/preview": ["post"],
      "/movement-batches": ["post"],
      "/movement-batches/preview": ["post"],
      "/reports/materials": ["get"],
      "/reports/materials/export": ["get"],
      "/exports/materials-report": ["get"],
      "/api/health": ["get"],
    };
    for (const kind of [
      "materials",
      "suppliers",
      "prices",
      "works",
      "stock",
      "purchase-orders",
    ])
      expected[`/exports/${kind}`] = ["get"];
    for (const kind of [
      "clients",
      "suppliers",
      "works",
      "categories",
      "materials",
      "activities",
      "prices",
      "purchase-orders",
      "initial-stock",
    ])
      for (const action of ["template", "preview", "commit"])
        expected[`/imports/${kind}/${action}`] = [
          action === "template" ? "get" : "post",
        ];
    expect(Object.keys(disk.paths).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    expect(disk.paths["/exchange-rates/bna"].get["x-roles"]).toEqual(["GERENCIA", "COMPUTO"]);
    const bnaReference = disk.components.schemas.BnaReference.properties;
    expect(bnaReference.source.enum).toEqual([
      "https://www.bna.com.ar/Personas",
      "https://dolarapi.com/v1/ambito/dolares/bna",
    ]);
    expect(bnaReference.market.enum).toEqual(["BILLETES"]);
    expect(bnaReference.quotedAt.description).toMatch(/BNA.*actualización informadas por DolarApi/);
    expect(disk.paths["/exchange-rates/bna"].get.responses[503].description).toContain("Ninguna de las dos fuentes");
    expect(disk.paths["/purchase-orders/quantity-check"].post["x-roles"]).toEqual(["GERENCIA", "COMPRAS"]);
    const operationIds = new Set<string>();
    for (const [route, methods] of Object.entries(expected)) {
      expect(Object.keys(disk.paths[route]).sort()).toEqual(methods.sort());
      for (const method of methods) {
        const op = disk.paths[route][method];
        expect(op["x-roles"].length).toBeGreaterThan(0);
        expect(operationIds.has(op.operationId)).toBe(false);
        operationIds.add(op.operationId);
        expect(
          Object.entries(op.responses).some(
            ([status, response]) =>
              status.startsWith("2") && Boolean((response as S).content),
          ),
        ).toBe(true);
        for (const name of [...route.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))
          expect(op.parameters).toContainEqual(
            expect.objectContaining({ name, in: "path", required: true }),
          );
        if (op.requestBody) {
          const media = op.requestBody.content["application/json"];
          expect(media.schema).toBeDefined();
          expect(media.example).toBeDefined();
        }
      }
    }
  });
  it("describe campos obligatorios de dominio, decimal textual e idempotencia", () => {
    const components = disk.components.schemas;
    for (const name of [
      "OrderInput",
      "ReceiptInput",
      "ReservationInput",
      "MovementInput",
      "ApuInput",
      "VersionInput",
      "MaterialInput",
    ])
      expect(components[name].required.length).toBeGreaterThan(0);
    expect(components.OrderInput.required).toEqual(
      expect.arrayContaining([
        "supplierId",
        "destinationId",
        "currency",
        "taxBasis",
        "lines",
      ]),
    );
    expect(components.OrderInput.required).not.toContain("workId");
    expect(components.ApuInput.required).toContain("components");
    expect(components.ApuInput.properties.components.minItems ?? 0).toBe(0);
    const login = disk.paths["/auth/login"].post;
    expect(login.responses[200].headers["Set-Cookie"]).toBeDefined();
    for (const status of [401, 429])
      expect(login.responses[status].headers["Set-Cookie"]).toBeDefined();
    expect(login.responses[429].headers["Retry-After"]).toBeDefined();
    expect(login.parameters).toContainEqual(
      expect.objectContaining({ name: "Origin", required: true }),
    );
    expect(disk.paths["/auth/me"].get.responses[401].headers).toBeUndefined();
    expect(components.VersionInput.required).toContain("roundingBoundary");
    expect(components.ReceiptInput.required).toContain("deliveryNote");
    expect(components.CommercialLineInput.properties.quantity.type).toBe(
      "string",
    );
    for (const route of [
      "/purchase-orders",
      "/purchase-orders/{id}/receipts",
      "/reservations",
      "/movements",
      "/imports/initial-stock/commit",
      "/tools",
      "/tools/{id}/movements",
    ])
      expect(disk.paths[route].post.parameters).toContainEqual(
        expect.objectContaining({ name: "Idempotency-Key", required: true }),
      );
    expect(disk.paths["/reports/materials"].get.parameters).toContainEqual(
      expect.objectContaining({ name: "workId", required: true }),
    );
    expect(
      disk.paths["/materials"].get.parameters.find(
        (p: S) => p.name === "pageSize",
      ).schema.default,
    ).toBe(50);
    expect(
      disk.paths["/apu-items"].get.parameters.find(
        (p: S) => p.name === "pageSize",
      ).schema.default,
    ).toBe(25);
  });
  it("documenta filtros globales, idempotencia y DTO descriptivos sin falsear el legado", () => {
    for (const [route, queryNames] of Object.entries({
      "/works": ["q", "search", "status"],
      "/suppliers": ["search", "active"],
      "/materials": ["active", "categoryId"],
      "/requests": ["status"],
      "/purchase-orders": [
        "status",
        "requestId",
        "quotationId",
        "destinationId",
      ],
      "/audit": ["actorId", "action", "from", "to"],
    }))
      for (const name of queryNames)
        expect(disk.paths[route].get.parameters).toContainEqual(
          expect.objectContaining({ name, in: "query" }),
        );
    expect(disk.paths["/budgets/{id}/versions"].post.parameters).toContainEqual(
      expect.objectContaining({ name: "Idempotency-Key", required: true }),
    );
    expect(
      disk.paths["/computations/{id}"].patch.requestBody.content[
        "application/json"
      ].schema.$ref,
    ).toBe("#/components/schemas/ComputationPatch");
    expect(disk.components.schemas.MaterialPatch.properties).not.toHaveProperty(
      "unitId",
    );
    expect(materialPatchSchema.safeParse({ unitId: "immutable" }).success).toBe(
      false,
    );
    expect(disk.components.schemas.Material.properties).toHaveProperty("unit");
    expect(disk.components.schemas.Material.properties).toHaveProperty(
      "category",
    );
    expect(disk.components.schemas.WorkDetail.properties).toHaveProperty(
      "referenceVersionId",
    );
    expect(disk.components.schemas.OrderLineDetail.required).toContain(
      "pendingQuantity",
    );
    expect(disk.components.schemas.OrderDetail.required).toContain(
      "totalAmount",
    );
    expect(disk.components.schemas.MovementDetail.required).toContain(
      "actorName",
    );
    expect(disk.components.schemas.ZodFlattenDetails.required).toEqual([
      "formErrors",
      "fieldErrors",
    ]);
    for (const [route, name] of [
      ["/purchase-orders", "OrderWriteResult"],
      ["/movements", "MovementWriteResult"],
      ["/purchase-orders/{id}/receipts", "ReceiptWriteResult"],
    ])
      expect(
        disk.paths[route].post.responses[201].content["application/json"].schema
          .properties.data.$ref,
      ).toBe(`#/components/schemas/${name}`);
  });
  it("proyecciones de jefe excluyen economía y todas respuestas excluyen hashes", () => {
    for (const name of [
      "ChiefOrder",
      "VersionMaterials",
      "MaterialReport",
      "Stock",
      "ReceiptDetail",
    ]) {
      expect(fieldNames(disk.components.schemas[name])).not.toEqual(
        expect.arrayContaining(["unitPrice"]),
      );
      for (const forbidden of [
        "price",
        "unitPrice",
        "laborCost",
        "snapshot",
        "invoiceNumber",
        "currency",
        "passwordHash",
        "tokenHash",
      ])
        expect(fieldNames(disk.components.schemas[name])).not.toContain(
          forbidden,
        );
    }
    expect(disk.components.schemas.ChiefOrder.additionalProperties).toBe(false);
    expect(disk.components.schemas.ChiefOrderLine.additionalProperties).toBe(
      false,
    );
    expect(disk.components.schemas.VisibleOrder.anyOf).toContainEqual(
      expect.objectContaining({ "x-roles": ["JEFE_OBRA"] }),
    );
    const serialized = JSON.stringify(disk);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("tokenHash");
    for (const resource of [
      "/prices",
      "/apu-items",
      "/suppliers",
      "/budget-versions/{id}",
    ])
      expect(disk.paths[resource].get["x-roles"]).not.toContain("JEFE_OBRA");
  });
  it("conserva mano de obra explícita sin default ni null", () => {
    const input =
      disk.paths["/apu-items"].post.requestBody.content["application/json"]
        .example;
    expect(
      itemSchema.safeParse({ ...input, laborCost: undefined }).success,
    ).toBe(false);
    expect(itemSchema.safeParse({ ...input, laborCost: null }).success).toBe(
      false,
    );
    expect(itemSchema.safeParse({ ...input, laborCost: "0" }).success).toBe(
      true,
    );
  });
  it("precisión decimal conserva 16 enteros y 8 decimales de stock", () => {
    expect(
      new Prisma.Decimal("9999999999999999.12345678")
        .plus("0.00000001")
        .toFixed(),
    ).toBe("9999999999999999.12345679");
  });
  it("ejemplos de requests cumplen las validaciones reales de los handlers", () => {
    const cases: [
      string,
      string,
      { safeParse: (v: unknown) => { success: boolean } },
    ][] = [
      ["/works", "post", workSchema],
      ["/materials/{id}", "patch", materialPatchSchema],
      ["/computations/{id}", "patch", computationPatchSchema],
      ["/suppliers", "post", supplierSchema],
      ["/materials", "post", materialSchema],
      ["/presentations", "post", presentationSchema],
      ["/prices", "post", priceSchema],
      ["/reservations", "post", reserveSchema],
      ["/movements", "post", moveSchema],
      ["/apu-items", "post", itemSchema],
      ["/computations", "post", computationSchema],
      ["/budgets", "post", budgetSchema],
      ["/apu-items/{id}/calculate", "post", valuationSchema],
      ["/budgets/{id}/versions", "post", versionSchema],
      ["/requests", "post", requestSchema],
      ["/quotations", "post", quotationSchema],
      ["/purchase-orders", "post", orderSchema],
      ["/purchase-orders/{id}/receipts", "post", receiptSchema],
    ];
    for (const [route, method, schema] of cases) {
      const example =
        disk.paths[route][method].requestBody.content["application/json"]
          .example;
      expect(schema.safeParse(example).success, `${method} ${route}`).toBe(
        true,
      );
    }
    for (const [kind, schema] of Object.entries(importSchemas))
      for (const action of ["preview", "commit"]) {
        const example =
          disk.paths[`/imports/${kind}/${action}`].post.requestBody.content[
            "application/json"
          ].example;
        expect(inputSchema.safeParse(example).success).toBe(true);
        expect(
          schema.safeParse(example.rows[0]).success,
          `${kind} ${action}`,
        ).toBe(true);
      }
  });
});

it("documenta las dos descargas, entradas exclusivas, vista previa y permisos por tipo", () => {
  for (const kind of Object.keys(importSchemas)) {
    const template = disk.paths[`/imports/${kind}/template`].get;
    expect(template.parameters).toContainEqual(expect.objectContaining({
      name: "format", in: "query", required: false,
      schema: expect.objectContaining({ enum: ["xlsx", "csv"], default: "csv" }),
    }));
    expect(Object.keys(template.responses["200"].content)).toEqual([
      "text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]);
    expect(template["x-roles"]).toEqual(kind === "prices" ? ["GERENCIA", "COMPRAS", "COMPUTO"] : ["GERENCIA"]);
    for (const action of ["preview", "commit"]) {
      const op = disk.paths[`/imports/${kind}/${action}`].post;
      const schema = op.requestBody.content["application/json"].schema;
      expect(schema.oneOf.map(({ required }: S) => required)).toEqual(
        kind === "prices" ? [["rows"], ["csv"]] : [["rows"], ["csv"], ["file"]],
      );
      expect(op.responses["422"]).toBeDefined();
      if (action === "preview") {
        const content = op.responses["200"].content["application/json"].schema;
        expect(content.properties.data.properties.table.properties.rows.items.properties.automaticCode).toBeDefined();
        if (kind === "activities")
          expect(content.properties.data.properties.categoryPlan.items.properties.status).toEqual({ const: "reuse" });
      }
    }
  }
});

import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { pdfText, pdfEvidence } from "./helpers/pdf-fixture";
import { db } from "../src/core/db";
import { sessionHash } from "../src/core/auth";
import { dispatch } from "../src/router";
import {
  calculateCommercial,
  editorContentSchema,
  type EditorContent,
} from "../src/modules/commercial-domain";
import { assertClosureContract } from "./closure-fixture";
const enabled = process.env.RUN_INTEGRATION === "1",
  tag = randomUUID(),
  origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
const token = randomUUID().replaceAll("-", "").repeat(2);
let actorId: string,
  workId: string,
  clientId: string,
  unitId: string,
  categoryId: string,
  budgetId: string,
  content: EditorContent;
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  key: string = randomUUID(),
) {
  const r = await dispatch(
    new Request(`${origin}/api/v1/${path}`, {
      method,
      headers: {
        origin,
        cookie: `ceo_session=${token}`,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    path.split("/"),
  );
  return r;
}
async function data(
  path: string,
  method = "GET",
  body?: unknown,
  key?: string,
) {
  const r = await call(path, method, body, key);
  const j = await r.json();
  expect(r.status, JSON.stringify(j)).toBeLessThan(300);
  assertClosureContract(path, method, r.status, j);
  return j.data;
}
describe.skipIf(!enabled)("presupuesto comercial real en PostgreSQL", () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      !url.pathname.includes("test")
    )
      throw Error("Sólo base local test");
    const actor = await db.user.create({
      data: {
        email: `commercial-${tag}@test.invalid`,
        name: "Computista sintético",
        passwordHash: "not-a-login-hash",
        role: "COMPUTO",
      },
    });
    actorId = actor.id;
    await db.session.create({
      data: {
        tokenHash: sessionHash(token),
        userId: actor.id,
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    const client = await db.client.create({
      data: {
        code: `client-${tag}`,
        name: "Comitente sintético con varias obras",
      },
    });
    clientId = client.id;
    const work = await db.work.create({
      data: {
        code: `commercial-${tag}`,
        name: "Obra comercial áéíóú ñ",
        clientId: client.id,
        address: "Calle sintética 123",
      },
    });
    workId = work.id;
    const unit = await db.unit.create({
      data: {
        code: `commercial-${tag}`,
        name: "Unidad comercial sintética",
        symbol: "m²",
      },
    });
    unitId = unit.id;
    const cat = await db.category.create({
      data: { code: `commercial-${tag}`, name: "VARIOS" },
    });
    categoryId = cat.id;
    content = {
      currency: "ARS",
      taxBasis: "EXCLUDED",
      markup: "50",
      conditions: "Validez comercial: 30 días",
      exclusions: "Sin equipamiento",
      observations: "Presentación sintética",
      deadline: "90 días",
      lines: [
        {
          key: randomUUID(),
          itemId: null,
          code: null,
          name: "Concepto directo — terminación m²",
          categoryId: cat.id,
          category: "VARIOS",
          unitId: unit.id,
          unit: "m²",
          quantity: "3",
          laborUnitCost: "100000",
          directUnitCost: "900000",
          status: "ACTIVE",
          materials: [],
        },
      ],
    };
  });
  afterAll(() => db.$disconnect());
  it("crea un borrador comercial desde un cómputo con cantidades exactas e idempotencia", async () => {
    const material = await db.material.create({
      data: { code: `computation-${tag}`, name: "Malla sintética", unitId },
    });
    const price = await data("prices", "POST", {
      materialId: material.id,
      price: "10",
      baseQuantity: "1",
      currency: "ARS",
      taxBasis: "EXCLUDED",
      effectiveAt: "2020-01-01T00:00:00Z",
    });
    const cerco = await data("apu-items", "POST", {
      name: "Cerco de obra",
      categoryId,
      unitId,
      laborCost: "20",
      laborCurrency: "ARS",
      laborTaxBasis: "EXCLUDED",
      components: [{ materialId: material.id, coefficient: "1.25" }],
    });
    await data(`activity-costing/${cerco.id}`, "PUT", {
      revision: 0,
      content: {
        currency: "ARS",
        taxBasis: "EXCLUDED",
        laborMode: "DIRECT",
        labor: [],
        materials: [{ materialId: material.id, priceId: price.id }],
      },
    });
    const plaster = await db.material.create({
      data: { code: `plaster-${tag}`, name: "Mezcla sintética", unitId },
    });
    await data("prices", "POST", {
      materialId: plaster.id,
      price: "12",
      baseQuantity: "1",
      currency: "USD",
      taxBasis: "EXCLUDED",
      effectiveAt: "2020-01-01T00:00:00Z",
    });
    const revoque = await data("apu-items", "POST", {
      name: "Revoque",
      categoryId,
      unitId,
      laborCost: "30",
      directCost: "5",
      laborCurrency: "USD",
      laborTaxBasis: "EXCLUDED",
      components: [{ materialId: plaster.id, coefficient: "2" }],
    });
    const computation = await data("computations", "POST", {
      workId,
      name: "Medición sintética",
      lines: [
        { itemId: cerco.id, quantity: "30" },
        { itemId: revoque.id, quantity: "120" },
        { itemId: cerco.id, quantity: "0.12345678" },
      ],
    });
    const before = await data(`computations/${computation.id}`);
    const other = await db.work.create({
      data: { code: `other-${tag}`, name: "Otra obra", clientId },
    });
    const input = { workId, name: `Presupuesto desde cómputo ${tag}`, computationId: computation.id };
    for (const [body, status] of [
      [{ ...input, workId: other.id }, 422],
      [{ ...input, computationId: randomUUID() }, 404],
      [{ ...input, templateId: randomUUID() }, 422],
      [{ ...input, sourceVersionId: randomUUID() }, 422],
    ] as const) {
      expect((await call("budget-editor", "POST", body)).status).toBe(status);
    }
    expect(await db.budget.count({ where: { name: input.name } })).toBe(0);

    const key = randomUUID();
    const [created, replay] = await Promise.all([
      data("budget-editor", "POST", input, key),
      data("budget-editor", "POST", input, key),
    ]);
    expect(created.id).toBe(replay.id);
    expect(await db.budget.count({ where: { name: input.name } })).toBe(1);
    const { draft } = await data(`budget-editor/${created.id}`);
    const editor: EditorContent = draft.content;
    expect(editor.lines).toHaveLength(3);
    expect(new Set(editor.lines.map((line) => line.key)).size).toBe(3);
    const fenceLines = editor.lines.filter((line) => line.itemId === cerco.id);
    expect(fenceLines.map((line) => line.quantity).sort()).toEqual(["0.12345678", "30"]);
    for (const line of fenceLines) {
      expect(line).toMatchObject({ name: cerco.name, categoryId, unit: "m²", laborUnitCost: "20" });
      expect(line.materials).toMatchObject([
        { materialId: material.id, coefficient: "1.25", unitPrice: "10", sourcePriceId: price.id },
      ]);
    }
    expect(editor.lines.find((line) => line.itemId === revoque.id)).toMatchObject({
      quantity: "120", laborUnitCost: null, directUnitCost: null,
      materials: [{ materialId: plaster.id, coefficient: "2", unitPrice: null, sourcePriceId: null }],
    });
    fenceLines.find((line) => line.quantity === "30")!.quantity = "35";
    await data(`budget-editor/${created.id}`, "PUT", { revision: draft.revision, content: editor });
    expect(await data(`computations/${computation.id}`)).toEqual(before);
  });
  it("T08/T15: copia plantilla, cinco guardados no crean revisiones; conflicto no pisa", async () => {
    const template = await data("budget-templates", "POST", {
      name: `BASE sintética ${tag}`,
      content,
    });
    const b = await data("budget-editor", "POST", {
      workId,
      name: "Presupuesto de prueba",
      templateId: template.id,
    });
    budgetId = b.id;
    let revision = 1;
    for (let i = 0; i < 5; i++) {
      const saved = await data(`budget-editor/${budgetId}`, "PUT", {
        revision,
        content,
      });
      revision = saved.revision;
    }
    expect(await db.budgetVersion.count({ where: { budgetId } })).toBe(0);
    expect(
      (await call(`budget-editor/${budgetId}`, "PUT", { revision: 1, content }))
        .status,
    ).toBe(409);
    expect(
      (await db.budgetDraft.findUniqueOrThrow({ where: { budgetId } }))
        .revision,
    ).toBe(6);
    expect(
      (
        await db.budgetTemplate.findUniqueOrThrow({
          where: { id: template.id },
        })
      ).content,
    ).toEqual(content);
  });
  it("T15–T21: preview sin escritura, R1 idempotente, R2 conserva R1 y PDF", async () => {
    const preview = await call(
      `budget-editor/${budgetId}/preview`,
      "POST",
      content,
    );
    expect(preview.status).toBe(200);
    const previewBytes = new Uint8Array(await preview.arrayBuffer());
    expect(
      (await PDFDocument.load(previewBytes)).getPageCount(),
    ).toBeGreaterThan(0);
    await pdfEvidence("comercial-preview.pdf", previewBytes);
    expect(await db.budgetVersion.count({ where: { budgetId } })).toBe(0);
    const key = randomUUID(),
      [a, b] = await Promise.all([
        data(`budget-editor/${budgetId}/issue`, "POST", { revision: 6 }, key),
        data(`budget-editor/${budgetId}/issue`, "POST", { revision: 6 }, key),
      ]);
    expect(a.id).toBe(b.id);
    expect(a.snapshot.commercial.pdfTemplateVersion).toBe(3);
    expect(a.snapshot.commercialTotal).toBe("4500000.00");
    expect(a.status).toBe("REFERENCE");
    const first = Buffer.from(
      await (await call(`budget-issues/${a.id}/pdf`)).arrayBuffer(),
    );
    expect(first.includes(Buffer.from("900000"))).toBe(false);
    await pdfEvidence("comercial-R1.pdf", first);
    const publicText = await pdfText(first);
    expect(publicText).toContain("DESCRIPCION RUBRO / ITEM");
    expect(publicText).toContain("$ 4.500.000,00 + IVA");
    expect(await pdfText(previewBytes)).toContain("DESCRIPCION RUBRO / ITEM");
    const normalized = (text: string) =>
      text
        .replace(/Vista previa|R1|Página \d+ de \d+/g, "")
        .replace(/\s+/g, " ")
        .trim();
    expect(normalized(await pdfText(previewBytes))).toBe(
      normalized(publicText),
    );
    expect(publicText).not.toMatch(
      /900[.,]?000|100[.,]?000|laborUnitCost|directUnitCost|markup/,
    );
    expect(
      (await data(`budget-editor/${budgetId}/issue`, "POST", { revision: 6 }))
        .id,
    ).toBe(a.id);
    await db.client.update({
      where: { id: clientId },
      data: { name: "Nombre maestro cambiado" },
    });
    expect(
      Buffer.from(
        await (await call(`budget-issues/${a.id}/pdf`)).arrayBuffer(),
      ),
    ).toEqual(first);
    await db.work.update({
      where: { id: workId },
      data: {
        name: "Obra maestra modificada",
        address: "Dirección modificada",
      },
    });
    content = {
      ...content,
      markup: "20",
      conditions: "Condición nueva sólo en R2",
    };
    const draft = await data(`budget-editor/${budgetId}`, "PUT", {
      revision: 6,
      content,
    });
    const next = await data(`budget-editor/${budgetId}/issue`, "POST", {
      revision: draft.revision,
    });
    expect(next.id).not.toBe(a.id);
    expect(next.number).toBe(2);
    expect(next.snapshot.commercial.pdfTemplateVersion).toBe(3);
    const second = new Uint8Array(
      await (await call(`budget-issues/${next.id}/pdf`)).arrayBuffer(),
    );
    await pdfEvidence("comercial-R2.pdf", second);
    expect(await pdfText(second)).toContain("Condición nueva sólo en R2");
    expect(publicText).toContain("Validez comercial: 30 días");
    expect(publicText).toContain("Obra comercial");
    expect(next.snapshot.commercialTotal).toBe("3600000.00");
    expect(
      Buffer.from(
        await (await call(`budget-issues/${a.id}/pdf`)).arrayBuffer(),
      ),
    ).toEqual(first);
    expect(
      (await db.budgetVersion.findUniqueOrThrow({ where: { id: a.id } }))
        .snapshot,
    ).toEqual(a.snapshot);
    await expect(
      db.budgetIssue.update({
        where: { versionId: a.id },
        data: { commercialTotal: "1" },
      }),
    ).rejects.toThrow();
  });
  it("una revisión V2 histórica conserva bytes y se reutiliza hasta que cambia el borrador", async () => {
    const template = await data("budget-templates", "POST", {
      name: `Histórico V2 sintético ${tag}`,
      content,
    });
    const budget = await data("budget-editor", "POST", {
      workId,
      name: "Oferta sintética con antecedente V2",
      templateId: template.id,
    });
    const { draft, work } = await db.budget.findUniqueOrThrow({
      where: { id: budget.id },
      include: { draft: true, work: { include: { client: true } } },
    });
    const editor = editorContentSchema.parse(draft!.content);
    const calculation = calculateCommercial(editor);
    const commercial = {
      client: {
        name: work.client!.name,
        taxId: work.client!.taxId,
        address: work.client!.address,
      },
      work: { name: work.name, address: work.address },
      name: budget.name,
      conditions: editor.conditions,
      exclusions: editor.exclusions,
      observations: editor.observations,
      deadline: editor.deadline,
      pdfTemplateVersion: 2,
      nonPricedLines: [],
    };
    const issuedAt = new Date("2026-10-01T12:00:00.000Z");
    const contentHash = createHash("sha256")
      .update(JSON.stringify({ content: editor, commercial }))
      .digest("hex");
    const historical = await db.budgetVersion.create({
      data: {
        budgetId: budget.id,
        number: 1,
        currency: editor.currency,
        taxBasis: editor.taxBasis,
        precision: 2,
        roundingMode: "HALF_UP",
        createdById: actorId,
        snapshot: {
          ...calculation,
          editorContent: editor,
          commercial: { ...commercial, issuedAt: issuedAt.toISOString() },
          computationId: budget.id,
          computationName: budget.name,
          overrides: [],
        },
        issue: {
          create: {
            contentHash,
            issuedAt,
            commercialTotal: calculation.commercialTotal,
          },
        },
      },
    });
    const oldPdf = await call(`budget-issues/${historical.id}/pdf`);
    expect(oldPdf.status).toBe(200);
    const oldBytes = new Uint8Array(await oldPdf.arrayBuffer());
    expect(await pdfText(oldBytes)).toContain("Precio unitario");
    await pdfEvidence("comercial-historico-R1-v2.pdf", oldBytes);

    const unchanged = await data(`budget-editor/${budget.id}/issue`, "POST", {
      revision: draft!.revision,
    });
    expect(unchanged.id).toBe(historical.id);
    expect(unchanged.issue.contentHash).toBe(contentHash);
    expect(
      await db.budgetVersion.count({ where: { budgetId: budget.id } }),
    ).toBe(1);

    const saved = await data(`budget-editor/${budget.id}`, "PUT", {
      revision: draft!.revision,
      content: { ...editor, observations: "Cambio sintético de presentación" },
    });
    const next = await data(`budget-editor/${budget.id}/issue`, "POST", {
      revision: saved.revision,
    });
    expect(next.number).toBe(2);
    expect(next.snapshot.commercial.pdfTemplateVersion).toBe(3);
    const nextBytes = new Uint8Array(
      await (await call(`budget-issues/${next.id}/pdf`)).arrayBuffer(),
    );
    expect(await pdfText(nextBytes)).toContain(
      "Cambio sintético de presentación",
    );
    await pdfEvidence("comercial-historico-R2-v3.pdf", nextBytes);
    expect(
      new Uint8Array(
        await (await call(`budget-issues/${historical.id}/pdf`)).arrayBuffer(),
      ),
    ).toEqual(oldBytes);
    expect(
      (
        await db.budgetVersion.findUniqueOrThrow({
          where: { id: historical.id },
        })
      ).snapshot,
    ).toEqual(historical.snapshot);
  });
  it("T18: emitir otra propuesta no reemplaza la referencia existente", async () => {
    const reference = await db.budgetVersion.findFirstOrThrow({
      where: { budget: { workId }, status: "REFERENCE" },
    });
    const b = await data("budget-editor", "POST", {
      workId,
      name: "Alternativa",
      sourceVersionId: reference.id,
    });
    const alternative = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 1,
    });
    expect(alternative.status).toBe("DRAFT");
    expect(
      (
        await db.budgetVersion.findFirstOrThrow({
          where: { budget: { workId }, status: "REFERENCE" },
        })
      ).id,
    ).toBe(reference.id);
  });
  it("T08: incorpora BASE real una sola vez y copia su composición sin vínculos vivos", async () => {
    const info = await data("budget-templates/base");
    expect(info.activities).toBe(146);
    expect(info.issues.length).toBeGreaterThan(0);
    const key = randomUUID(),
      base = await data("budget-templates/base", "POST", undefined, key),
      again = await data("budget-templates/base", "POST", undefined, key);
    expect(base.id).toBe(again.id);
    const b = await data("budget-editor", "POST", {
        workId,
        name: "Desde BASE real",
        templateId: base.id,
      }),
      editor = await data(`budget-editor/${b.id}`);
    const source = JSON.stringify(base.content),
      copied = editor.draft.content;
    expect(copied.lines).toHaveLength(146);
    expect(copied.lines[0].materials.length).toBeGreaterThan(0);
    expect(copied.lines[0].quantity).toBe("0");
    copied.lines[0].quantity = "10";
    await data(`budget-editor/${b.id}`, "PUT", {
      revision: 1,
      content: copied,
    });
    const version = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 2,
    });
    expect(Number(version.snapshot.totalCost)).toBeGreaterThan(0);
    expect(version.snapshot.materials.length).toBeGreaterThan(0);
    expect(
      JSON.stringify(
        (await db.budgetTemplate.findUniqueOrThrow({ where: { id: base.id } }))
          .content,
      ),
    ).toBe(source);
  });
  it("T07/T11/T53: actividad reutilizable con otros directos; cálculo y versión V1 conservan costo sin materiales ficticios", async () => {
    const item = await data("apu-items", "POST", {
      name: "Actividad con seguro o servicio directo",
      categoryId,
      unitId,
      laborCost: "20",
      directCost: "100",
      laborCurrency: "ARS",
      laborTaxBasis: "EXCLUDED",
      components: [],
    });
    expect(item.directCost).toBe("100");
    const valuation = {
      currency: "ARS",
      taxBasis: "EXCLUDED",
      precision: 2,
      roundingMode: "HALF_UP",
      roundingBoundary: "EXTENDED_LINE_COMPONENTS",
      prices: [],
    };
    const calculation = await data(
      `apu-items/${item.id}/calculate`,
      "POST",
      valuation,
    );
    expect(calculation.totalCost).toBe("120.00");
    expect(calculation.directCost).toBe("100.00");
    expect(calculation.materials).toEqual([]);
    const computation = await data("computations", "POST", {
        workId,
        name: "Directos reutilizados",
        lines: [{ itemId: item.id, quantity: "3" }],
      }),
      budget = await data("budgets", "POST", {
        workId,
        name: "Costos anteriores con directos",
      }),
      version = await data(`budgets/${budget.id}/versions`, "POST", {
        ...valuation,
        computationId: computation.id,
      });
    expect(version.snapshot.totalCost).toBe("360.00");
    const legacyPdf = await call(`budget-issues/${version.id}/pdf`);
    expect(legacyPdf.status).toBe(422);
    expect((await legacyPdf.json()).error.code).toBe("LEGACY_COST_VERSION");
    expect(version.snapshot.directCost).toBe("300.00");
    await data(`apu-items/${item.id}`, "PATCH", {
      name: item.name,
      categoryId,
      unitId,
      laborCost: "20",
      directCost: "200",
      laborCurrency: "ARS",
      laborTaxBasis: "EXCLUDED",
      components: [],
    });
    expect(
      (await data(`budget-versions/${version.id}`)).snapshot.totalCost,
    ).toBe("360.00");
    const copied = await data("budget-editor", "POST", {
        workId,
        name: "Comercial desde costos anteriores",
        sourceVersionId: version.id,
      }),
      draft = await data(`budget-editor/${copied.id}`);
    expect(draft.draft.content.lines[0].directUnitCost).toBe("100");
    expect(draft.draft.content.lines[0].unit).toBe("m²");
    expect((await data(`budget-versions/${version.id}`)).snapshot).toEqual(
      version.snapshot,
    );
    expect(
      (
        await call(`budget-editor/${budget.id}`, "PUT", {
          revision: 0,
          content: draft.draft.content,
        })
      ).status,
    ).toBe(422);
  });
  it("T10/T22: diferencias deliberadas conservan ajustes manuales y no toman futuros/inactivos", async () => {
    const material = await db.material.create({
        data: {
          code: `price-${tag}`,
          name: "Material para actualización",
          unitId,
        },
      }),
      supplier = await db.supplier.create({
        data: { code: `price-${tag}`, name: "Corralón para actualización" },
      });
    const price = await data("prices", "POST", {
      materialId: material.id,
      supplierId: supplier.id,
      price: "10",
      baseQuantity: "1",
      currency: "ARS",
      taxBasis: "EXCLUDED",
      effectiveAt: "2020-01-01T00:00:00Z",
    });
    const next = await data("prices", "POST", {
      materialId: material.id,
      supplierId: supplier.id,
      price: "12",
      baseQuantity: "1",
      currency: "ARS",
      taxBasis: "EXCLUDED",
      effectiveAt: "2021-01-01T00:00:00Z",
    });
    await data("prices", "POST", {
      materialId: material.id,
      supplierId: supplier.id,
      price: "1",
      baseQuantity: "1",
      currency: "ARS",
      taxBasis: "EXCLUDED",
      effectiveAt: "2099-01-01T00:00:00Z",
    });
    const inactive = await db.supplier.create({
      data: {
        code: `inactive-${tag}`,
        name: "Corralón inactivo",
        active: false,
      },
    });
    await db.materialPrice.create({
      data: {
        materialId: material.id,
        supplierId: inactive.id,
        price: "2",
        baseQuantity: "1",
        currency: "ARS",
        taxBasis: "EXCLUDED",
        effectiveAt: new Date("2022-01-01T00:00:00Z"),
      },
    });
    const b = await data("budget-editor", "POST", {
        workId,
        name: "Actualizar referencias",
      }),
      c: EditorContent = {
        ...content,
        lines: [0, 1].map((i) => ({
          key: randomUUID(),
          itemId: null,
          code: null,
          name: `Partida ${i}`,
          categoryId,
          category: "VARIOS",
          unitId,
          unit: "m²",
          quantity: "1",
          laborUnitCost: "0",
          directUnitCost: "0",
          status: "ACTIVE",
          materials: [
            {
              materialId: material.id,
              name: material.name,
              unitId,
              unit: "m²",
              coefficient: "1",
              unitPrice: i ? "99" : "10",
              sourcePriceId: i ? null : price.id,
            },
          ],
        })),
      };
    await data(`budget-editor/${b.id}`, "PUT", { revision: 1, content: c });
    const changes = await data(
      `budget-editor/${b.id}/price-updates`,
      "POST",
      c,
    );
    expect(
      changes.changes.map((r: { next: string; manual: boolean }) => ({
        next: r.next,
        manual: r.manual,
      })),
    ).toEqual([
      { next: "12", manual: false },
      { next: "12", manual: true },
    ]);
    expect((await data(`budget-editor/${b.id}`)).draft.content).toEqual(c);
    c.lines[0].materials[0].unitPrice = "12";
    c.lines[0].materials[0].sourcePriceId = next.id;
    await data(`budget-editor/${b.id}`, "PUT", { revision: 2, content: c });
    const issued = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 3,
    });
    expect(issued.snapshot.lines[1].materialUnitCost).toBe("99");
    c.lines[0].materials[0].unitPrice = "13";
    expect(
      (await call(`budget-editor/${b.id}`, "PUT", { revision: 3, content: c }))
        .status,
    ).toBe(422);
  });
  it("revisión técnica: un reconocimiento no convierte demanda incompleta en exacta; evidencia y cambios quedan auditados", async () => {
    const c = structuredClone(content);
    c.materialDemandIncomplete = true;
    c.lines[0].materialReview = {
      status: "UNRESOLVED",
      detail: "Falta identificar cantidades físicas de la fuente",
      evidence: "Fuente de prueba E10",
    };
    const t = await data("budget-templates", "POST", {
      name: `Revisión física ${tag}`,
      content: c,
    });
    const b = await data("budget-editor", "POST", {
      workId,
      name: "Demanda incompleta",
      templateId: t.id,
    });
    const acknowledgement = structuredClone(
      (await data(`budget-editor/${b.id}`)).draft.content,
    );
    acknowledgement.materialDemandIncomplete = false;
    delete acknowledgement.lines[0].materialReview;
    const saved = await data(`budget-editor/${b.id}`, "PUT", {
      revision: 1,
      content: acknowledgement,
    });
    expect(saved.content.materialDemandIncomplete).toBe(true);
    expect(saved.content.lines[0].materialReview.detail).toBe(
      "Falta identificar cantidades físicas de la fuente",
    );
    expect(
      (await data(`budget-editor/${b.id}/calculate`, "POST", saved.content))
        .materialDemandIncomplete,
    ).toBe(true);
    const resolved = structuredClone(saved.content);
    resolved.lines[0].materialReview = {
      status: "DIRECT",
      detail: "Servicio sin composición material",
      evidence: "Documento sintético de servicio, sección 2",
    };
    const next = await data(`budget-editor/${b.id}`, "PUT", {
      revision: 2,
      content: resolved,
    });
    expect(
      (await data(`budget-editor/${b.id}/calculate`, "POST", next.content))
        .materialDemandIncomplete,
    ).toBe(false);
    const audit = await db.auditLog.findFirst({
      where: { entityId: b.id, action: "SAVE_DRAFT" },
      orderBy: { createdAt: "desc" },
    });
    expect(JSON.stringify(audit?.after)).toContain("Documento sintético");
  });

  it("agregado directo y composición física: conserva precio faltante, demanda y revisión anterior sin doble costo", async () => {
    const m = await db.material.create({
      data: {
        code: `aggregate-${tag}`,
        name: "Material físico documentado",
        unitId,
      },
    });
    const c = structuredClone(content);
    c.lines[0].materialsIncludedInDirect = true;
    c.lines[0].materials = [
      {
        materialId: m.id,
        name: m.name,
        unitId,
        unit: "m²",
        coefficient: "2",
        unitPrice: null,
        sourcePriceId: null,
      },
    ];
    c.lines[0].materialReview = {
      status: "VERIFIED",
      detail: "Cantidad de fuente comprobada",
      evidence: "Documento sintético D2",
    };
    const t = await data("budget-templates", "POST", {
      name: `Agregado documentado ${tag}`,
      content: c,
    });
    const b = await data("budget-editor", "POST", {
      workId,
      name: "Agregado y cantidades",
      templateId: t.id,
    });
    const r1 = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 1,
    });
    expect(r1.snapshot.totalCost).toBe("3000000.00");
    expect(r1.snapshot.materials[0].quantity).toBe("6");
    expect(r1.snapshot.lines[0].materials[0].unitPrice).toBeNull();
    const invalid = structuredClone(
      (await data(`budget-editor/${b.id}`)).draft.content,
    );
    delete invalid.lines[0].materialReview;
    invalid.lines[0].materials = [];
    expect(
      (
        await call(`budget-editor/${b.id}`, "PUT", {
          revision: 1,
          content: invalid,
        })
      ).status,
    ).toBe(422);
    expect((await data(`budget-editor/${b.id}`)).draft.revision).toBe(1);

    c.lines[0].materials[0].unitPrice = "20";
    c.lines[0].directUnitCost = "0";
    c.lines[0].materialsIncludedInDirect = false;
    await data(`budget-editor/${b.id}`, "PUT", { revision: 1, content: c });
    const r2 = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 2,
    });
    expect(r2.snapshot.totalCost).toBe("300120.00");
    expect(r2.snapshot.materials).toEqual(r1.snapshot.materials);
    expect(
      (await db.budgetVersion.findUniqueOrThrow({ where: { id: r1.id } }))
        .snapshot,
    ).toEqual(r1.snapshot);
  });

  it("PDF extenso conserva nombres, condiciones, incluidos/excluidos y R1 tras cambiar el borrador", async () => {
    const c = structuredClone(content);
    c.conditions =
      "Condición de ejecución, coordinación y alcance en m² y m³. ".repeat(50);
    c.lines = Array.from({ length: 60 }, (_, i) => ({
      ...c.lines[0],
      key: `stress-${i}`,
      name: `Partida ${i + 1}: hormigón, terminaciones y protección de superficies m²/m³ con descripción extensa y alcances detallados. `.repeat(
        3,
      ),
      quantity: "1",
    }));
    c.lines.push({
      ...c.lines[0],
      key: "stress-included",
      name: "Partida incluida de prueba",
      status: "INCLUDED",
      quantity: null,
    });
    c.lines.push({
      ...c.lines[0],
      key: "stress-excluded",
      name: "Partida excluida de prueba",
      status: "EXCLUDED",
      quantity: null,
    });
    const t = await data("budget-templates", "POST", {
      name: `PDF extenso ${tag}`,
      content: c,
    });
    const b = await data("budget-editor", "POST", {
      workId,
      name: "PDF extenso de aceptación",
      templateId: t.id,
    });
    const r = await data(`budget-editor/${b.id}/issue`, "POST", {
      revision: 1,
    });
    const pdf = Buffer.from(
      await (await call(`budget-issues/${r.id}/pdf`)).arrayBuffer(),
    );
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(5);
    const text = await pdfText(pdf);
    expect(text).toContain("Partida incluida de prueba · Incluida en otra partida");
    expect(text).toContain("Partida excluida de prueba · No se cotiza");
    c.conditions = "Cambio del borrador posterior a R1";
    await data(`budget-editor/${b.id}`, "PUT", { revision: 1, content: c });
    expect(
      Buffer.from(
        await (await call(`budget-issues/${r.id}/pdf`)).arrayBuffer(),
      ),
    ).toEqual(pdf);
    await pdfEvidence("comercial-extenso-R1.pdf", pdf);
  });
});

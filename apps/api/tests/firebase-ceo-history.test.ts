import { describe, expect, it } from "vitest";
import { parseFirebaseHistory, prepareFirebaseHistory } from "../scripts/firebase-ceo-history";
import { assertLocalTestTarget, verifyConfirmation } from "../scripts/import-firebase-ceo-history";

const ts = 1700000000000;
const order = (number: number, fields: Record<string, unknown> = {}) => ({
  id: `order-${number}`, num: String(number), numOCPDF: number, ts, estado: "original", fecha: "",
  obra: "Obra sintética", proveedor: "Proveedor sintético", responsable: "", rubro: "",
  comentario: "", notas: "", ...fields,
});
const reference = (total: number, importe?: number, num = "01-002") => ({ total, importe, num, cuit: "", ts });
const make = (orders: ReturnType<typeof order>[], fields: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({
    ordenes: Object.fromEntries(orders.map((row) => [row.id, row])),
    config: { nextOCNum: 50 }, ...fields,
  }));
const identity = async (num: string) => num;
async function prepare(bytes: Buffer, catalog: Parameters<typeof prepareFirebaseHistory>[1] = { suppliers: [], works: [] }) {
  return prepareFirebaseHistory(parseFirebaseHistory(bytes), catalog, async (numbers) =>
    new Map(await Promise.all(numbers.map(async (number) => [number, await identity(number)] as const))));
}

describe("Transformación del histórico Firebase", () => {
  it("conserva una OC incompleta y cantidades textuales con unidad vacía", async () => {
    const rows = [order(1, { proveedor: "", obra: "" }),
      order(2, { items: [{ desc: " Material ", cant: "2 bolsas y media", unit: "" }], notas: "Nota", cargadaHolistor: true })];
    const result = await prepare(make(rows));
    expect(result.counts).toMatchObject({ orders: 2, withoutSupplier: 1, withoutLines: 1, lines: 1 });
    expect(result.orders[0]).toMatchObject({ number: 1, recordedAt: new Date(ts),
      supplierName: "", supplierId: null, sourceData: { fecha: "" } });
    expect(result.orders[0].sourceData).not.toHaveProperty("items");
    expect(result.orders[1].sourceData).toMatchObject({ items: [{ desc: " Material ", cant: "2 bolsas y media", unit: "" }], notas: "Nota", cargadaHolistor: true });
  });

  it("selecciona la factura única o el array, preserva el resumen y distingue cero de null", async () => {
    const result = await prepare(make([
      order(3, { factura: reference(10) }),
      order(4, { factura: reference(30, undefined, "RESUMEN"), facturas: [reference(10, 0, "A"), reference(20, 5, "B")] }),
    ]));
    expect(result.counts).toMatchObject({ referencesFromArrays: 2, referencesFromSummary: 1, invoices: 3, referencesWithoutTaxId: 3 });
    expect(result.invoices.map((invoice) => [invoice.number, invoice.links[0].allocatedAmount?.toFixed() ?? null]))
      .toEqual([["01-002", null], ["A", "0"], ["B", "5"]]);
    expect(result.invoices[1]).toMatchObject({ currency: null, paymentStatus: null, documentType: null, issuedAt: null, issuerTaxId: null,
      sourceData: { references: [{ original: { num: "A", ts, importe: "0" }, summary: { num: "RESUMEN", total: "30" } }] } });
  });

  it("consolida una distribución exacta compatible y separa la referencia discrepante", async () => {
    const result = await prepare(make([
      order(5, { factura: reference(30, 0.01) }),
      order(6, { factura: reference(30, 29.99) }),
      order(7, { factura: reference(1, 1) }),
    ]));
    expect(result.consolidations).toMatchObject([{ method: "importe", total: "30",
      allocations: [{ orderNumber: 5, amount: "0.01" }, { orderNumber: 6, amount: "29.99" }] }]);
    expect(result.ambiguous).toMatchObject([{ orderNumbers: [7] }]);
    expect(result.invoices).toHaveLength(2);
  });

  it("usa sel y verifica la suma, el proveedor, las referencias y el conjunto de asig", async () => {
    const rows = [order(8, { factura: reference(1221.61) }), order(9, { factura: reference(1221.61) })];
    const entry = { num: "01-002", prov: "Proveedor sintético", total: 1221.61,
      sel: { "order-8": "1.221,60", "order-9": "0,01" }, asig: ["8", "8", "9"], upd: ts };
    const run = (fields = {}) => prepare(make(rows, { conciliaciones: { "01-002": { ...entry, ...fields } } }));
    expect((await run()).consolidations).toMatchObject([{ method: "sel", allocations: [
      { orderNumber: 8, amount: "1221.6" }, { orderNumber: 9, amount: "0.01" },
    ] }]);
    for (const fields of [
      { asig: ["8"] }, { prov: "Otro" }, { num: "10" }, { sel: { "order-8": "1221,61", "order-11": "0" } },
      { sel: { "order-8": "1.221,60", "order-9": "0,02" } },
    ]) expect((await run(fields)).conflicts).toHaveLength(1);
  });

  it("mantiene separadas referencias contradictorias y preserva la indicación sin factura", async () => {
    const result = await prepare(make([
      order(10, { factura: reference(30, 30) }), order(11, { factura: reference(30, 30) }),
      order(12, { factura: reference(40, 0, "Sin Factura") }),
    ]));
    expect(result.counts).toMatchObject({ invoices: 2, links: 2, candidateGroups: 2, nonInvoiceReferences: 1 });
    expect(result.ambiguous).toHaveLength(2);
    expect(result.invoices.every((invoice) => invoice.identityKey === null)).toBe(true);
    expect(result.orders[2].sourceData).toMatchObject({ nonInvoiceReference: { num: "Sin Factura", total: "40", importe: "0", cuit: "", ts } });
  });

  it("usa nombres exactos, conserva relaciones pendientes y detecta identificadores contradictorios", async () => {
    const suppliers = [
      { id: "a", code: "catalog-A", name: "Seléne Luz", taxId: "20-12345678-6" },
      { id: "b", code: "legacy-B", name: "Nombre B" },
      { id: "c", code: "other", name: "Nombre B" },
    ];
    const works = [{ id: "work-1", code: "destination", name: "Balcarce 54" },
      { id: "work-2", code: "ceo", name: "Ceo" }];
    const result = await prepare(make([
      order(13, { provId: "legacy-A", proveedor: "Selene", obra: "Balcarce" }),
      order(14, { proveedor: "Nombre B", obra: " bAlcárce   54 " }),
      order(15, { provId: "legacy-B", proveedor: "Selene" }),
      order(16, { proveedor: "  SELENE   LUZ ", obra: " CEO ", obraId: "ceo" }),
    ], { provData: {
      "legacy-A": { nombre: "Selene", cuit: "20123456786" },
      "legacy-B": { nombre: "Selene", cuit: "20123456786" },
    } }), { suppliers, works });
    expect(result.suppliers.map((match) => match.id)).toEqual(["a", null, null, "a"]);
    expect(result.suppliers[0].reason).toBe("CUIT");
    expect(result.works.map((match) => match.id)).toEqual([null, "work-1", null, null]);
  });

  it("conserva lexemas decimales, aplica sólo los ajustes autorizados y bloquea otra pérdida", async () => {
    const input = make([order(1603, { factura: reference(57065.380000000005, 57065.380000000005) }),
      order(17, { factura: reference(17, 1.000000001, "OTRA") }),
      order(18, { factura: reference(17, undefined, "PRECISA") })]);
    const raw = Buffer.from(input.toString().replace('"total":17,"num":"PRECISA"', '"total":9999999999999999.00000001,"num":"PRECISA"'));
    const result = await prepare(raw);
    expect(result.adjustments).toMatchObject([
      { original: "57065.380000000005", persisted: "57065.38", field: "total" },
      { original: "57065.380000000005", persisted: "57065.38", field: "importe" },
    ]);
    expect(result.conflicts).toMatchObject([{ code: "precisión o importe inválido", orderNumber: 17 }]);
    expect(result.invoices.find((invoice) => invoice.number === "PRECISA")?.amount?.toString())
      .toBe("9999999999999999.00000001");
  });

  it("rechaza un esquema inválido, números incoherentes y cambios de bytes desde el dry-run", async () => {
    expect(() => parseFirebaseHistory(Buffer.from("incompleto"))).toThrow(/JSON/);
    expect(() => parseFirebaseHistory(Buffer.from("{}"))).toThrow(/esquema/);
    const source = make([order(20, { numOCPDF: 21 })]);
    expect((await prepare(source)).conflicts).toMatchObject([{ code: "identidad o número original inválido" }]);
    const hash = parseFirebaseHistory(source).sha256;
    expect(() => verifyConfirmation(source, hash)).not.toThrow();
    expect(() => verifyConfirmation(Buffer.concat([source, Buffer.from("\n")]), hash)).toThrow(/difiere/);
  });

  it("admite loopback de pruebas y rechaza parámetros que podrían cambiar el destino", () => {
    expect(assertLocalTestTarget("postgresql://test@localhost:5432/ceo_test?schema=public").database).toBe("ceo_test");
    for (const url of ["postgresql://db.example/ceo_test", "postgresql://localhost/production",
      "postgresql://localhost/testproduction", "postgresql://localhost/ceo_test?host=remoto",
      "postgresql://localhost/ceo_test?schema=another", "https://localhost/ceo_test"])
      expect(() => assertLocalTestTarget(url)).toThrow(/loopback/);
  });

  it("admite la conexión PostgreSQL del workflow API V1", () => {
    expect(assertLocalTestTarget("postgresql://ceo_test@127.0.0.1:5432/ceo_v1_test?connection_limit=3&pool_timeout=2"))
      .toEqual({ host: "127.0.0.1", port: "5432", database: "ceo_v1_test" });
  });

  it.each(["connection_limit", "pool_timeout"])("rechaza valores que no son enteros positivos válidos para %s", (key) => {
    for (const value of ["", "0", "-1", "1.5", "1e2", "0x10", "+1", " 1", "1\n", "NaN", "Infinity", "9007199254740992"]) {
      const url = `postgresql://localhost/ceo_test?schema=public&${key}=${encodeURIComponent(value)}`;
      expect(() => assertLocalTestTarget(url), url).toThrow(/loopback/);
    }
  });
});

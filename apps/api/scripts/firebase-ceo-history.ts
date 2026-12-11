import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { normalizeSearch } from "../src/modules/entity-search";
import { historicalOrderSourceSchema } from "../src/modules/historical-purchase-orders";
import { canonicalTaxId, D, orderNumber } from "../src/modules/shared";

const scope = "firebase-ceo-history";
export const fileSha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const fingerprint = (value: unknown) => fileSha256(Buffer.from(JSON.stringify(value)));
export const firebaseHistoryScope = scope;
const sourceKey = (kind: string, ...parts: string[]) => fingerprint([scope, kind, ...parts]);
const timestamp = z.number().int().refine((value) => Number.isFinite(new Date(value).getTime()));
const moneyText = z.string().regex(/^-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/);
const invoiceReference = z.object({
  num: z.string().refine((number) => normalizeSearch(number).length > 0),
  cuit: z.string(),
  total: moneyText,
  importe: moneyText.optional(),
  ts: timestamp,
});
const orderPayload = historicalOrderSourceSchema.omit({ nonInvoiceReference: true });
const orderSchema = orderPayload.extend({
  id: z.string().min(1),
  obra: z.string(),
  proveedor: z.string(),
  factura: invoiceReference.optional(),
  facturas: z.array(invoiceReference).optional(),
}).strip();
const firebaseSchema = z.object({
  ordenes: z.record(orderSchema).refine((orders) => Object.keys(orders).length > 0),
  conciliaciones: z.record(z.object({
    num: z.string().min(1),
    prov: z.string().min(1),
    total: moneyText,
    sel: z.record(z.string()).refine((selected) => Object.keys(selected).length > 0),
    asig: z.array(z.string().refine((value) => orderNumber.safeParse(value).success)),
    upd: timestamp,
  }).passthrough()).default({}),
  provData: z.record(z.object({ nombre: z.string(), cuit: z.string() })).default({}),
  proveedores: z.array(z.string()).default([]),
  obrasData: z.record(z.object({ nombre: z.string() })).default({}),
  obras: z.array(z.object({ nombre: z.string() })).default([]),
  config: z.object({ nextOCNum: z.number().int().positive().max(2147483647) }),
}).passthrough();

type ReferenceSource = z.infer<typeof invoiceReference>;
type Entity = { id: string; code: string; name: string; taxId?: string | null };
type Match = { id: string | null; reason: string; candidateIds: string[] };
type Catalog = { suppliers: Entity[]; works: Entity[] };
type Issue = { code: string; orderNumber?: number; sourceId?: string; details?: unknown };
type Adjustment = { orderNumber: number; referenceKey: string; field: string; original: string; persisted: string };

function taxId(raw: string) {
  const value = canonicalTaxId(raw);
  if (!/^\d{11}$/.test(value)) return null;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + weight * Number(value[index]), 0);
  return (11 - sum % 11) % 11 === Number(value[10]) ? value : null;
}

function matchEntity(
  catalog: Entity[], code: string | undefined, name: string, sourceTaxId: string | null = null,
  alternateName = "",
): Match {
  const names = [...new Set([normalizeSearch(name), normalizeSearch(alternateName)].filter(Boolean))];
  const byCode = code ? catalog.filter((entry) => entry.code === code) : [];
  const byTaxId = sourceTaxId ? catalog.filter((entry) => taxId(entry.taxId ?? "") === sourceTaxId) : [];
  const nameMatches = names.map((label) => catalog.filter((entry) => normalizeSearch(entry.name) === label));
  const byName = [...new Set(nameMatches.flat())];
  const candidates = [...new Set([...byCode, ...byTaxId, ...byName].map((entry) => entry.id))].sort();
  const selected = byCode[0] ?? byTaxId[0] ?? byName[0];
  const conflict = byCode.length > 1 || byTaxId.length > 1 ||
    nameMatches.some((matches) => matches.length && !matches.some((entry) => entry.id === selected?.id)) ||
    (byCode.length === 1 && byTaxId.length === 1 && byCode[0].id !== byTaxId[0].id) ||
    Boolean(selected && sourceTaxId && taxId(selected.taxId ?? "") && taxId(selected.taxId ?? "") !== sourceTaxId);
  if (conflict || (!byCode.length && !byTaxId.length && byName.length > 1))
    return { id: null, reason: "identificadores contradictorios o ambiguos", candidateIds: candidates };
  if (selected)
    return { id: selected.id, reason: byCode.length ? "código" : byTaxId.length ? "CUIT" : "nombre exacto", candidateIds: candidates };
  return { id: null, reason: names.length || code ? "sin correspondencia" : "sin datos de identidad", candidateIds: [] };
}

export function parseFirebaseHistory(bytes: Buffer) {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      (key, value, context?: { source?: string }) => {
        // Node 24 exposes the exact primitive token, even for values beyond JS precision.
        if (typeof value === "number" && (key === "total" || key === "importe")) {
          if (context?.source === undefined) throw Error("Se requiere Node 24.");
          return context.source;
        }
        return value;
      });
  } catch {
    throw Error("La fuente debe ser JSON UTF-8 válido. Usá Node 24.");
  }
  const result = firebaseSchema.safeParse(raw);
  if (!result.success)
    throw Error("La fuente no cumple el esquema Firebase.", { cause: result.error.issues.map(({ path, code }) => ({ path, code })) });
  return { sha256: fileSha256(bytes), data: result.data };
}

function decimal(text: string) {
  const value = D(text);
  if (!value.isFinite() || value.isNegative() && !value.isZero() ||
      value.decimalPlaces() > 8 || value.gte("10000000000000000"))
    throw Error("Importe incompatible con Decimal(24,8).");
  return value;
}

const approvedPrecision = new Map([
  ["1603:57065.380000000005", "57065.38"],
  ["1640:207960.80000000002", "207960.80"],
  ["1731:44601.450000000004", "44601.45"],
]);

function amount(text: string, number: number, referenceKey: string, field: string, adjustments: Adjustment[]) {
  const persisted = approvedPrecision.get(`${number}:${text}`);
  if (persisted !== undefined) {
    adjustments.push({ orderNumber: number, referenceKey, field, original: text, persisted });
    return decimal(persisted);
  }
  return decimal(text);
}

function argentineAmount(text: string) {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(text))
    throw Error("Importe de conciliación inválido.");
  return decimal(text.replaceAll(".", "").replace(",", "."));
}

function groupBy<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const groupKey = key(item);
    const group = groups.get(groupKey);
    if (group) group.push(item);
    else groups.set(groupKey, [item]);
  }
  return groups;
}

type PreparedOrder = Omit<Prisma.HistoricalPurchaseOrderCreateManyInput, "importedById"> & { id: string };
type Reference = {
  key: string;
  order: PreparedOrder;
  raw: ReferenceSource;
  summary?: ReferenceSource;
  numberKey: string;
  providerKey: string;
  issuerTaxId: string | null;
  total: Prisma.Decimal;
  allocation: Prisma.Decimal | null;
};
type PreparedLink = Omit<Prisma.PurchaseInvoiceLinkCreateManyInput, "allocatedAmount"> & {
  id: string;
  historicalPurchaseOrderId: string;
  allocatedAmount: Prisma.Decimal | null;
};
type PreparedInvoice = Omit<Prisma.PurchaseInvoiceCreateManyInput, "createdById" | "changedById" | "amount"> & {
  id: string;
  amount: Prisma.Decimal;
  links: PreparedLink[];
};
type Consolidation = { method: "sel" | "importe"; invoiceId: string; numberKey: string; total: string; allocations: { orderNumber: number; amount: string | null }[] };
function consistent(refs: Reference[]) {
  const issuers = new Set(refs.flatMap((ref) => ref.issuerTaxId ? [ref.issuerTaxId] : []));
  const suppliers = new Set(refs.flatMap((ref) => ref.order.supplierId ? [ref.order.supplierId] : []));
  return new Set(refs.map((ref) => ref.order.id)).size === refs.length &&
    refs.every((ref) => !ref.raw.cuit.trim() || ref.issuerTaxId) && issuers.size <= 1 && suppliers.size <= 1;
}

export async function prepareFirebaseHistory(
  source: ReturnType<typeof parseFirebaseHistory>, catalog: Catalog, normalizeNumber: (number: string) => Promise<string>,
) {
  const { data, sha256 } = source;
  const conflicts: Issue[] = [];
  const ambiguous: { numberKey: string; orderNumbers: number[]; referenceKeys: string[]; reason: string }[] = [];
  const nonInvoices: { orderNumber: number; referenceKey: string; providerKey: string; source: ReferenceSource }[] = [];
  const adjustments: Adjustment[] = [];
  const consolidations: Consolidation[] = [];
  const orders: PreparedOrder[] = [];
  const references: Reference[] = [];
  const invoices: PreparedInvoice[] = [];
  const suppliers: (Match & { orderNumber: number; name: string; sourceCode?: string })[] = [];
  const works: typeof suppliers = [];
  const orderNumbers = new Set<number>();
  const numberKeys = new Map<string, string>();
  const sourceCounts = {
    orders: Object.keys(data.ordenes).length,
    lines: 0, withoutLines: 0, withoutSupplier: 0, withInvoiceReference: 0,
    withMultipleInvoices: 0, referencesFromArrays: 0, referencesFromSummary: 0,
    emptyOriginalDate: 0, supplierCards: Object.keys(data.provData).length,
    supplierNames: data.proveedores.length, workCards: Object.keys(data.obrasData).length,
    workNames: data.obras.length,
    originalWorkLabels: new Set(Object.values(data.ordenes).map((order) => order.obra).filter(Boolean)).size,
    referencedWorkNames: new Set(Object.values(data.ordenes).map((order) => normalizeSearch(order.obra)).filter(Boolean)).size,
    expensesExcluded: Object.keys(data.gastosExcel ?? {}).length,
    historyExcluded: Object.keys(data.historial ?? {}).length,
    reconciliations: Object.keys(data.conciliaciones).length,
  };
  const distinctNumbers = new Set([
    ...Object.values(data.ordenes).flatMap((order) =>
      order.facturas?.length ? order.facturas.map((ref) => ref.num) : order.factura ? [order.factura.num] : []),
    ...Object.entries(data.conciliaciones).flatMap(([key, entry]) => [key, entry.num]),
  ]);
  for (const number of distinctNumbers) numberKeys.set(number, await normalizeNumber(number));

  for (const [sourceId, row] of Object.entries(data.ordenes).sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const originalNumber = orderNumber.safeParse(row.num);
    if (row.id !== sourceId || !originalNumber.success || originalNumber.data !== row.numOCPDF) {
      conflicts.push({ code: "identidad o número original inválido", sourceId });
      continue;
    }
    const number = originalNumber.data;
    if (orderNumbers.has(number)) conflicts.push({ code: "número duplicado en Firebase", orderNumber: number, sourceId });
    orderNumbers.add(number);

    const supplierCard = row.provId ? data.provData[row.provId] : undefined;
    const workCard = row.obraId ? data.obrasData[row.obraId] : undefined;
    const supplier = matchEntity(catalog.suppliers, row.provId, row.proveedor, taxId(supplierCard?.cuit ?? ""), supplierCard?.nombre);
    const work = normalizeSearch(row.obra) === "ceo"
      ? { id: null, reason: "rótulo Ceo pendiente de clasificación", candidateIds: [] }
      : matchEntity(catalog.works, row.obraId, row.obra, null, workCard?.nombre);
    suppliers.push({ ...supplier, orderNumber: number, name: row.proveedor, sourceCode: row.provId });
    works.push({ ...work, orderNumber: number, name: row.obra, sourceCode: row.obraId });
    const { num, numOCPDF, ts, estado, fecha, fechaEntregaReal, obraId, provId, responsable,
      rubro, comentario, notas, notasInternas, urgente, cargadaHolistor, items } = row;
    const payload = orderPayload.parse({
      num, numOCPDF, ts, estado, fecha, responsable, rubro, comentario, notas,
      ...(fechaEntregaReal !== undefined && { fechaEntregaReal }),
      ...(obraId !== undefined && { obraId }),
      ...(provId !== undefined && { provId }),
      ...(notasInternas !== undefined && { notasInternas }),
      ...(urgente !== undefined && { urgente }),
      ...(cargadaHolistor !== undefined && { cargadaHolistor }),
      ...(items !== undefined && { items }),
    });
    const order: PreparedOrder = {
      id: sourceKey("order", sourceId), sourceId, number, supplierName: row.proveedor, workName: row.obra,
      supplierId: supplier.id, workId: work.id, recordedAt: new Date(ts), sourceData: payload,
    };
    orders.push(order);
    sourceCounts.lines += items?.length ?? 0;
    sourceCounts.withoutLines += Number(!items?.length);
    sourceCounts.withoutSupplier += Number(!row.proveedor.trim());
    sourceCounts.emptyOriginalDate += Number(!fecha);
    const fromArray = Boolean(row.facturas?.length);
    const selected = fromArray ? row.facturas! : row.factura ? [row.factura] : [];
    sourceCounts.withInvoiceReference += Number(selected.length > 0);
    sourceCounts.withMultipleInvoices += Number(selected.length > 1);
    if (fromArray) sourceCounts.referencesFromArrays += selected.length;
    else sourceCounts.referencesFromSummary += selected.length;

    for (const [position, raw] of selected.entries()) {
      const key = sourceKey("reference", sourceId, fromArray ? "facturas" : "factura", String(position));
      const isNonInvoice = normalizeSearch(raw.num) === "sin factura";
      try {
        const total = amount(raw.total, number, key, "total", adjustments);
        const allocation = raw.importe === undefined ? null : amount(raw.importe, number, key, "importe", adjustments);
        const issuerTaxId = taxId(raw.cuit);
        const providerKey = provId ? JSON.stringify(["code", provId]) :
          issuerTaxId ? JSON.stringify(["tax", issuerTaxId]) :
          normalizeSearch(row.proveedor) ? JSON.stringify(["name", normalizeSearch(row.proveedor)]) : key;
        if (isNonInvoice) {
          nonInvoices.push({ orderNumber: number, referenceKey: key, providerKey, source: raw });
          if (historicalOrderSourceSchema.parse(order.sourceData).nonInvoiceReference)
            conflicts.push({ code: "más de una referencia sin factura para la misma OC", orderNumber: number });
          order.sourceData = historicalOrderSourceSchema.parse({ ...payload, nonInvoiceReference: raw });
          continue;
        }
        references.push({ key, order, raw, summary: fromArray ? row.factura : undefined,
          numberKey: numberKeys.get(raw.num)!, providerKey, issuerTaxId, total, allocation });
      } catch {
        conflicts.push({ code: "precisión o importe inválido", orderNumber: number, details: { key, total: raw.total, importe: raw.importe } });
      }
    }
  }

  function addInvoice(refs: Reference[], allocations: (Prisma.Decimal | null)[],
    reconciliation?: { key: string; source: (typeof data.conciliaciones)[string] }, review?: string) {
    const first = refs[0];
    const invoiceId = sourceKey("invoice", ...refs.map((ref) => ref.key).sort());
    const sum = allocations.reduce<Prisma.Decimal>((total, value) => total.add(value ?? 0), D(0));
    if (sum.gt(first.total))
      conflicts.push({ code: "asignación supera el total", orderNumber: first.order.number, details: { invoiceId, sum: sum.toFixed() } });
    if (review) ambiguous.push({ numberKey: first.numberKey, orderNumbers: refs.map((ref) => ref.order.number),
      referenceKeys: refs.map((ref) => ref.key), reason: review });
    const evidence = {
      origin: scope, sha256,
      references: refs.map((ref) => ({
        key: ref.key, orderSourceId: ref.order.sourceId, original: ref.raw,
        ...(ref.summary ? { summary: ref.summary } : {}),
      })),
      ...(reconciliation ? { reconciliation } : {}),
      adjustments: adjustments.filter((entry) => refs.some((ref) => ref.key === entry.referenceKey)),
      review: review ? [review] : [],
    } as Prisma.InputJsonObject;
    const links = refs.map((ref, index) => ({
      id: sourceKey("link", ref.key), invoiceId, purchaseOrderId: null,
      historicalPurchaseOrderId: ref.order.id, allocatedAmount: allocations[index],
    }));
    invoices.push({
      id: invoiceId, number: first.raw.num, numberKey: first.numberKey,
      issuerTaxId: refs.find((ref) => ref.issuerTaxId)?.issuerTaxId ?? null,
      supplierId: refs.find((ref) => ref.order.supplierId)?.order.supplierId ?? null,
      supplierName: first.order.supplierName, amount: first.total,
      currency: null, paymentStatus: null, documentType: null, issuedAt: null,
      legacyOrderId: null, identityKey: null, sourceData: evidence, links,
    });
    if (refs.length > 1 || reconciliation) consolidations.push({
      method: reconciliation ? "sel" : "importe", invoiceId, numberKey: first.numberKey, total: first.total.toFixed(),
      allocations: refs.map((ref, index) => ({ orderNumber: ref.order.number, amount: allocations[index]?.toFixed() ?? null })),
    });
  }

  const recovered = new Set<string>();
  const candidates = groupBy(references, (ref) => JSON.stringify([ref.providerKey, ref.numberKey]));
  const refsByOrder = groupBy(references, (ref) => ref.order.sourceId);
  for (const [key, entry] of Object.entries(data.conciliaciones).sort(([a], [b]) => a.localeCompare(b, "en"))) {
    try {
      const total = decimal(entry.total);
      const selected = Object.entries(entry.sel).sort(([a], [b]) => a.localeCompare(b, "en"));
      const allocations = selected.map(([, value]) => argentineAmount(value));
      const refs = selected.map(([id], index) => {
        const matched = (refsByOrder.get(id) ?? []).filter((ref) =>
          ref.numberKey === numberKeys.get(entry.num) && normalizeSearch(ref.order.supplierName) === normalizeSearch(entry.prov));
        if (matched.length !== 1 || recovered.has(matched[0].key) || !matched[0].total.eq(total) ||
            (matched[0].allocation !== null && !matched[0].allocation.eq(allocations[index]))) throw Error();
        return matched[0];
      });
      const numbers = new Set(entry.asig.map(Number));
      if (numberKeys.get(key) !== numberKeys.get(entry.num) || !consistent(refs) || numbers.size !== refs.length || refs.some((ref) => !numbers.has(ref.order.number)) ||
          !allocations.reduce((sum, value) => sum.add(value), D(0)).eq(total)) throw Error();
      addInvoice(refs, allocations, { key, source: entry });
      refs.forEach((ref) => recovered.add(ref.key));
    } catch {
      conflicts.push({ code: "conciliación incompatible con sus referencias, órdenes o importes", details: { key } });
    }
  }

  for (const group of candidates.values()) {
    const pending = group.filter((ref) => !recovered.has(ref.key));
    const partitions = groupBy(pending, (ref) => ref.total.toFixed());
    const exact = [...partitions.values()].filter((refs) =>
      refs.length > 1 && consistent(refs) && refs.every((ref) => ref.allocation !== null) &&
      refs.reduce((sum, ref) => sum.add(ref.allocation!), D(0)).eq(refs[0].total));
    const consolidated = exact.length === 1 && pending.length === group.length && consistent(group) ? exact[0] : [];
    if (consolidated.length) addInvoice(consolidated, consolidated.map((ref) => ref.allocation));
    for (const ref of pending) {
      if (consolidated.includes(ref)) continue;
      const review = group.length > 1 ? "referencia repetida sin distribución compatible" :
        ref.raw.cuit.trim() && !ref.issuerTaxId ? "CUIT de emisor inválido" : undefined;
      addInvoice([ref], [ref.allocation], undefined, review);
    }
  }

  // The original diagnostic includes the placeholder category among normalized groups.
  const placeholderGroups = groupBy(nonInvoices, (reference) => JSON.stringify([reference.providerKey, normalizeSearch(reference.source.num)]));
  const counts = {
    ...sourceCounts,
    individualReferences: sourceCounts.referencesFromArrays + sourceCounts.referencesFromSummary,
    candidateGroups: candidates.size + placeholderGroups.size,
    repeatedGroups: [...candidates.values(), ...placeholderGroups.values()].filter((group) => group.length > 1).length,
    referencesWithValidTaxId: references.filter((ref) => ref.issuerTaxId).length + nonInvoices.filter((ref) => taxId(ref.source.cuit)).length,
    referencesWithoutTaxId: references.filter((ref) => !ref.raw.cuit.trim()).length + nonInvoices.filter((ref) => !ref.source.cuit.trim()).length,
    invoices: invoices.length, links: references.length,
    ordersWithInvoices: new Set(references.map((ref) => ref.order.id)).size,
    consolidatedInvoices: consolidations.length,
    consolidatedLinks: consolidations.reduce((count, invoice) => count + invoice.allocations.length, 0),
    allocationsFromSel: consolidations.filter((invoice) => invoice.method === "sel").reduce((count, invoice) => count + invoice.allocations.length, 0),
    nonInvoiceReferences: nonInvoices.length,
  };
  return { sha256, orders, invoices, counts, conflicts, ambiguous, nonInvoices, adjustments,
    consolidations, suppliers, works, nextFirebaseNumber: data.config.nextOCNum };
}

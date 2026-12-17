import { z } from "zod";
import type { Tx } from "../src/core/db";
import { firebaseHistoryScope, fingerprint } from "./firebase-ceo-history";

export const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const hashesSchema = z.record(shaSchema);
export const batchSchema = z.object({
  planSha256: shaSchema,
  counts: z.record(z.number()),
  orders: z.array(z.object({ id: z.string(), sourceId: z.string() })),
  invoices: z.array(z.string()),
  links: z.array(z.object({ id: z.string(), invoiceId: z.string(), historicalPurchaseOrderId: z.string() })),
  snapshots: z.object({ orders: hashesSchema, invoices: hashesSchema, links: hashesSchema }).optional(),
  replacedBy: shaSchema.optional(),
});

type Batch = z.infer<typeof batchSchema>;
type Manifest = Pick<Batch, "orders" | "invoices" | "links">;
type Conflict = { code: string; details?: unknown };

export const batchKey = (sha256: string) => fingerprint([firebaseHistoryScope, sha256]);

function rowHashes(rows: { id: string }[]) {
  // Canonicalize field order, including JSONB. JSON serialization preserves Prisma Decimal and Date values.
  return Object.fromEntries(rows.map((row) => {
    const canonical = JSON.stringify(row, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
        : value);
    return [row.id, fingerprint(canonical)];
  }));
}

export async function batchSnapshots(tx: Tx, manifest: Manifest) {
  const [orders, invoices, links] = await Promise.all([
    tx.historicalPurchaseOrder.findMany({ where: { id: { in: manifest.orders.map(({ id }) => id) } }, orderBy: { id: "asc" } }),
    tx.purchaseInvoice.findMany({ where: { id: { in: manifest.invoices } }, orderBy: { id: "asc" } }),
    tx.purchaseInvoiceLink.findMany({ where: { OR: [
      { id: { in: manifest.links.map(({ id }) => id) } },
      { invoiceId: { in: manifest.invoices } },
      { historicalPurchaseOrderId: { in: manifest.orders.map(({ id }) => id) } },
    ] }, orderBy: { id: "asc" } }),
  ]);
  return { orders: rowHashes(orders), invoices: rowHashes(invoices), links: rowHashes(links) };
}

export async function inspectReplacement(tx: Tx, sha256: string) {
  const key = batchKey(sha256);
  const conflicts: Conflict[] = [];
  const record = await tx.idempotencyRecord.findUnique({ where: { key } });
  const parsed = batchSchema.safeParse(record?.response);
  if (!record || record.scope !== firebaseHistoryScope || record.requestHash !== sha256 ||
      !parsed.success || !parsed.data.snapshots || parsed.data.replacedBy) {
    conflicts.push({ code: "lote anterior sin procedencia verificable o ya sustituido" });
    return { key, sha256, conflicts, batch: null };
  }

  const batch = parsed.data;
  const ids = {
    orders: batch.orders.map(({ id }) => id),
    invoices: batch.invoices,
    links: batch.links.map(({ id }) => id),
  };
  const [actual, importAudit, edits, foreignKeys] = await Promise.all([
    batchSnapshots(tx, batch),
    tx.auditLog.findFirst({ where: {
      actorId: record.actorId, action: "IMPORT_FIREBASE_HISTORY", entityType: "HistoricalPurchaseOrder", entityId: key,
      AND: [
        { after: { path: ["sha256"], equals: sha256 } },
        { after: { path: ["planSha256"], equals: batch.planSha256 } },
      ],
    }, select: { id: true } }),
    tx.auditLog.findMany({ where: { OR: [
      { entityType: "PurchaseInvoice", entityId: { in: ids.invoices } },
      { entityType: "HistoricalPurchaseOrder", entityId: { in: ids.orders } },
      { entityType: "PurchaseInvoiceLink", entityId: { in: ids.links } },
    ] }, select: { id: true, action: true, entityId: true }, orderBy: { id: "asc" } }),
    tx.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE contype = 'f'
        AND confrelid IN ('public."HistoricalPurchaseOrder"'::regclass, 'public."PurchaseInvoice"'::regclass,
                          'public."PurchaseInvoiceLink"'::regclass)
        AND NOT (conrelid = 'public."PurchaseInvoiceLink"'::regclass AND confdeltype IN ('a','r')
                 AND conname IN ('PurchaseInvoiceLink_invoiceId_fkey', 'PurchaseInvoiceLink_historicalPurchaseOrderId_fkey'))
      ORDER BY conname
    `,
  ]);
  for (const group of ["orders", "invoices", "links"] as const) {
    const expected = parsed.data.snapshots[group];
    const manifestIds = new Set(ids[group]);
    const changed = [...new Set([...manifestIds, ...Object.keys(expected), ...Object.keys(actual[group])])]
      .filter((id) => !manifestIds.has(id) || !expected[id] || expected[id] !== actual[group][id]).sort();
    if (changed.length) conflicts.push({ code: "filas modificadas, faltantes o con vínculos externos", details: { group, ids: changed } });
  }
  if (!importAudit) conflicts.push({ code: "falta la auditoría de origen del lote anterior" });
  if (edits.length) conflicts.push({ code: "ediciones posteriores registradas en auditoría", details: edits });
  if (foreignKeys.length) conflicts.push({ code: "referencias externas del esquema requieren revisión", details: foreignKeys });
  return { key, sha256, conflicts, batch, ids };
}

export async function retireBatch(tx: Tx, replacement: Awaited<ReturnType<typeof inspectReplacement>>, nextSha256: string) {
  const { batch, ids } = replacement;
  if (!batch || !ids || replacement.conflicts.length) throw Error("El lote anterior no se puede retirar.");
  const links = await tx.purchaseInvoiceLink.deleteMany({ where: { id: { in: ids.links } } });
  const invoices = await tx.purchaseInvoice.deleteMany({ where: { id: { in: ids.invoices } } });
  const orders = await tx.historicalPurchaseOrder.deleteMany({ where: { id: { in: ids.orders } } });
  if (links.count !== ids.links.length || invoices.count !== ids.invoices.length || orders.count !== ids.orders.length)
    throw Error("La cantidad de filas retiradas difiere del lote confirmado.");
  await tx.idempotencyRecord.update({
    where: { key: replacement.key }, data: { response: { ...batch, replacedBy: nextSha256 } },
  });
}

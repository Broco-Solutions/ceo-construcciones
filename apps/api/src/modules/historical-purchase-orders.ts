import { Prisma } from "@prisma/client";
import { z } from "zod";
import { type Actor, requireRoles } from "../core/auth";
import { db } from "../core/db";
import { ApiError } from "../core/errors";
import { normalizeSearch } from "./entity-search";
import { found, id, listed, ok, orderNumber, paging } from "./shared";

export const historicalOrderSourceSchema = z
  .object({
    num: z.string(),
    numOCPDF: z.number(),
    ts: z.number(),
    estado: z.string(),
    fecha: z.string(),
    fechaEntregaReal: z.string().optional(),
    obraId: z.string().optional(),
    provId: z.string().optional(),
    responsable: z.string(),
    rubro: z.string(),
    comentario: z.string(),
    notas: z.string(),
    notasInternas: z.array(z.object({ ts: z.number(), txt: z.string() }).strict()).optional(),
    urgente: z.boolean().optional(),
    cargadaHolistor: z.boolean().optional(),
    nonInvoiceReference: z.object({
      num: z.string(),
      cuit: z.string(),
      total: z.string(),
      importe: z.string().optional(),
      ts: z.number(),
    }).strict().optional(),
    items: z.array(z.object({ desc: z.string(), cant: z.string(), unit: z.string() }).strict()).optional(),
  })
  .strict();

const listFields = {
  id: true,
  number: true,
  supplierName: true,
  workName: true,
  supplierId: true,
  workId: true,
  recordedAt: true,
} satisfies Prisma.HistoricalPurchaseOrderSelect;

type ListRow = Prisma.HistoricalPurchaseOrderGetPayload<{ select: typeof listFields }>;

function listItem({ id, number, supplierName, workName, supplierId, workId, recordedAt }: ListRow) {
  return { id, number, supplierName, workName, supplierId, workId, recordedAt: recordedAt.toISOString() };
}

const nameSearch = z.string().max(200).transform(normalizeSearch);

function nameMatch(column: Prisma.Sql, search: string) {
  const normalized = Prisma.sql`regexp_replace(lower(regexp_replace(normalize(${column}, NFD), ${"[\u0300-\u036f]"}, '', 'g')), '\\s+', ' ', 'g')`;
  return Prisma.sql`position(${search} in ${normalized}) > 0`;
}

async function listHistoricalOrders(request: Request) {
  const query = new URL(request.url).searchParams;
  const p = paging(request);
  const number = query.has("number") ? orderNumber.parse(query.get("number")) : undefined;
  const supplierName = nameSearch.parse(query.get("supplierName") ?? "");
  const workName = nameSearch.parse(query.get("workName") ?? "");

  const filters: Prisma.Sql[] = [];
  if (number !== undefined) filters.push(Prisma.sql`"number" = ${number}`);
  if (query.has("supplierId")) {
    const supplierId = id.parse(query.get("supplierId"));
    filters.push(query.get("includeUnmatchedSupplier") === "true"
      ? Prisma.sql`("supplierId" = ${supplierId} OR "supplierId" IS NULL)`
      : Prisma.sql`"supplierId" = ${supplierId}`);
  }
  if (supplierName) filters.push(nameMatch(Prisma.sql`"supplierName"`, supplierName));
  if (workName) filters.push(nameMatch(Prisma.sql`"workName"`, workName));
  const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, " AND ")}` : Prisma.empty;
  const [rows, [{ total }]] = await db.$transaction([
    db.$queryRaw<ListRow[]>`
      SELECT "id", "number", "supplierName", "workName", "supplierId", "workId", "recordedAt"
      FROM "HistoricalPurchaseOrder" ${where}
      ORDER BY "number" DESC, "id" DESC LIMIT ${p.take} OFFSET ${p.skip}`,
    db.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total FROM "HistoricalPurchaseOrder" ${where}`,
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return listed(rows.map(listItem), Number(total), p);
}

export async function handlerHistoricalPurchaseOrders(
  request: Request,
  actor: Actor,
  segments: string[],
): Promise<Response | null> {
  if (segments[0] !== "historical-purchase-orders" || request.method !== "GET" || segments.length > 2)
    return null;
  requireRoles(actor, "GERENCIA", "COMPRAS", "COMPUTO");
  if (segments.length === 1) return listHistoricalOrders(request);

  const order = found(
    await db.historicalPurchaseOrder.findUnique({
      where: { id: id.parse(segments[1]) },
      select: { ...listFields, sourceId: true, sourceData: true, importedAt: true },
    }),
    "Orden histórica",
  );
  const source = historicalOrderSourceSchema.safeParse(order.sourceData);
  if (!source.success)
    throw new ApiError(500, "INTERNAL_ERROR", "Los datos de origen de la orden histórica no son válidos.");
  const original = source.data;
  return ok({
    ...listItem(order),
    sourceId: order.sourceId,
    originalStatus: original.estado,
    originalDate: original.fecha,
    actualDeliveryDate: original.fechaEntregaReal ?? null,
    responsible: original.responsable,
    category: original.rubro,
    comment: original.comentario,
    notes: original.notas,
    internalNotes: original.notasInternas ?? [],
    lines: original.items ?? [],
    ...(original.nonInvoiceReference && { hasNonInvoiceReference: true }),
    importedAt: order.importedAt.toISOString(),
  });
}

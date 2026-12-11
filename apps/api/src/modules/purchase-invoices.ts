import { Prisma } from "@prisma/client";
import { z } from "zod";
import { audit } from "../core/audit";
import { type Actor, requireRoles } from "../core/auth";
import { db, schemaCapabilities, transaction, type Tx } from "../core/db";
import { ApiError } from "../core/errors";
import { idempotent } from "./inventory";
import { canonicalTaxId, currency, found, id, listed, money, ok, orderNumber, paging, parse, text } from "./shared";

const orderType = z.enum(["OPERATIONAL", "HISTORICAL"]);
const paymentStatus = z.enum(["PENDING", "PAID"]);
const linkInput = z.object({
  orderType,
  orderId: id,
  allocatedAmount: money.nullable(),
}).strict();
const linksInput = z.array(linkInput).max(1000);
const issuerTaxIdInput = z.string().max(32).transform(canonicalTaxId).pipe(z.string().regex(/^\d{11}$/));
const invoiceFields = z.object({
  number: text,
  supplierId: id,
  documentType: z.number().int().min(1).max(2147483647).nullable().optional(),
  issuerTaxId: issuerTaxIdInput.nullable().optional(),
  issuedAt: z.string().date().nullable().optional(),
  amount: money.nullable(),
  currency: currency.nullable(),
}).strict();
export const purchaseInvoiceInput = invoiceFields.extend({ links: linksInput }).superRefine((value, context) => {
  if (value.currency === null && (value.amount !== null || value.links.some((link) => link.allocatedAmount !== null)))
    context.addIssue({ code: "custom", path: ["currency"], message: "Confirmá la moneda del importe informado." });
});
export const purchaseInvoiceUpdateInput = invoiceFields.partial().extend({
  changedAt: z.string().datetime({ offset: true }),
  links: linksInput.optional(),
});
export const purchaseInvoicePaymentInput = z.object({ paymentStatus }).strict();

type LinkInput = z.infer<typeof linkInput>;
type InvoiceFields = z.infer<typeof invoiceFields>;
type Changes = Partial<InvoiceFields> & { links?: LinkInput[] };
const orderFields = { id: true, number: true, workId: true, work: { select: { name: true } } } as const;
const invoiceLinks = {
  include: {
    purchaseOrder: { select: orderFields },
    historicalPurchaseOrder: { select: { id: true, number: true, workId: true, workName: true } },
  },
  orderBy: { id: "asc" },
} satisfies Prisma.PurchaseInvoice$linksArgs;
const invoiceInclude = {
  links: invoiceLinks,
  createdBy: { select: { name: true } },
  changedBy: { select: { name: true } },
} satisfies Prisma.PurchaseInvoiceInclude;
type InvoiceRow = Prisma.PurchaseInvoiceGetPayload<{ include: typeof invoiceInclude }>;

function listItem(invoice: Pick<InvoiceRow, "id" | "number" | "supplierId" | "supplierName" | "amount" | "currency" | "paymentStatus" | "changedAt" | "links">) {
  const links = invoice.links.map((link) => {
    const order = link.purchaseOrder ?? link.historicalPurchaseOrder!;
    return {
      orderType: link.purchaseOrder ? "OPERATIONAL" as const : "HISTORICAL" as const,
      orderId: order.id,
      orderNumber: order.number,
      workId: order.workId,
      workName: link.purchaseOrder ? link.purchaseOrder.work?.name ?? null : link.historicalPurchaseOrder!.workName || null,
      allocatedAmount: link.allocatedAmount?.toFixed() ?? null,
    };
  });
  return {
    id: invoice.id,
    number: invoice.number,
    supplierId: invoice.supplierId,
    supplierName: invoice.supplierName,
    amount: invoice.amount?.toFixed() ?? null,
    currency: invoice.currency,
    paymentStatus: invoice.paymentStatus,
    changedAt: invoice.changedAt.toISOString(),
    orderCount: links.length,
    links,
  };
}

function detail(invoice: InvoiceRow) {
  return {
    ...listItem(invoice),
    documentType: invoice.documentType,
    issuerTaxId: invoice.issuerTaxId,
    issuedAt: invoice.issuedAt?.toISOString().slice(0, 10) ?? null,
    createdAt: invoice.createdAt.toISOString(),
    createdByName: invoice.createdBy.name,
    changedByName: invoice.changedBy.name,
  };
}

export async function normalizeInvoiceNumber(client: Tx, number: string) {
  const [row] = await client.$queryRaw<{ key: string }[]>`SELECT normalize_purchase_invoice_number(${number}) AS key`;
  return row.key;
}

function usePurchaseInvoices(): never {
  throw new ApiError(409, "USE_PURCHASE_INVOICES", "Usá la nueva gestión de facturas para elegir el comprobante y sus asociaciones.");
}

function duplicateInvoice(candidates?: { id: string }[]): never {
  throw new ApiError(409, "INVOICE_MATCH", "Hay comprobantes con una referencia compatible. Revisá las coincidencias y elegí la factura existente.", candidates);
}

async function identityFields(tx: Tx, supplierId: string | null, number: string, documentType: number | null, issuerTaxId: string | null, exceptId?: string) {
  const numberKey = await normalizeInvoiceNumber(tx, number);
  const candidates = await tx.purchaseInvoice.findMany({
    where: {
      numberKey,
      ...(exceptId ? { id: { not: exceptId } } : {}),
      AND: [
        { OR: [...(supplierId ? [{ supplierId }] : []), ...(issuerTaxId ? [{ issuerTaxId }] : [])] },
        ...(documentType === null ? [] : [{ OR: [{ documentType }, { documentType: null }] }]),
      ],
    },
    select: { id: true },
    take: 100,
  });
  if (candidates.length) duplicateInvoice(candidates);
  return { numberKey, identityKey: supplierId ? JSON.stringify([supplierId, numberKey, documentType]) : null };
}

function validateIssuer(supplierTaxId: string | null, issuerTaxId: string | null | undefined) {
  if (!supplierTaxId || !issuerTaxId) return;
  const taxId = canonicalTaxId(supplierTaxId);
  if (taxId === issuerTaxId || !/^\d{11}$/.test(taxId)) return;
  const sum = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((total, weight, index) => total + weight * Number(taxId[index]), 0);
  if ((11 - sum % 11) % 11 === Number(taxId[10]))
    throw new ApiError(422, "INVOICE_SUPPLIER_MISMATCH", "El CUIT del emisor no corresponde al proveedor seleccionado.");
}

function linkKey(link: Pick<LinkInput, "orderType" | "orderId">) {
  return JSON.stringify([link.orderType, link.orderId]);
}

async function validateLinks(tx: Tx, supplierId: string | null, total: Prisma.Decimal | null, links: LinkInput[]) {
  const operational = links.filter((link) => link.orderType === "OPERATIONAL");
  const historical = links.filter((link) => link.orderType === "HISTORICAL");
  if (new Set(links.map(linkKey)).size !== links.length)
    throw new ApiError(422, "DUPLICATE_INVOICE_LINK", "Una orden sólo puede vincularse una vez a la factura.");
  const select = { supplierId: true } as const;
  const [orders, archives] = await Promise.all([
    operational.length ? tx.purchaseOrder.findMany({ where: { id: { in: operational.map((link) => link.orderId) } }, select }) : [],
    historical.length ? tx.historicalPurchaseOrder.findMany({ where: { id: { in: historical.map((link) => link.orderId) } }, select }) : [],
  ]);
  if (orders.length !== operational.length || archives.length !== historical.length)
    throw new ApiError(422, "INVALID_INVOICE_ORDER", "Una de las órdenes seleccionadas no existe.");
  if ([...orders, ...archives].some((order) => order.supplierId !== null && order.supplierId !== supplierId))
    throw new ApiError(422, "INVOICE_SUPPLIER_MISMATCH", "Las órdenes con proveedor vinculado deben corresponder al proveedor de la factura.");
  const allocated = links.reduce((sum, link) => link.allocatedAmount === null ? sum : sum.plus(link.allocatedAmount), new Prisma.Decimal(0));
  if (total !== null && allocated.gt(total))
    throw new ApiError(422, "INVOICE_OVERALLOCATED", "La suma asignada a las órdenes supera el importe total de la factura.");
}

async function orderAudit(tx: Tx, actor: Actor, action: string, orderId: string, after: Prisma.InputJsonValue, before?: Prisma.InputJsonValue) {
  await audit(tx, actor, action, "PurchaseOrder", orderId, after, before);
}

async function reconcileLinks(tx: Tx, actor: Actor, invoiceId: string, before: ReturnType<typeof listItem>["links"], links: LinkInput[]) {
  const oldByOrder = new Map(before.map((link) => [linkKey(link), link]));
  const newByOrder = new Map(links.map((link) => [linkKey(link), link]));
  for (const [key, old] of oldByOrder) {
    if (newByOrder.has(key)) continue;
    await tx.purchaseInvoiceLink.deleteMany({
      where: { invoiceId, ...(old.orderType === "OPERATIONAL" ? { purchaseOrderId: old.orderId } : { historicalPurchaseOrderId: old.orderId }) },
    });
    const { orderType, orderId, allocatedAmount } = old;
    await audit(tx, actor, "INVOICE_UNLINK", "PurchaseInvoice", invoiceId, undefined, { orderType, orderId, allocatedAmount });
    if (orderType === "OPERATIONAL") await orderAudit(tx, actor, "INVOICE_UNLINK", orderId, { invoiceId });
  }
  for (const [key, link] of newByOrder) {
    const old = oldByOrder.get(key);
    const allocatedAmount = link.allocatedAmount === null ? null : new Prisma.Decimal(link.allocatedAmount).toFixed();
    if (old?.allocatedAmount === allocatedAmount) continue;
    const target = link.orderType === "OPERATIONAL" ? { purchaseOrderId: link.orderId } : { historicalPurchaseOrderId: link.orderId };
    if (old) {
      await tx.purchaseInvoiceLink.updateMany({ where: { invoiceId, ...target }, data: { allocatedAmount } });
    } else {
      await tx.purchaseInvoiceLink.create({ data: { invoiceId, ...target, allocatedAmount } });
    }
    const previous = old ? { ...link, allocatedAmount: old.allocatedAmount } : undefined;
    await audit(tx, actor, "INVOICE_LINK", "PurchaseInvoice", invoiceId, { ...link, allocatedAmount }, previous);
    if (!old && link.orderType === "OPERATIONAL")
      await orderAudit(tx, actor, "INVOICE_LINK", link.orderId, { invoiceId });
  }
}

async function readInvoice(tx: Tx, key: string) {
  return found(await tx.purchaseInvoice.findUnique({ where: { id: key }, include: invoiceInclude }), "Factura");
}

async function createInvoice(tx: Tx, actor: Actor, input: z.infer<typeof purchaseInvoiceInput>) {
  const { links, issuedAt, ...fields } = input;
  const supplier = found(await tx.supplier.findUnique({ where: { id: fields.supplierId }, select: { name: true, taxId: true } }), "Proveedor");
  validateIssuer(supplier.taxId, fields.issuerTaxId);
  const identity = await identityFields(tx, fields.supplierId, fields.number, fields.documentType ?? null, fields.issuerTaxId ?? null);
  await validateLinks(tx, fields.supplierId, fields.amount === null ? null : new Prisma.Decimal(fields.amount), links);
  const invoice = await tx.purchaseInvoice.create({
    data: {
      ...fields, ...identity, issuedAt: issuedAt ? new Date(issuedAt) : null,
      supplierName: supplier.name, createdById: actor.id, changedById: actor.id,
    },
  });
  await reconcileLinks(tx, actor, invoice.id, [], links);
  const result = detail(await readInvoice(tx, invoice.id));
  await audit(tx, actor, "CREATE", "PurchaseInvoice", invoice.id, result);
  return result;
}

function nextChangedAt(before: InvoiceRow) {
  return new Date(Math.max(Date.now(), before.changedAt.getTime() + 1));
}

async function updateInvoice(tx: Tx, actor: Actor, before: InvoiceRow, changes: Changes) {
  const { links, issuedAt, supplierId = before.supplierId, number = before.number, documentType = before.documentType, ...fields } = changes;
  const prior = detail(before);
  const numberKey = changes.number === undefined ? before.numberKey : await normalizeInvoiceNumber(tx, number);
  const issuerTaxId = fields.issuerTaxId === undefined ? before.issuerTaxId : fields.issuerTaxId;
  const supplierChanged = supplierId !== before.supplierId;
  const issuerChanged = issuerTaxId !== before.issuerTaxId;
  const supplier = supplierId && (supplierChanged || issuerChanged)
    ? found(await tx.supplier.findUnique({ where: { id: supplierId }, select: { name: true, taxId: true } }), "Proveedor")
    : null;
  if (supplier) validateIssuer(supplier.taxId, issuerTaxId);
  const identity = supplierChanged || numberKey !== before.numberKey || documentType !== before.documentType || issuerChanged
    ? await identityFields(tx, supplierId, number, documentType, issuerTaxId, before.id)
    : {};
  const supplierName = supplierChanged && supplier ? supplier.name : before.supplierName;
  const amount = fields.amount === undefined ? before.amount : fields.amount === null ? null : new Prisma.Decimal(fields.amount);
  const selectedCurrency = fields.currency === undefined ? before.currency : fields.currency;
  const prevAllocations = new Map(prior.links.map((link) => [linkKey(link), link.allocatedAmount]));
  const addsAllocation = links?.some((link) => link.allocatedAmount !== null &&
    prevAllocations.get(linkKey(link)) !== new Prisma.Decimal(link.allocatedAmount).toFixed());
  if (selectedCurrency === null && ((amount !== null && (!before.amount?.eq(amount) || before.currency !== null)) ||
    addsAllocation || (before.currency !== null && (links ?? prior.links).some((link) => link.allocatedAmount !== null))))
    throw new ApiError(422, "INVOICE_CURRENCY_REQUIRED", "Confirmá la moneda del importe informado.");
  await validateLinks(tx, supplierId, amount, links ?? prior.links);
  await tx.purchaseInvoice.update({
    where: { id: before.id },
    data: {
      ...fields, ...identity, number, documentType, supplierId, supplierName,
      ...(issuedAt === undefined ? {} : { issuedAt: issuedAt ? new Date(issuedAt) : null }),
      changedById: actor.id, changedAt: nextChangedAt(before),
    },
  });
  if (links) await reconcileLinks(tx, actor, before.id, prior.links, links);
  const result = detail(await readInvoice(tx, before.id));
  await audit(tx, actor, "UPDATE", "PurchaseInvoice", before.id, result, prior);
  if (Object.keys(changes).some((field) => field !== "links")) {
    for (const link of result.links)
      if (link.orderType === "OPERATIONAL")
        await orderAudit(tx, actor, "INVOICE_INFO", link.orderId, { invoiceId: before.id, invoiceNumber: result.number }, { invoiceNumber: prior.number });
  }
  return result;
}

async function updatePayment(tx: Tx, actor: Actor, before: InvoiceRow, status: z.infer<typeof paymentStatus>) {
  await tx.purchaseInvoice.update({
    where: { id: before.id },
    data: { paymentStatus: status, changedById: actor.id, changedAt: nextChangedAt(before) },
  });
  const result = detail(await readInvoice(tx, before.id));
  const previous = { paymentStatus: before.paymentStatus, changedAt: before.changedAt.toISOString() };
  const current = { paymentStatus: status, changedAt: result.changedAt };
  await audit(tx, actor, "PAYMENT_INFORMATION", "PurchaseInvoice", before.id, current, previous);
  for (const link of result.links)
    if (link.orderType === "OPERATIONAL") await orderAudit(tx, actor, "PAYMENT_INFORMATION", link.orderId, { ...current, invoiceId: before.id }, previous);
  return result;
}

const listFilters = z.object({
  page: z.string().optional(),
  pageSize: z.string().optional(),
  number: text.optional(),
  supplierId: id.optional(),
  supplierName: text.optional(),
  issuerTaxId: issuerTaxIdInput.optional(),
  workId: id.optional(),
  workName: text.optional(),
  orderNumber: orderNumber.optional(),
  orderType: orderType.optional(),
  orderId: id.optional(),
  paymentStatus: paymentStatus.or(z.literal("UNKNOWN")).optional(),
}).strict();

async function listInvoices(request: Request) {
  const p = paging(request);
  const query = listFilters.parse(Object.fromEntries(new URL(request.url).searchParams));
  const substring = (value: string) => ({ contains: value.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const });
  const linkFilter: Prisma.PurchaseInvoiceLinkWhereInput[] = [];
  const order = { id: query.orderId, number: query.orderNumber, workId: query.workId };
  if (query.orderType !== "HISTORICAL")
    linkFilter.push({ purchaseOrder: { is: { ...order, ...(query.workName ? { work: { is: { name: substring(query.workName) } } } : {}) } } });
  if (query.orderType !== "OPERATIONAL")
    linkFilter.push({ historicalPurchaseOrder: { is: { ...order, workName: query.workName ? substring(query.workName) : undefined } } });
  const where: Prisma.PurchaseInvoiceWhereInput = {
    numberKey: query.number ? await normalizeInvoiceNumber(db, query.number) : undefined,
    supplierId: query.supplierId,
    issuerTaxId: query.issuerTaxId,
    supplierName: query.supplierName ? substring(query.supplierName) : undefined,
    paymentStatus: query.paymentStatus === "UNKNOWN" ? null : query.paymentStatus,
    ...(query.orderType || query.orderId || query.orderNumber || query.workId || query.workName ? { links: { some: { OR: linkFilter } } } : {}),
  };
  const [rows, total] = await db.$transaction([
    db.purchaseInvoice.findMany({
      where, include: { links: invoiceLinks }, skip: p.skip, take: p.take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    db.purchaseInvoice.count({ where }),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return listed(rows.map(listItem), total, p);
}

export async function handlerPurchaseInvoices(request: Request, actor: Actor, segments: string[]): Promise<Response | null> {
  const [resource, key, action] = segments;
  if (resource !== "purchase-invoices" || segments.length > 3) return null;
  requireRoles(actor, "GERENCIA", "COMPRAS", "ADMINISTRACION");
  if (!(await schemaCapabilities()).purchaseInvoices)
    throw new ApiError(503, "FEATURE_NOT_ENABLED", "La gestión de facturas requiere la migración autorizada.");
  try {
    if (request.method === "GET" && !action)
      return key ? ok(detail(await readInvoice(db, id.parse(key)))) : listInvoices(request);
    if (request.method === "POST" && !key) {
      requireRoles(actor, "GERENCIA", "COMPRAS");
      const input = await parse(request, purchaseInvoiceInput);
      return ok(await idempotent(actor, "purchase-invoices", request.headers.get("idempotency-key") ?? "", input,
        (tx) => createInvoice(tx, actor, input)), 201);
    }
    if (request.method === "PUT" && key && !action) {
      requireRoles(actor, "GERENCIA", "COMPRAS");
      const { changedAt, ...changes } = await parse(request, purchaseInvoiceUpdateInput);
      return ok(await transaction(async (tx) => {
        const before = await readInvoice(tx, id.parse(key));
        if (before.changedAt.getTime() !== new Date(changedAt).getTime())
          throw new ApiError(409, "INVOICE_CHANGED", "La factura cambió. Volvé a consultarla antes de guardar.");
        return updateInvoice(tx, actor, before, changes);
      }));
    }
    if (request.method === "PUT" && key && action === "payment") {
      const input = await parse(request, purchaseInvoicePaymentInput);
      return ok(await transaction(async (tx) => updatePayment(tx, actor, await readInvoice(tx, id.parse(key)), input.paymentStatus)));
    }
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") duplicateInvoice();
    throw error;
  }
  return null;
}

export const canonicalOrderInvoices = {
  take: 2,
  select: { invoice: { include: { createdBy: { select: { name: true } }, changedBy: { select: { name: true } } } } },
} satisfies Prisma.PurchaseOrder$purchaseInvoiceLinksArgs;

type CanonicalOrder = Prisma.PurchaseOrderGetPayload<{ include: { purchaseInvoiceLinks: typeof canonicalOrderInvoices } }>;

export function canonicalReference(links: CanonicalOrder["purchaseInvoiceLinks"]) {
  const invoice = links.length === 1 ? links[0].invoice : null;
  return {
    invoiceNumber: invoice?.number ?? null,
    invoiceLoadedAt: invoice?.createdAt ?? null,
    invoiceLoadedById: invoice?.createdById ?? null,
    invoiceLoadedByName: invoice?.createdBy.name ?? null,
  };
}

export function canonicalInvoiceInfo(orderId: string, invoice: Pick<InvoiceRow, "amount" | "currency" | "paymentStatus" | "changedAt" | "changedById">) {
  return {
    orderId, amount: invoice.amount?.toFixed() ?? null,
    currency: invoice.currency, paymentStatus: invoice.paymentStatus,
    changedAt: invoice.changedAt, changedById: invoice.changedById,
  };
}

export async function writeIndividualInvoice(
  tx: Tx, actor: Actor, orderId: string,
  change: { invoiceNumber: string; amount?: string; currency?: string } | { paymentStatus: z.infer<typeof paymentStatus> },
) {
  const order = found(await tx.purchaseOrder.findUnique({
    where: { id: orderId },
    select: {
      supplierId: true,
      purchaseInvoiceLinks: { take: 2, select: { invoiceId: true, invoice: { select: { _count: { select: { links: true } } } } } },
    },
  }), "Orden");
  const links = order.purchaseInvoiceLinks;
  if (links.length > 1 || links.some((link) => link.invoice._count.links > 1)) usePurchaseInvoices();
  const before = links.length ? await readInvoice(tx, links[0].invoiceId) : null;
  if ("paymentStatus" in change) {
    if (!before) throw new ApiError(422, "INVOICE_REQUIRED", "Cargá primero la referencia de factura.");
    const updated = await updatePayment(tx, actor, before, change.paymentStatus);
    return canonicalInvoiceInfo(orderId, await readInvoice(tx, updated.id));
  }
  const { invoiceNumber: number, ...fields } = change;
  if (before && before.numberKey !== await normalizeInvoiceNumber(tx, number)) usePurchaseInvoices();
  const result = before
    ? await updateInvoice(tx, actor, before, { number, ...fields })
    : await createInvoice(tx, actor, {
        number, supplierId: order.supplierId, amount: fields.amount ?? null, currency: fields.currency ?? null,
        links: [{ orderType: "OPERATIONAL", orderId, allocatedAmount: null }],
      });
  if (change.amount === undefined)
    await orderAudit(tx, actor, "INVOICE_REFERENCE", orderId, { before: before?.number ?? null, after: number });
  else if (!before)
    await orderAudit(tx, actor, "INVOICE_INFO", orderId, { invoiceNumber: number, invoiceId: result.id });
  return canonicalInvoiceInfo(orderId, await readInvoice(tx, result.id));
}

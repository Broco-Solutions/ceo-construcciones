import { chmod, mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { audit } from "../src/core/audit";
import { db, schemaCapabilities, transaction, type Tx } from "../src/core/db";
import { normalizeSearch } from "../src/modules/entity-search";
import { normalizeInvoiceNumber } from "../src/modules/purchase-invoices";
import { canonicalTaxId } from "../src/modules/shared";
import { fileSha256, firebaseHistoryScope, fingerprint, parseFirebaseHistory, prepareFirebaseHistory } from "./firebase-ceo-history";

const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const emailSchema = z.string().trim().email().transform((email) => email.toLowerCase());
const batchSchema = z.object({
  planSha256: shaSchema,
  counts: z.record(z.number()),
  orders: z.array(z.object({ id: z.string(), sourceId: z.string() })),
  invoices: z.array(z.string()),
  links: z.array(z.object({ id: z.string(), invoiceId: z.string(), historicalPurchaseOrderId: z.string() })),
});

type Confirmation = { actorEmail: string; expectedSha256: string; expectedPlanSha256: string };
type ImportOptions = { confirmation?: Confirmation; externalMax?: number; onPlan?: (plan: Report) => void };
type Source = ReturnType<typeof parseFirebaseHistory>;
type Prepared = Awaited<ReturnType<typeof prepareFirebaseHistory>>;

export function assertLocalTestTarget(value = process.env.DATABASE_URL) {
  let target: URL;
  try {
    target = new URL(value ?? "");
  } catch {
    throw Error("Se requiere DATABASE_URL de PostgreSQL local de pruebas.");
  }
  const allowedParameters = [...target.searchParams].every(([key, val]) => {
    if (key === "schema") return val === "public";
    return (key === "connection_limit" || key === "pool_timeout") &&
      /^[0-9]+$/.test(val) && Number.isSafeInteger(Number(val)) && Number(val) > 0;
  });
  if (!["postgresql:", "postgres:"].includes(target.protocol) ||
      !["localhost", "127.0.0.1"].includes(target.hostname) ||
      !/^\/[a-z0-9]+(?:[_-][a-z0-9]+)*[_-]test$/i.test(target.pathname) ||
      !allowedParameters || target.hash)
    throw Error("Sólo se admite PostgreSQL en loopback, esquema public y base con sufijo _test o -test.");
  return { host: target.hostname, port: target.port || "5432", database: target.pathname.slice(1) };
}

export function verifyConfirmation(bytes: Buffer, expectedSha256: string) {
  if (fileSha256(bytes) !== expectedSha256) throw Error("El hash del archivo difiere del SHA-256 confirmado.");
}

async function numbering(tx: Tx, prepared: Prepared, externalMax?: number) {
  const [operational, historical, [sequence]] = await Promise.all([
    tx.purchaseOrder.aggregate({ _max: { number: true } }),
    tx.historicalPurchaseOrder.aggregate({ _max: { number: true } }),
    tx.$queryRaw<{ last_value: bigint; is_called: boolean; increment_by: bigint; max_value: bigint; cache_size: bigint }[]>`
      SELECT s.last_value, s.is_called, p.increment_by, p.max_value, p.cache_size
      FROM public."PurchaseOrder_number_seq" s
      JOIN pg_catalog.pg_sequences p ON p.schemaname = 'public' AND p.sequencename = 'PurchaseOrder_number_seq'
      WHERE pg_get_serial_sequence('public."PurchaseOrder"', 'number') = 'public."PurchaseOrder_number_seq"'
    `,
  ]);
  if (!sequence || sequence.increment_by !== BigInt(1)) throw Error("La secuencia de OC no usa el incremento esperado.");
  const sourceMax = prepared.orders.reduce((max, order) => Math.max(max, order.number), 0);
  const sequenceNext = Number(sequence.last_value) + Number(sequence.is_called);
  const next = Math.max(sourceMax + 1, (historical._max.number ?? 0) + 1,
    (operational._max.number ?? 0) + 1, prepared.nextFirebaseNumber, sequenceNext, (externalMax ?? 0) + 1);
  return {
    sourceMax, historicalMax: historical._max.number, operationalMax: operational._max.number,
    firebaseNext: prepared.nextFirebaseNumber,
    sequence: { lastValue: Number(sequence.last_value), isCalled: sequence.is_called, next: sequenceNext, cacheSize: Number(sequence.cache_size) },
    externalMax: externalMax ?? null, externalNumbersPendingConfirmation: externalMax === undefined,
    proposedNext: next, sequenceExhausted: BigInt(next) > sequence.max_value,
  };
}

async function inspect(tx: Tx, source: Source, target: ReturnType<typeof assertLocalTestTarget>, externalMax?: number) {
  const [suppliers, works] = await Promise.all([
    tx.supplier.findMany({ select: { id: true, code: true, name: true, taxId: true }, orderBy: { id: "asc" } }),
    tx.work.findMany({ select: { id: true, code: true, name: true }, orderBy: { id: "asc" } }),
  ]);
  const prepared = await prepareFirebaseHistory(source, { suppliers, works }, (number) => normalizeInvoiceNumber(tx, number));
  const { orders, invoices } = prepared;
  const links = invoices.flatMap((invoice) => invoice.links);
  const key = fingerprint([firebaseHistoryScope, source.sha256]);
  const [batch, operational, historical, existingInvoices, existingLinks, numbers] = await Promise.all([
    tx.idempotencyRecord.findUnique({ where: { key } }),
    tx.purchaseOrder.findMany({ where: { number: { in: orders.map((order) => order.number) } }, select: { id: true, number: true } }),
    tx.historicalPurchaseOrder.findMany({
      where: { OR: [
        { id: { in: orders.map((order) => order.id) } },
        { sourceId: { in: orders.map((order) => order.sourceId) } },
        { number: { in: orders.map((order) => order.number) } },
      ] }, select: { id: true, sourceId: true, number: true },
    }),
    tx.purchaseInvoice.findMany({
      where: { OR: [{ id: { in: invoices.map((invoice) => invoice.id) } },
        { numberKey: { in: [...new Set(invoices.map((invoice) => invoice.numberKey))] } }] },
      select: { id: true, numberKey: true, issuerTaxId: true, supplierId: true, supplierName: true },
    }),
    tx.purchaseInvoiceLink.findMany({
      where: { id: { in: links.map((link) => link.id) } },
      select: { id: true, invoiceId: true, historicalPurchaseOrderId: true, purchaseOrderId: true },
    }),
    numbering(tx, prepared, externalMax),
  ]);
  const conflicts = [...prepared.conflicts];
  const manifest = {
    orders: orders.map(({ id, sourceId }) => ({ id, sourceId })),
    invoices: invoices.map((invoice) => invoice.id),
    links: links.map(({ id, invoiceId, historicalPurchaseOrderId }) => ({ id, invoiceId, historicalPurchaseOrderId })),
  };
  const parsedBatch = batchSchema.safeParse(batch?.response);
  const prior = batch && batch.scope === firebaseHistoryScope && batch.requestHash === source.sha256 && parsedBatch.success
    ? parsedBatch.data : null;
  if (batch && !prior) conflicts.push({ code: "registro de idempotencia incompatible" });

  const numberCollisions = [
    ...operational.map((order) => ({ type: "operativa", ...order })),
    ...historical.filter((row) => orders.some((order) => order.number === row.number && order.id !== row.id))
      .map((order) => ({ type: "histórica", ...order })),
  ].sort((a, b) => a.number - b.number || a.type.localeCompare(b.type));
  if (numberCollisions.length) conflicts.push({ code: "colisión de numeración", details: numberCollisions });
  if (numbers.sequenceExhausted) conflicts.push({ code: "numeración propuesta fuera de rango" });

  if (prior) {
    const historicalById = new Map(historical.map((row) => [row.id, row]));
    const invoiceIds = new Set(existingInvoices.map((row) => row.id));
    const linksById = new Map(existingLinks.map((row) => [row.id, row]));
    const missingOrders = prior.orders.filter((row) => historicalById.get(row.id)?.sourceId !== row.sourceId);
    const missingInvoices = prior.invoices.filter((id) => !invoiceIds.has(id));
    const missingLinks = prior.links.filter((link) => {
      const actual = linksById.get(link.id);
      return !actual || actual.invoiceId !== link.invoiceId ||
        actual.historicalPurchaseOrderId !== link.historicalPurchaseOrderId || actual.purchaseOrderId !== null;
    });
    if (fingerprint(manifest) !== fingerprint({ orders: prior.orders, invoices: prior.invoices, links: prior.links }) ||
        missingOrders.length || missingInvoices.length || missingLinks.length)
      conflicts.push({ code: "lote anterior incompleto o con asociaciones modificadas", details: { missingOrders, missingInvoices, missingLinks } });
  } else {
    const invoiceIds = new Set(invoices.map((invoice) => invoice.id));
    const invoiceCollisions = existingInvoices.filter((row) => invoiceIds.has(row.id) || invoices.some((invoice) =>
      row.numberKey === invoice.numberKey && (
        (invoice.issuerTaxId && row.issuerTaxId && canonicalTaxId(row.issuerTaxId) === invoice.issuerTaxId) ||
        (invoice.supplierId && row.supplierId === invoice.supplierId) ||
        (normalizeSearch(invoice.supplierName) && normalizeSearch(row.supplierName) === normalizeSearch(invoice.supplierName))
      )));
    if (historical.length || invoiceCollisions.length || existingLinks.length)
      conflicts.push({ code: "identidad histórica o comprobante de otra procedencia", details: {
        historical: historical.map((row) => row.id).sort(),
        invoices: invoiceCollisions.map((row) => row.id).sort(),
        links: existingLinks.map((row) => row.id).sort(),
      } });
  }

  const planned = { orders: orders.length, invoices: invoices.length, links: links.length };
  const zero = { orders: 0, invoices: 0, links: 0 };
  const report = {
    target, source: firebaseHistoryScope, sha256: source.sha256, counts: prepared.counts,
    toCreate: prior ? zero : planned, previouslyImported: prior ?
      { orders: prior.orders.length, invoices: prior.invoices.length, links: prior.links.length } : zero,
    matches: { suppliers: prepared.suppliers, works: prepared.works },
    consolidations: prepared.consolidations, ambiguous: prepared.ambiguous,
    nonInvoiceReferences: prepared.nonInvoices, precisionAdjustments: prepared.adjustments,
    numberCollisions, conflicts, numbering: numbers,
  };
  return { key, prior, prepared, links, manifest, report: {
    ...report, planSha256: fingerprint({ report, orders, invoices, priorPlan: prior?.planSha256 }),
  } };
}

type Report = Awaited<ReturnType<typeof inspect>>["report"];

export async function runFirebaseHistory(bytes: Buffer, options: ImportOptions = {}) {
  const target = assertLocalTestTarget();
  const { confirmation, externalMax, onPlan } = options;
  if (confirmation) {
    shaSchema.parse(confirmation.expectedPlanSha256);
    verifyConfirmation(bytes, shaSchema.parse(confirmation.expectedSha256));
  }
  const source = parseFirebaseHistory(bytes);
  const capabilities = await schemaCapabilities();
  if (!capabilities.historicalOrders || !capabilities.purchaseInvoices)
    throw Error("La base local requiere las migraciones de histórico y facturas.");

  return transaction(async (tx) => {
    if (confirmation) {
      // A transaction must see the same catalogs and number namespace through all writes.
      await tx.$executeRaw`LOCK TABLE "HistoricalPurchaseOrder", "IdempotencyRecord", "PurchaseInvoice",
        "PurchaseInvoiceLink", "PurchaseOrder", "Supplier", "User", "Work" IN SHARE ROW EXCLUSIVE MODE`;
    } else {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    }
    const result = await inspect(tx, source, target, externalMax);
    const { report } = result;
    onPlan?.(report);
    if (!confirmation) return { status: report.conflicts.length ? "blocked" : "dry-run", report } as const;
    if (confirmation.expectedPlanSha256 !== report.planSha256)
      throw Error("La huella del plan cambió. Generá y revisá un nuevo dry-run.");
    if (report.conflicts.length) throw Error("Hay conflictos bloqueantes en el reporte privado.");
    const [actor, duplicate] = await tx.user.findMany({
      where: { email: { equals: emailSchema.parse(confirmation.actorEmail), mode: "insensitive" } },
      select: { id: true, role: true, active: true }, take: 2,
    });
    if (duplicate || !actor?.active || actor.role !== "GERENCIA") throw Error("La ejecución requiere un usuario activo de Gerencia.");
    if (result.prior) return { status: "already-imported", report } as const;

    const { orders, invoices, counts } = result.prepared;
    await tx.historicalPurchaseOrder.createMany({ data: orders.map((order) => ({ ...order, importedById: actor.id })) });
    await tx.purchaseInvoice.createMany({ data: invoices.map(({ links: _links, ...invoice }) =>
      ({ ...invoice, createdById: actor.id, changedById: actor.id })) });
    await tx.purchaseInvoiceLink.createMany({ data: result.links });
    await tx.idempotencyRecord.create({ data: {
      key: result.key, scope: firebaseHistoryScope, actorId: actor.id, requestHash: source.sha256,
      response: { ...result.manifest, counts, planSha256: report.planSha256 },
    } });
    await audit(tx, actor, "IMPORT_FIREBASE_HISTORY", "HistoricalPurchaseOrder", result.key,
      { sha256: source.sha256, planSha256: report.planSha256, counts, result: "imported" });
    return { status: "imported", report } as const;
  });
}

const repository = resolve(import.meta.dirname, "../../..");
function outsideRepo(path: string) {
  const rel = relative(repository, path);
  if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)))
    throw Error("La fuente y el reporte deben estar fuera del repositorio.");
  return path;
}

async function privateReportDir(requested: string): Promise<string> {
  const path = resolve(requested);
  outsideRepo(path);
  let ancestor = path;
  for (;;) {
    try {
      const real = await realpath(ancestor);
      outsideRepo(resolve(real, relative(ancestor, path)));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      ancestor = dirname(ancestor);
    }
  }
  await mkdir(path, { recursive: true, mode: 0o700 });
  const real = outsideRepo(await realpath(path));
  return mkdtemp(resolve(real, "firebase-ceo-"));
}

function summary(status: string, sha256: string, plan?: Report, error?: string) {
  const lines = [`Resultado: ${status}`, `SHA-256 del archivo: ${sha256}`];
  if (plan) lines.push(
    `SHA-256 del plan: ${plan.planSha256}`,
    `Origen: ${plan.counts.orders} OC, ${plan.counts.lines} renglones, ${plan.counts.individualReferences} referencias`,
    `A crear (OC / comprobantes / vínculos): ${Object.values(plan.toCreate).join(" / ")}`,
    `Lote anterior (OC / comprobantes / vínculos): ${Object.values(plan.previouslyImported).join(" / ")}`,
    `Proveedores vinculados / pendientes (OC): ${plan.matches.suppliers.filter((entry) => entry.id).length} / ${plan.matches.suppliers.filter((entry) => !entry.id).length}`,
    `Obras vinculadas / pendientes (OC): ${plan.matches.works.filter((entry) => entry.id).length} / ${plan.matches.works.filter((entry) => !entry.id).length}`,
    `Consolidadas: ${plan.counts.consolidatedInvoices}, con ${plan.counts.consolidatedLinks} vínculos (${plan.counts.allocationsFromSel} desde sel)`,
    `Referencias en revisión: ${plan.ambiguous.length}. Sin comprobante: ${plan.counts.nonInvoiceReferences}. Ajustes decimales: ${plan.precisionAdjustments.length}`,
    `Colisiones de número: ${plan.numberCollisions.length}. Conflictos bloqueantes: ${plan.conflicts.length}`,
    `Número siguiente propuesto: ${plan.numbering.proposedNext}${plan.numbering.externalNumbersPendingConfirmation ? " (pendiente de validar numeraciones externas)" : ""}`,
  );
  if (error) lines.push(`Detalle: ${error}`);
  return lines.join("\n") + "\n";
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      execute: { type: "boolean" }, "actor-email": { type: "string" },
      "expected-sha256": { type: "string" }, "expected-plan-sha256": { type: "string" },
      "report-dir": { type: "string" }, "external-max": { type: "string" },
    },
  });
  const [file] = positionals;
  const reportDir = values["report-dir"];
  if (positionals.length !== 1 || !file || !reportDir)
    throw Error("Uso: import-firebase-ceo-history.ts archivo.json --report-dir carpeta [--execute --actor-email correo --expected-sha256 hash --expected-plan-sha256 hash] [--external-max número]");
  const actorEmail = values["actor-email"];
  const expectedSha256 = values["expected-sha256"];
  const expectedPlanSha256 = values["expected-plan-sha256"];
  if (values.execute ? !actorEmail || !expectedSha256 || !expectedPlanSha256 : actorEmail || expectedSha256 || expectedPlanSha256)
    throw Error("La confirmación de ejecución requiere los tres argumentos junto con --execute.");
  assertLocalTestTarget();
  const sourceFile = outsideRepo(await realpath(file));
  if (!(await stat(sourceFile)).isFile()) throw Error("La fuente debe ser un archivo regular.");
  const bytes = await readFile(sourceFile);
  const sha256 = fileSha256(bytes);
  const directory = await privateReportDir(reportDir);
  await chmod(directory, 0o700);
  let plan: Report | undefined;
  let status: string;
  let failure: string | undefined;
  let diagnostic: unknown;

  try {
    const result = await runFirebaseHistory(bytes, {
      confirmation: actorEmail && expectedSha256 && expectedPlanSha256 ? { actorEmail, expectedSha256, expectedPlanSha256 } : undefined,
      externalMax: values["external-max"] === undefined ? undefined :
        z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().max(2147483647)).parse(values["external-max"]),
      onPlan: (value) => { plan = value; },
    });
    status = result.status;
  } catch (error) {
    status = "failed";
    if (error instanceof Error && error.constructor === Error) {
      failure = error.message;
      diagnostic = error.cause;
    } else {
      failure = "Error de validación o persistencia. La transacción fue revertida.";
      diagnostic = error instanceof z.ZodError ? error.issues.map(({ path, code }) => ({ path, code })) :
        { code: (error as { code?: string }).code };
    }
  }
  const text = summary(status, sha256, plan, failure);
  await writeFile(resolve(directory, "report.json"), JSON.stringify({
    file: basename(sourceFile), bytes: bytes.length, sha256, status, plan, failure, diagnostic,
  }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await writeFile(resolve(directory, "summary.txt"), text, { mode: 0o600, flag: "wx" });
  // Print aggregates only. Source values, DB IDs and failure diagnostics remain private.
  process.stdout.write(summary(status, sha256, plan) + `Reporte privado: ${directory}\n`);
  if (status === "blocked" || status === "failed") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error && error.constructor === Error && !(error as NodeJS.ErrnoException).code
      ? error.message : "No se pudo ejecutar la herramienta o escribir el reporte privado.");
    process.exitCode = 1;
  }).finally(() => db.$disconnect());
}

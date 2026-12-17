import { chmod, mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { audit } from "../src/core/audit";
import { db, schemaCapabilities, transaction, type Tx } from "../src/core/db";
import { normalizeSearch } from "../src/modules/entity-search";
import { canonicalTaxId } from "../src/modules/shared";
import { fileSha256, firebaseHistoryScope, fingerprint, parseFirebaseHistory, prepareFirebaseHistory } from "./firebase-ceo-history";

import { batchKey, batchSchema, batchSnapshots, inspectReplacement, retireBatch, shaSchema } from "./firebase-ceo-history-replacement";

const emailSchema = z.string().trim().email().transform((email) => email.toLowerCase());
const recoverySchema = z.object({
  targetSha256: shaSchema,
  backupId: z.string().trim().min(1).max(100),
  dumpSha256: shaSchema,
  backupAt: z.string().datetime(),
  restoredAt: z.string().datetime(),
  restoredDatabase: z.string().regex(/^[a-z0-9_-]+[_-]test$/i),
  postgresMajor: z.literal(18),
  verifiedBy: z.string().trim().min(1),
}).strict();

type Confirmation = { actorEmail: string; expectedSha256: string; expectedPlanSha256: string };
type ImportOptions = {
  confirmation?: Confirmation; externalMax?: number; replaceSha256?: string; onPlan?: (plan: Report) => void;
};
type Production = {
  expectedTargetSha256: string;
  authorization?: { lot: string; recovery: z.infer<typeof recoverySchema>; recoverySha256: string };
};
type Target = ReturnType<typeof assertLocalTestTarget> & {
  production?: { systemIdentifier: string; databaseOid: string; targetSha256: string };
};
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

function productionEndpoint(tunnel: boolean): Omit<Target, "production"> {
  let url: URL;
  try { url = new URL(process.env.DATABASE_URL ?? ""); }
  catch { throw Error("Inyectá DATABASE_URL de producción por un canal seguro."); }
  const keys = [...url.searchParams.keys()];
  const allowed = tunnel ? ["schema"] : ["schema", "sslmode", "sslaccept", "sslcert", "sslrootcert"];
  const transport = tunnel
    ? url.hostname === "127.0.0.1" && !!url.port && url.port !== "5432"
    : url.hostname.includes(".") && url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") === "require" && url.searchParams.get("sslaccept") === "strict";
  if (!transport || !["postgresql:", "postgres:"].includes(url.protocol) || !url.username || !url.password ||
      !/^\/[a-z0-9_-]+$/i.test(url.pathname) || /[_-]test$/i.test(url.pathname) || url.hash ||
      keys.length !== new Set(keys).size || keys.some((key) => !allowed.includes(key)) ||
      (url.searchParams.get("schema") ?? "public") !== "public")
    throw Error("Producción requiere TCP directo con TLS estricto o un túnel SSH explícito hacia loopback y esquema public.");
  return { host: url.hostname.toLowerCase(), port: url.port || "5432", database: url.pathname.slice(1) };
}

async function verifyProductionTarget(tx: Tx, endpoint: Omit<Target, "production">, expected: string): Promise<Target> {
  const [server] = await tx.$queryRaw<{ database: string; systemIdentifier: string; databaseOid: string; replica: boolean }[]>`
    SELECT current_database() AS database, s.system_identifier::text AS "systemIdentifier",
           d.oid::text AS "databaseOid", pg_is_in_recovery() AS replica
    FROM pg_catalog.pg_control_system() s
    JOIN pg_catalog.pg_database d ON d.datname = current_database()
  `;
  if (!server || server.replica || server.database !== endpoint.database)
    throw Error("No se pudo verificar la identidad primaria de la base indicada.");
  const { systemIdentifier, databaseOid } = server;
  const targetSha256 = fingerprint([endpoint.database, systemIdentifier, databaseOid]);
  if (targetSha256 !== expected) throw Error("La identidad de la base difiere del destino confirmado.");
  return { ...endpoint, production: { systemIdentifier, databaseOid, targetSha256 } };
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

async function inspect(tx: Tx, source: Source, target: Target, externalMax?: number, replaceSha256?: string) {
  const [suppliers, works] = await Promise.all([
    tx.supplier.findMany({ select: { id: true, code: true, name: true, taxId: true }, orderBy: { id: "asc" } }),
    tx.work.findMany({ select: { id: true, code: true, name: true }, orderBy: { id: "asc" } }),
  ]);
  const prepared = await prepareFirebaseHistory(source, { suppliers, works }, async (numbers) => {
    // Keep PostgreSQL normalization and avoid a network round trip per reference.
    const rows = await tx.$queryRaw<{ number: string; key: string }[]>`
      SELECT number, public.normalize_purchase_invoice_number(number) AS key
      FROM pg_catalog.jsonb_array_elements_text(${JSON.stringify(numbers)}::jsonb) AS refs(number)
    `;
    return new Map(rows.map(({ number, key }) => [number, key]));
  });
  const { orders, invoices } = prepared;
  const links = invoices.flatMap((invoice) => invoice.links);
  const key = batchKey(source.sha256);
  const [batch, operational, historical, existingInvoices, existingLinks, numbers, existing, replacement] = await Promise.all([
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
    Promise.all([
      tx.purchaseOrder.count(), tx.historicalPurchaseOrder.count(), tx.purchaseInvoice.count(), tx.purchaseInvoiceLink.count(),
    ]).then(([operationalOrders, historicalOrders, invoices, links]) => ({
      operationalOrders, historicalOrders, invoices, links, suppliers: suppliers.length, works: works.length,
    })),
    replaceSha256 ? inspectReplacement(tx, replaceSha256) : undefined,
  ]);
  const conflicts = [...prepared.conflicts, ...(replacement?.conflicts ?? [])];
  if (replaceSha256 && !orders.length) conflicts.push({ code: "la fuente de reemplazo no contiene OC válidas" });
  const removable = replacement?.conflicts.length === 0 ? replacement.ids : undefined;
  const retiringOrders = new Set(removable?.orders);
  const retiringInvoices = new Set(removable?.invoices);
  const retiringLinks = new Set(removable?.links);
  const remainingHistorical = historical.filter(({ id }) => !retiringOrders.has(id));
  const remainingInvoices = existingInvoices.filter(({ id }) => !retiringInvoices.has(id));
  const remainingLinks = existingLinks.filter(({ id }) => !retiringLinks.has(id));
  const manifest = {
    orders: orders.map(({ id, sourceId }) => ({ id, sourceId })),
    invoices: invoices.map((invoice) => invoice.id),
    links: links.map(({ id, invoiceId, historicalPurchaseOrderId }) => ({ id, invoiceId, historicalPurchaseOrderId })),
  };
  const parsedBatch = batchSchema.safeParse(batch?.response);
  const prior = batch && batch.scope === firebaseHistoryScope && batch.requestHash === source.sha256 && parsedBatch.success
    ? parsedBatch.data : null;
  if (batch && !prior) conflicts.push({ code: "registro de idempotencia incompatible" });
  if (prior?.replacedBy) conflicts.push({ code: "la fuente corresponde a un lote ya sustituido" });
  if (replaceSha256 && batch) conflicts.push({ code: "la fuente nueva ya registró un lote en este destino" });
  if (replaceSha256 === source.sha256) conflicts.push({ code: "la fuente nueva debe diferir de la anterior" });

  const numberCollisions = [
    ...operational.map((order) => ({ type: "operativa", ...order })),
    ...remainingHistorical.filter((row) => orders.some((order) => order.number === row.number && order.id !== row.id))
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
    const invoiceCollisions = remainingInvoices.filter((row) => invoiceIds.has(row.id) || invoices.some((invoice) =>
      row.numberKey === invoice.numberKey && (
        (invoice.issuerTaxId && row.issuerTaxId && canonicalTaxId(row.issuerTaxId) === invoice.issuerTaxId) ||
        (invoice.supplierId && row.supplierId === invoice.supplierId) ||
        (normalizeSearch(invoice.supplierName) && normalizeSearch(row.supplierName) === normalizeSearch(invoice.supplierName))
      )));
    if (remainingHistorical.length || invoiceCollisions.length || remainingLinks.length)
      conflicts.push({ code: "identidad histórica o comprobante de otra procedencia", details: {
        historical: remainingHistorical.map((row) => row.id).sort(),
        invoices: invoiceCollisions.map((row) => row.id).sort(),
        links: remainingLinks.map((row) => row.id).sort(),
      } });
  }

  const planned = { orders: orders.length, invoices: invoices.length, links: links.length };
  const zero = { orders: 0, invoices: 0, links: 0 };
  const report = {
    target, source: firebaseHistoryScope, sha256: source.sha256, lot: key, counts: prepared.counts, existing,
    replacement: replacement ? { sha256: replacement.sha256, lot: replacement.key, toRetire: removable ? {
      orders: removable.orders.length, invoices: removable.invoices.length, links: removable.links.length,
    } : zero } : null,
    toCreate: prior ? zero : planned, previouslyImported: prior ?
      { orders: prior.orders.length, invoices: prior.invoices.length, links: prior.links.length } : zero,
    matches: { suppliers: prepared.suppliers, works: prepared.works },
    consolidations: prepared.consolidations, ambiguous: prepared.ambiguous,
    nonInvoiceReferences: prepared.nonInvoices, precisionAdjustments: prepared.adjustments,
    numberCollisions, conflicts, numbering: numbers,
  };
  return { key, prior, prepared, links, manifest, replacement, report: {
    ...report, planSha256: fingerprint({ report, orders, invoices, priorPlan: prior?.planSha256, retiringBatch: replacement?.batch }),
  } };
}

type Report = Awaited<ReturnType<typeof inspect>>["report"];

export async function runFirebaseHistory(bytes: Buffer, options: ImportOptions = {}) {
  return runImport(bytes, options, assertLocalTestTarget());
}

async function runImport(bytes: Buffer, options: ImportOptions, endpoint: Omit<Target, "production">, production?: Production) {
  const { confirmation, externalMax, replaceSha256, onPlan } = options;
  if (replaceSha256 !== undefined) shaSchema.parse(replaceSha256);
  if (production && confirmation && !production.authorization) throw Error("Falta la autorización operativa.");
  if (confirmation) {
    shaSchema.parse(confirmation.expectedPlanSha256);
    verifyConfirmation(bytes, shaSchema.parse(confirmation.expectedSha256));
  }
  const source = parseFirebaseHistory(bytes);
  const capabilities = await schemaCapabilities(true);
  if (!capabilities.historicalOrders || !capabilities.purchaseInvoices)
    throw Error("La base requiere las migraciones de histórico y facturas.");

  if (production && confirmation) {
    await transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await verifyProductionTarget(tx, endpoint, production.expectedTargetSha256);
    });
  }
  return transaction(async (tx) => {
    if (confirmation) {
      // A transaction must see the same catalogs and number namespace through all writes.
      await tx.$executeRaw`LOCK TABLE "HistoricalPurchaseOrder", "IdempotencyRecord", "PurchaseInvoice",
        "PurchaseInvoiceLink", "PurchaseOrder", "Supplier", "User", "Work" IN SHARE ROW EXCLUSIVE MODE`;
    } else {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    }
    const target = production ? await verifyProductionTarget(tx, endpoint, production.expectedTargetSha256) : endpoint;
    const result = await inspect(tx, source, target, externalMax, replaceSha256);
    const { report } = result;
    onPlan?.(report);
    if (!confirmation) return { status: report.conflicts.length ? "blocked" : "dry-run", report } as const;
    const authorization = production?.authorization;
    if (authorization && authorization.lot !== report.lot) throw Error("El lote difiere del lote confirmado.");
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
    if (result.replacement) await retireBatch(tx, result.replacement, source.sha256);
    await tx.historicalPurchaseOrder.createMany({ data: orders.map((order) => ({ ...order, importedById: actor.id })) });
    await tx.purchaseInvoice.createMany({ data: invoices.map(({ links: _links, ...invoice }) =>
      ({ ...invoice, createdById: actor.id, changedById: actor.id })) });
    await tx.purchaseInvoiceLink.createMany({ data: result.links });
    await tx.idempotencyRecord.create({ data: {
      key: result.key, scope: firebaseHistoryScope, actorId: actor.id, requestHash: source.sha256,
      response: { ...result.manifest, counts, planSha256: report.planSha256,
        snapshots: await batchSnapshots(tx, result.manifest) },
    } });
    await audit(tx, actor, "IMPORT_FIREBASE_HISTORY", "HistoricalPurchaseOrder", result.key,
      { sha256: source.sha256, planSha256: report.planSha256, counts, result: "imported",
        ...(result.replacement ? { replaced: result.replacement.sha256, retired: report.replacement?.toRetire } : {}),
        ...(authorization ? { targetSha256: production?.expectedTargetSha256, backupId: authorization.recovery.backupId,
          dumpSha256: authorization.recovery.dumpSha256, recoverySha256: authorization.recoverySha256 } : {}),
      });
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
    `Lote: ${plan.lot}`,
    `SHA-256 del plan: ${plan.planSha256}`,
    `Origen: ${plan.counts.orders} OC, ${plan.counts.lines} renglones, ${plan.counts.individualReferences} referencias`,
    `A crear (OC / comprobantes / vínculos): ${Object.values(plan.toCreate).join(" / ")}`,
    `Existentes (OC operativas / OC históricas / comprobantes / vínculos / proveedores / obras): ${Object.values(plan.existing).join(" / ")}`,
    ...(plan.replacement ? [`A retirar (OC / comprobantes / vínculos): ${Object.values(plan.replacement.toRetire).join(" / ")}`] : []),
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

async function readPrivate(file: string, restricted: boolean) {
  const path = outsideRepo(await realpath(file));
  const info = await stat(path);
  if (!info.isFile() || (restricted && (info.mode & 0o077)))
    throw Error("Se requiere un archivo regular privado, fuera del repositorio.");
  return { path, bytes: await readFile(path) };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      execute: { type: "boolean" }, "actor-email": { type: "string" },
      "expected-sha256": { type: "string" }, "expected-plan-sha256": { type: "string" },
      "report-dir": { type: "string" }, "external-max": { type: "string" },
      "replace-sha256": { type: "string" },
      "production-dry-run": { type: "boolean" }, "production-execute": { type: "boolean" },
      "production-tunnel": { type: "boolean" }, "production-target-sha256": { type: "string" },
      "confirm-lot": { type: "string" }, "recovery-report": { type: "string" }, "recovery-sha256": { type: "string" },
    },
  });
  const [file] = positionals;
  const reportDir = values["report-dir"];
  if (positionals.length !== 1 || !file || !reportDir)
    throw Error("Uso: import-firebase-ceo-history.ts archivo.json --report-dir carpeta. Consultá docs/OPERACION-BACKEND.md para los modos de ejecución.");
  const { execute, "production-dry-run": productionDry, "production-execute": productionExecute } = values;
  const actorEmail = values["actor-email"];
  const expectedSha256 = values["expected-sha256"];
  const expectedPlanSha256 = values["expected-plan-sha256"];
  const productionMode = productionDry || productionExecute;
  const writing = execute || productionExecute;
  const productionTarget = values["production-target-sha256"];
  const confirmLot = values["confirm-lot"];
  const recoveryReport = values["recovery-report"];
  const recoverySha256 = values["recovery-sha256"];
  if (Number(!!execute) + Number(!!productionDry) + Number(!!productionExecute) > 1 ||
      (writing ? !actorEmail || !expectedSha256 || !expectedPlanSha256 : !!actorEmail || !!expectedPlanSha256) ||
      (productionMode ? !productionTarget || !expectedSha256 : !!productionTarget || !!values["production-tunnel"]) ||
      (productionExecute ? !confirmLot || !recoveryReport || !recoverySha256 : !!confirmLot || !!recoveryReport || !!recoverySha256) ||
      (!productionMode && !execute && expectedSha256))
    throw Error("Argumentos de modo o confirmación incompletos o incompatibles. Consultá docs/OPERACION-BACKEND.md.");

  const endpoint = productionMode ? productionEndpoint(!!values["production-tunnel"]) : assertLocalTestTarget();
  const { path: sourceFile, bytes } = await readPrivate(file, !!productionMode);
  const sha256 = fileSha256(bytes);
  let production: Production | undefined;
  if (productionMode) {
    production = { expectedTargetSha256: shaSchema.parse(productionTarget) };
    verifyConfirmation(bytes, shaSchema.parse(expectedSha256));
    if (productionExecute) {
      const { bytes: evidence } = await readPrivate(recoveryReport!, true);
      if (fileSha256(evidence) !== shaSchema.parse(recoverySha256))
        throw Error("La huella de la evidencia de recuperación difiere del SHA-256 confirmado.");
      const recovery = recoverySchema.parse(JSON.parse(evidence.toString("utf8")));
      if (recovery.targetSha256 !== production.expectedTargetSha256 ||
          Date.parse(recovery.backupAt) > Date.parse(recovery.restoredAt) || Date.parse(recovery.restoredAt) > Date.now())
        throw Error("La evidencia de recuperación no corresponde al destino o sus fechas son inválidas.");
      production.authorization = { lot: shaSchema.parse(confirmLot), recovery, recoverySha256: recoverySha256! };
    }
  }
  const directory = await privateReportDir(reportDir);
  await chmod(directory, 0o700);
  let plan: Report | undefined;
  let status: string;
  let failure: string | undefined;
  let diagnostic: unknown;

  try {
    const result = await runImport(bytes, {
      confirmation: actorEmail && expectedSha256 && expectedPlanSha256 ? { actorEmail, expectedSha256, expectedPlanSha256 } : undefined,
      externalMax: values["external-max"] === undefined ? undefined :
        z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().max(2147483647)).parse(values["external-max"]),
      replaceSha256: values["replace-sha256"],
      onPlan: (value) => { plan = value; },
    }, endpoint, production);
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

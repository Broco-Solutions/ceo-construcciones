BEGIN;

-- CreateTable
CREATE TABLE "PurchaseInvoice" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "numberKey" TEXT NOT NULL,
    "documentType" INTEGER,
    "issuerTaxId" TEXT,
    "issuedAt" DATE,
    "supplierId" TEXT,
    "supplierName" TEXT NOT NULL,
    "amount" DECIMAL(24,8),
    "currency" VARCHAR(3),
    "paymentStatus" TEXT,
    "identityKey" TEXT,
    "legacyOrderId" TEXT,
    "sourceData" JSONB,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changedById" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseInvoiceLink" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "purchaseOrderId" TEXT,
    "historicalPurchaseOrderId" TEXT,
    "allocatedAmount" DECIMAL(24,8),

    CONSTRAINT "PurchaseInvoiceLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoice_identityKey_key" ON "PurchaseInvoice"("identityKey");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoice_legacyOrderId_key" ON "PurchaseInvoice"("legacyOrderId");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_supplierId_numberKey_idx" ON "PurchaseInvoice"("supplierId", "numberKey");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_issuerTaxId_numberKey_idx" ON "PurchaseInvoice"("issuerTaxId", "numberKey");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_paymentStatus_idx" ON "PurchaseInvoice"("paymentStatus");

-- CreateIndex
CREATE INDEX "PurchaseInvoice_createdAt_idx" ON "PurchaseInvoice"("createdAt");

-- CreateIndex
CREATE INDEX "PurchaseInvoiceLink_purchaseOrderId_idx" ON "PurchaseInvoiceLink"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "PurchaseInvoiceLink_historicalPurchaseOrderId_idx" ON "PurchaseInvoiceLink"("historicalPurchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoiceLink_invoiceId_purchaseOrderId_key" ON "PurchaseInvoiceLink"("invoiceId", "purchaseOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseInvoiceLink_invoiceId_historicalPurchaseOrderId_key" ON "PurchaseInvoiceLink"("invoiceId", "historicalPurchaseOrderId");

-- AddForeignKey
ALTER TABLE "PurchaseInvoice" ADD CONSTRAINT "PurchaseInvoice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseInvoice" ADD CONSTRAINT "PurchaseInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseInvoice" ADD CONSTRAINT "PurchaseInvoice_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseInvoiceLink" ADD CONSTRAINT "PurchaseInvoiceLink_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "PurchaseInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseInvoiceLink" ADD CONSTRAINT "PurchaseInvoiceLink_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseInvoiceLink" ADD CONSTRAINT "PurchaseInvoiceLink_historicalPurchaseOrderId_fkey" FOREIGN KEY ("historicalPurchaseOrderId") REFERENCES "HistoricalPurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "PurchaseInvoice"
  ADD CONSTRAINT "PurchaseInvoice_amount_check" CHECK ("amount" >= 0 AND "amount" != 'NaN'::numeric),
  ADD CONSTRAINT "PurchaseInvoice_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "PurchaseInvoice_payment_check" CHECK ("paymentStatus" IN ('PENDING', 'PAID'));

ALTER TABLE "PurchaseInvoiceLink"
  ADD CONSTRAINT "PurchaseInvoiceLink_order_check" CHECK (num_nonnulls("purchaseOrderId", "historicalPurchaseOrderId") = 1),
  ADD CONSTRAINT "PurchaseInvoiceLink_amount_check" CHECK ("allocatedAmount" >= 0 AND "allocatedAmount" != 'NaN'::numeric);

-- The API uses this same function for writes and exact searches.
CREATE FUNCTION normalize_purchase_invoice_number(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  WITH cleaned AS (
    SELECT upper(btrim(regexp_replace(
      translate(value, U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF', repeat(' ', 19)),
      '[[:space:]]+', ' ', 'g'
    ))) AS key
  )
  SELECT CASE WHEN key ~ '^[0-9]+ *- *[0-9]+$'
    THEN coalesce(nullif(ltrim(btrim(split_part(key, '-', 1)), '0'), ''), '0')
      || '-' || coalesce(nullif(ltrim(btrim(split_part(key, '-', 2)), '0'), ''), '0')
    ELSE key END
  FROM cleaned
$$;

-- Preserve each origin independently, including repeated provider/number pairs.
-- An invalid legacy amount, currency or state survives verbatim in sourceData.
INSERT INTO "PurchaseInvoice" (
  "id", "number", "numberKey", "supplierId", "supplierName", "amount", "currency",
  "paymentStatus", "legacyOrderId", "sourceData", "createdById", "createdAt",
  "changedById", "changedAt"
)
SELECT 'legacy_invoice_' || po."id", po."invoiceNumber",
  normalize_purchase_invoice_number(po."invoiceNumber"), po."supplierId", supplier."name",
  CASE WHEN info."amount" >= 0 AND info."amount" != 'NaN'::numeric THEN info."amount" END,
  CASE WHEN info."currency" ~ '^[A-Z]{3}$' THEN info."currency" END,
  CASE WHEN info."paymentStatus" IN ('PENDING', 'PAID') THEN info."paymentStatus" END,
  po."id", jsonb_build_object(
    'origin', 'PurchaseOrder', 'migratedAt', CURRENT_TIMESTAMP,
    'invoiceNumber', po."invoiceNumber", 'invoiceLoadedAt', po."invoiceLoadedAt",
    'invoiceLoadedById', po."invoiceLoadedById", 'invoiceInfo', to_jsonb(info)
  ),
  po."invoiceLoadedById", po."invoiceLoadedAt",
  coalesce(info."changedById", po."invoiceLoadedById"),
  coalesce(info."changedAt", po."invoiceLoadedAt")
FROM "PurchaseOrder" po
JOIN "Supplier" supplier ON supplier."id" = po."supplierId"
LEFT JOIN "OrderInvoiceInfo" info ON info."orderId" = po."id"
WHERE po."invoiceNumber" IS NOT NULL;

INSERT INTO "PurchaseInvoiceLink" ("id", "invoiceId", "purchaseOrderId")
SELECT 'legacy_invoice_link_' || "legacyOrderId", "id", "legacyOrderId"
FROM "PurchaseInvoice" WHERE "legacyOrderId" IS NOT NULL;

COMMIT;

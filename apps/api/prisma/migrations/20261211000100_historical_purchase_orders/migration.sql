-- CreateTable
CREATE TABLE "HistoricalPurchaseOrder" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "supplierName" TEXT NOT NULL,
    "workName" TEXT NOT NULL,
    "supplierId" TEXT,
    "workId" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "sourceData" JSONB NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" TEXT NOT NULL,

    CONSTRAINT "HistoricalPurchaseOrder_number_positive" CHECK ("number" > 0),
    CONSTRAINT "HistoricalPurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalPurchaseOrder_sourceId_key" ON "HistoricalPurchaseOrder"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalPurchaseOrder_number_key" ON "HistoricalPurchaseOrder"("number");

-- CreateIndex
CREATE INDEX "HistoricalPurchaseOrder_supplierId_idx" ON "HistoricalPurchaseOrder"("supplierId");

-- CreateIndex
CREATE INDEX "HistoricalPurchaseOrder_workId_idx" ON "HistoricalPurchaseOrder"("workId");

-- CreateIndex
CREATE INDEX "HistoricalPurchaseOrder_recordedAt_idx" ON "HistoricalPurchaseOrder"("recordedAt");

-- AddForeignKey
ALTER TABLE "HistoricalPurchaseOrder" ADD CONSTRAINT "HistoricalPurchaseOrder_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HistoricalPurchaseOrder" ADD CONSTRAINT "HistoricalPurchaseOrder_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HistoricalPurchaseOrder" ADD CONSTRAINT "HistoricalPurchaseOrder_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


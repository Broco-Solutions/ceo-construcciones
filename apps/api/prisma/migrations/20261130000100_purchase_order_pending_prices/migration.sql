ALTER TABLE "PurchaseOrderLine"
  ALTER COLUMN "unitPrice" DROP NOT NULL,
  ADD COLUMN "priceEstimated" BOOLEAN,
  ADD COLUMN "confirmedUnitPrice" DECIMAL(24,8);

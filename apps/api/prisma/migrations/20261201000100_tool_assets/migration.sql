BEGIN;

CREATE TYPE "ToolCondition" AS ENUM ('BUENA', 'MALA');

CREATE TABLE "ToolAsset" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brandModel" TEXT,
    "serialNumber" TEXT,
    "locationId" TEXT NOT NULL,
    "custodian" TEXT,
    "condition" "ToolCondition" NOT NULL,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ToolAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ToolAsset_code_key" ON "ToolAsset"("code");
CREATE INDEX "ToolAsset_locationId_idx" ON "ToolAsset"("locationId");

ALTER TABLE "ToolAsset" ADD CONSTRAINT "ToolAsset_locationId_fkey"
    FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "CodeCounter" ("entity", "lastValue") VALUES ('tools', 0);

COMMIT;

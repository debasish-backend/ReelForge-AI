CREATE TABLE "ReelBatch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "profile" TEXT NOT NULL DEFAULT 'preview',
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "ReelBatch_updatedAt_idx" ON "ReelBatch"("updatedAt");

CREATE TABLE "BatchItem" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "batchId" TEXT NOT NULL,
  "rowNumber" INTEGER NOT NULL,
  "reelId" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "queuedFingerprint" TEXT,
  "inputData" TEXT NOT NULL,
  "planData" TEXT,
  "errors" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'READY',
  "projectId" TEXT,
  "projectVersionId" TEXT,
  "renderJobId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "BatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReelBatch" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BatchItem_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "BatchItem_reelId_key" ON "BatchItem"("reelId");
CREATE UNIQUE INDEX "BatchItem_queuedFingerprint_key" ON "BatchItem"("queuedFingerprint");
CREATE UNIQUE INDEX "BatchItem_renderJobId_key" ON "BatchItem"("renderJobId");
CREATE UNIQUE INDEX "BatchItem_batchId_rowNumber_key" ON "BatchItem"("batchId", "rowNumber");
CREATE INDEX "BatchItem_batchId_status_rowNumber_idx" ON "BatchItem"("batchId", "status", "rowNumber");
CREATE INDEX "BatchItem_fingerprint_idx" ON "BatchItem"("fingerprint");

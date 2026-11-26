CREATE TABLE "RenderJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectVersionId" TEXT,
    "projectName" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "profile" TEXT NOT NULL,
    "manifestSnapshot" TEXT NOT NULL,
    "resolvedAssetsSnapshot" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "progress" REAL NOT NULL DEFAULT 0,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "workerSlot" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    CONSTRAINT "RenderJob_projectVersionId_fkey" FOREIGN KEY ("projectVersionId") REFERENCES "ProjectVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "RenderJob_workerSlot_key" ON "RenderJob"("workerSlot");
CREATE INDEX "RenderJob_status_createdAt_idx" ON "RenderJob"("status", "createdAt");

CREATE TABLE "RenderAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "renderJobId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARING',
    "progress" REAL NOT NULL DEFAULT 0,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" DATETIME,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    CONSTRAINT "RenderAttempt_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "RenderAttempt_renderJobId_number_key" ON "RenderAttempt"("renderJobId", "number");
CREATE INDEX "RenderAttempt_renderJobId_startedAt_idx" ON "RenderAttempt"("renderJobId", "startedAt");

CREATE TABLE "Export" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "renderJobId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "metadata" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Export_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Export_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "RenderAttempt" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Export_renderJobId_key" ON "Export"("renderJobId");
CREATE UNIQUE INDEX "Export_attemptId_key" ON "Export"("attemptId");
CREATE UNIQUE INDEX "Export_relativePath_key" ON "Export"("relativePath");
CREATE INDEX "Export_createdAt_idx" ON "Export"("createdAt");

CREATE TABLE "RenderJobAsset" (
    "renderJobId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    PRIMARY KEY ("renderJobId", "assetId"),
    CONSTRAINT "RenderJobAsset_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RenderJobAsset_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "RenderJobAsset_assetId_idx" ON "RenderJobAsset"("assetId");

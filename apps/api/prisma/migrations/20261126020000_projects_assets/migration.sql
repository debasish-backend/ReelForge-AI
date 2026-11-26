CREATE TABLE "Asset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "originalName" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "thumbnailPath" TEXT,
    "sizeBytes" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,
    "source" TEXT,
    "license" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "Asset_storagePath_key" ON "Asset"("storagePath");
CREATE UNIQUE INDEX "Asset_checksum_key" ON "Asset"("checksum");
CREATE INDEX "Asset_kind_createdAt_idx" ON "Asset"("kind", "createdAt");
CREATE INDEX "Asset_createdAt_idx" ON "Asset"("createdAt");

CREATE TABLE "AssetUsage" (
    "assetId" TEXT NOT NULL,
    "projectVersionId" TEXT NOT NULL,
    PRIMARY KEY ("assetId", "projectVersionId"),
    CONSTRAINT "AssetUsage_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AssetUsage_projectVersionId_fkey" FOREIGN KEY ("projectVersionId") REFERENCES "ProjectVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AssetUsage_projectVersionId_idx" ON "AssetUsage"("projectVersionId");
CREATE INDEX "ProjectVersion_projectId_createdAt_idx" ON "ProjectVersion"("projectId", "createdAt");

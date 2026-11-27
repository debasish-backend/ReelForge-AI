CREATE TABLE "ContentIdea" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "provider" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "hook" TEXT NOT NULL,
  "scenes" TEXT NOT NULL,
  "caption" TEXT NOT NULL,
  "hashtags" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "ContentIdea_updatedAt_idx" ON "ContentIdea"("updatedAt");

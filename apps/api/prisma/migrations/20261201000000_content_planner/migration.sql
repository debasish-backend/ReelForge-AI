CREATE TABLE "CalendarEntry" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "title" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "scheduledAt" DATETIME NOT NULL,
  "caption" TEXT NOT NULL,
  "hashtags" TEXT NOT NULL DEFAULT '[]',
  "renderJobId" TEXT,
  "coverAssetId" TEXT,
  "publishedUrl" TEXT,
  "publishedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "CalendarEntry_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CalendarEntry_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "Asset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CalendarEntry_scheduledAt_status_idx" ON "CalendarEntry"("scheduledAt", "status");
CREATE INDEX "CalendarEntry_platform_status_idx" ON "CalendarEntry"("platform", "status");
CREATE INDEX "CalendarEntry_renderJobId_idx" ON "CalendarEntry"("renderJobId");

CREATE TABLE "AnalyticsRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "calendarEntryId" TEXT NOT NULL,
  "reach" INTEGER,
  "watchTimeSeconds" REAL,
  "saves" INTEGER,
  "shares" INTEGER,
  "followersGained" INTEGER,
  "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AnalyticsRecord_calendarEntryId_fkey" FOREIGN KEY ("calendarEntryId") REFERENCES "CalendarEntry" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AnalyticsRecord_calendarEntryId_key" ON "AnalyticsRecord"("calendarEntryId");
CREATE INDEX "AnalyticsRecord_recordedAt_idx" ON "AnalyticsRecord"("recordedAt");

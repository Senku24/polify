/*
  Warnings:

  - Added the required column `decidedAt` to the `ReportRevision` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "AnalysisRequest" ADD COLUMN     "researchCycles" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Forecast" ADD COLUMN     "queries" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "ReportRevision" ADD COLUMN     "decidedAt" TIMESTAMP(3) NOT NULL;

-- CreateTable
CREATE TABLE "ResearchQuotaEvent" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchQuotaEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResearchQuotaEvent_ownerId_createdAt_idx" ON "ResearchQuotaEvent"("ownerId", "createdAt");

-- AddForeignKey
ALTER TABLE "ResearchQuotaEvent" ADD CONSTRAINT "ResearchQuotaEvent_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "Market" ADD COLUMN     "meta" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "noLabel" TEXT NOT NULL DEFAULT 'No',
ADD COLUMN     "standardBinary" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "tickSize" TEXT NOT NULL DEFAULT '0.01',
ADD COLUMN     "unsupportedReason" TEXT,
ADD COLUMN     "yesLabel" TEXT NOT NULL DEFAULT 'Yes';

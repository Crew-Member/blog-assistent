-- AlterTable
ALTER TABLE "Site" ADD COLUMN "learnProposals" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "learnInfo" TEXT NOT NULL DEFAULT '',
ADD COLUMN "learnAnalyzedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Post" ADD COLUMN "originalFields" JSONB,
ADD COLUMN "refineLog" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "learnedAt" TIMESTAMP(3);

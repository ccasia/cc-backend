-- AlterTable
ALTER TABLE "SourcedCreator" ALTER COLUMN "igCreatorId" DROP NOT NULL,
ADD COLUMN     "tiktokHandle" TEXT,
ADD COLUMN     "displayName" TEXT,
ADD COLUMN     "medianViews" INTEGER,
ADD COLUMN     "creatorPrice" DOUBLE PRECISION,
ADD COLUMN     "creatorPriceCurrency" TEXT,
ADD COLUMN     "insights" JSONB,
ADD COLUMN     "insightsFetchedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "SourcedCreator_tiktokHandle_key" ON "SourcedCreator"("tiktokHandle");

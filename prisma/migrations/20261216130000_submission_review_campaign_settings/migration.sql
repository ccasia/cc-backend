WITH ranked AS (
    SELECT "id", "campaignId",
           ROW_NUMBER() OVER (PARTITION BY "campaignId" ORDER BY "updatedAt" DESC, "id") AS rn
    FROM "SubmissionReviewSettings"
)
UPDATE "SubmissionReviewLink" l
SET "settingsId" = keep."id"
FROM ranked other, ranked keep
WHERE l."settingsId" = other."id"
  AND other.rn > 1
  AND keep."campaignId" = other."campaignId"
  AND keep.rn = 1;

DELETE FROM "SubmissionReviewSettings" s
WHERE EXISTS (
    SELECT 1 FROM "SubmissionReviewSettings" o
    WHERE o."campaignId" = s."campaignId"
      AND (o."updatedAt" > s."updatedAt" OR (o."updatedAt" = s."updatedAt" AND o."id" < s."id"))
);

-- DropForeignKey
ALTER TABLE "SubmissionReviewSettings" DROP CONSTRAINT "SubmissionReviewSettings_creatorId_fkey";

-- DropIndex
DROP INDEX "SubmissionReviewSettings_campaignId_creatorId_key";

-- AlterTable
ALTER TABLE "SubmissionReviewSettings" DROP COLUMN "creatorId";

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewSettings_campaignId_key" ON "SubmissionReviewSettings"("campaignId");

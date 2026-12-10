-- Review link settings move from each link to one row per creator per campaign, shared by all
-- of that creator's links. Existing links keep their URLs; each creator's settings are taken
-- from their most recently changed link.

-- CreateTable
CREATE TABLE "SubmissionReviewSettings" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "allowComments" BOOLEAN NOT NULL DEFAULT true,
    "allowApprovals" BOOLEAN NOT NULL DEFAULT true,
    "passphraseEncrypted" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubmissionReviewSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewSettings_campaignId_creatorId_key" ON "SubmissionReviewSettings"("campaignId", "creatorId");

-- Backfill: one settings row per creator per campaign that has links
INSERT INTO "SubmissionReviewSettings" ("id", "campaignId", "creatorId", "allowComments", "allowApprovals", "passphraseEncrypted", "createdAt", "updatedAt")
SELECT DISTINCT ON (s."campaignId", s."userId")
    gen_random_uuid()::text, s."campaignId", s."userId", l."allowComments", l."allowApprovals", l."passphraseEncrypted", l."createdAt", CURRENT_TIMESTAMP
FROM "SubmissionReviewLink" l
JOIN "Submission" s ON s."id" = l."submissionId"
ORDER BY s."campaignId", s."userId", l."updatedAt" DESC;

-- AlterTable
ALTER TABLE "SubmissionReviewLink" ADD COLUMN "settingsId" TEXT;

UPDATE "SubmissionReviewLink" l
SET "settingsId" = rs."id"
FROM "Submission" s, "SubmissionReviewSettings" rs
WHERE s."id" = l."submissionId" AND rs."campaignId" = s."campaignId" AND rs."creatorId" = s."userId";

ALTER TABLE "SubmissionReviewLink" ALTER COLUMN "settingsId" SET NOT NULL,
DROP COLUMN "allowApprovals",
DROP COLUMN "allowComments",
DROP COLUMN "passphraseEncrypted";

-- CreateIndex
CREATE INDEX "SubmissionReviewLink_settingsId_idx" ON "SubmissionReviewLink"("settingsId");

-- AddForeignKey
ALTER TABLE "SubmissionReviewLink" ADD CONSTRAINT "SubmissionReviewLink_settingsId_fkey" FOREIGN KEY ("settingsId") REFERENCES "SubmissionReviewSettings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionReviewSettings" ADD CONSTRAINT "SubmissionReviewSettings_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionReviewSettings" ADD CONSTRAINT "SubmissionReviewSettings_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

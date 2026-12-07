-- CreateEnum
CREATE TYPE "SheetColumn" AS ENUM ('ANGLE', 'RECIPE');

-- AlterTable
ALTER TABLE "CreatorNote" ADD COLUMN     "guestAuthorEmail" TEXT,
ADD COLUMN     "guestAuthorName" TEXT,
ALTER COLUMN "authorId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "SheetApprovalLink" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" JSONB NOT NULL,
    "campaignId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SheetApprovalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SheetApprovalLinkPitch" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "pitchId" TEXT NOT NULL,

    CONSTRAINT "SheetApprovalLinkPitch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SheetApprovalAction" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "pitchId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "approverName" TEXT NOT NULL,
    "approverEmail" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SheetApprovalAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSheetOption" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "column" "SheetColumn" NOT NULL,
    "label" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignSheetOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSheetValue" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "column" "SheetColumn" NOT NULL,
    "optionId" TEXT NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignSheetValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SheetApprovalLink_tokenHash_key" ON "SheetApprovalLink"("tokenHash");

-- CreateIndex
CREATE INDEX "SheetApprovalLink_campaignId_idx" ON "SheetApprovalLink"("campaignId");

-- CreateIndex
CREATE INDEX "SheetApprovalLinkPitch_pitchId_idx" ON "SheetApprovalLinkPitch"("pitchId");

-- CreateIndex
CREATE UNIQUE INDEX "SheetApprovalLinkPitch_linkId_pitchId_key" ON "SheetApprovalLinkPitch"("linkId", "pitchId");

-- CreateIndex
CREATE INDEX "SheetApprovalAction_linkId_idx" ON "SheetApprovalAction"("linkId");

-- CreateIndex
CREATE INDEX "SheetApprovalAction_pitchId_idx" ON "SheetApprovalAction"("pitchId");

-- CreateIndex
CREATE INDEX "CampaignSheetOption_campaignId_idx" ON "CampaignSheetOption"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSheetOption_campaignId_column_label_key" ON "CampaignSheetOption"("campaignId", "column", "label");

-- CreateIndex
CREATE INDEX "CampaignSheetValue_campaignId_idx" ON "CampaignSheetValue"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSheetValue_campaignId_userId_column_key" ON "CampaignSheetValue"("campaignId", "userId", "column");

-- AddForeignKey
ALTER TABLE "SheetApprovalLink" ADD CONSTRAINT "SheetApprovalLink_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetApprovalLinkPitch" ADD CONSTRAINT "SheetApprovalLinkPitch_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "SheetApprovalLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetApprovalAction" ADD CONSTRAINT "SheetApprovalAction_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "SheetApprovalLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSheetOption" ADD CONSTRAINT "CampaignSheetOption_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSheetValue" ADD CONSTRAINT "CampaignSheetValue_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSheetValue" ADD CONSTRAINT "CampaignSheetValue_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "CampaignSheetOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;

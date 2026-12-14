-- DropIndex
DROP INDEX "CampaignSheetValue_campaignId_userId_column_key";

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSheetValue_campaignId_userId_column_optionId_key" ON "CampaignSheetValue"("campaignId", "userId", "column", "optionId");

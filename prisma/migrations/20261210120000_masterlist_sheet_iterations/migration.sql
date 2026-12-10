-- Masterlist Sheet iterations: custom columns per campaign, columns hidden from the client,
-- separate internal / client comment threads per creator, and live updates.

-- ============================================================================
-- 1. Custom columns and client-hidden columns
-- ============================================================================

-- CreateEnum
CREATE TYPE "CampaignFieldType" AS ENUM ('TEXT', 'LONG_TEXT', 'NUMBER', 'CURRENCY', 'DATE', 'SELECT', 'MULTI_SELECT', 'CHECKBOX', 'URL');

-- CreateTable
CREATE TABLE "CampaignField" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CampaignFieldType" NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignFieldValue" (
    "id" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignFieldValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignTableView" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tableKey" TEXT NOT NULL,
    "clientHidden" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignTableView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CampaignField_campaignId_idx" ON "CampaignField"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignFieldValue_campaignId_idx" ON "CampaignFieldValue"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignFieldValue_fieldId_creatorId_key" ON "CampaignFieldValue"("fieldId", "creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTableView_campaignId_tableKey_key" ON "CampaignTableView"("campaignId", "tableKey");

-- AddForeignKey
ALTER TABLE "CampaignField" ADD CONSTRAINT "CampaignField_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignFieldValue" ADD CONSTRAINT "CampaignFieldValue_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "CampaignField"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTableView" ADD CONSTRAINT "CampaignTableView_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- 2. Internal and client comment threads
-- ============================================================================

-- Creator comments split into an internal (admins only) and a client thread per creator.
CREATE TYPE "CreatorNoteThread" AS ENUM ('INTERNAL', 'CLIENT');

ALTER TABLE "CreatorNote" ADD COLUMN "thread" "CreatorNoteThread" NOT NULL DEFAULT 'INTERNAL';

-- Comments written by clients, or left through an approval link (no account), belong to the client
-- thread. Everything else (admin notes) stays internal.
UPDATE "CreatorNote" n
SET "thread" = 'CLIENT'
WHERE n."authorId" IS NULL
   OR EXISTS (SELECT 1 FROM "User" u WHERE u."id" = n."authorId" AND u."role" = 'client');

-- A creator had at most one pinned note before the split, so each thread still has at most one.

CREATE INDEX "CreatorNote_campaignId_creatorId_thread_createdAt_idx"
  ON "CreatorNote"("campaignId", "creatorId", "thread", "createdAt");

-- ============================================================================
-- 3. Live updates: tell the API when masterlist data changes
-- ============================================================================
-- Each write to these tables sends a 'masterlist_changed' notice ({ campaignId, table }). Postgres
-- delivers notices only after the transaction commits, and merges identical ones from the same
-- transaction, so a bulk update sends one per campaign and table. The API relays it to the
-- campaign's socket room and open masterlists refresh. With nobody listening, notices are dropped.
-- Written to be safe to run more than once.

CREATE OR REPLACE FUNCTION "notify_masterlist_changed"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD."campaignId" IS NOT NULL THEN
    PERFORM pg_notify(
      'masterlist_changed',
      json_build_object('campaignId', OLD."campaignId", 'table', TG_TABLE_NAME)::text
    );
  END IF;
  -- An update that moves a row to another campaign changes both lists.
  IF TG_OP <> 'DELETE' AND NEW."campaignId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW."campaignId" IS DISTINCT FROM OLD."campaignId") THEN
    PERFORM pg_notify(
      'masterlist_changed',
      json_build_object('campaignId', NEW."campaignId", 'table', TG_TABLE_NAME)::text
    );
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Rows and their status, outreach and credits
DROP TRIGGER IF EXISTS "Pitch_notify_masterlist_changed" ON "Pitch";
CREATE TRIGGER "Pitch_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "Pitch"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

DROP TRIGGER IF EXISTS "ShortListedCreator_notify_masterlist_changed" ON "ShortListedCreator";
CREATE TRIGGER "ShortListedCreator_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "ShortListedCreator"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

-- Angle / Recipe options and picks
DROP TRIGGER IF EXISTS "CampaignSheetOption_notify_masterlist_changed" ON "CampaignSheetOption";
CREATE TRIGGER "CampaignSheetOption_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "CampaignSheetOption"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

DROP TRIGGER IF EXISTS "CampaignSheetValue_notify_masterlist_changed" ON "CampaignSheetValue";
CREATE TRIGGER "CampaignSheetValue_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "CampaignSheetValue"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

-- Submission and Receipt columns
DROP TRIGGER IF EXISTS "Submission_notify_masterlist_changed" ON "Submission";
CREATE TRIGGER "Submission_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "Submission"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

DROP TRIGGER IF EXISTS "CreatorAgreement_notify_masterlist_changed" ON "CreatorAgreement";
CREATE TRIGGER "CreatorAgreement_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "CreatorAgreement"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

DROP TRIGGER IF EXISTS "ReimbursementReceipt_notify_masterlist_changed" ON "ReimbursementReceipt";
CREATE TRIGGER "ReimbursementReceipt_notify_masterlist_changed"
  AFTER INSERT OR UPDATE OR DELETE ON "ReimbursementReceipt"
  FOR EACH ROW EXECUTE FUNCTION "notify_masterlist_changed"();

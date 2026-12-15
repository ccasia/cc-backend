-- CreateEnum
CREATE TYPE "FollowerReadingSource" AS ENUM ('SCRAPE', 'ADMIN_TYPED', 'SUPERADMIN_OVERRIDE', 'CREATOR_TYPED', 'GUEST_COPY', 'BACKFILL');

-- CreateTable
CREATE TABLE "CreatorFollowerReading" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "platform" "SocialPlatform",
    "followerCount" INTEGER,
    "source" "FollowerReadingSource" NOT NULL,
    "actorId" TEXT,
    "campaignId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorFollowerReading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreatorFollowerReading_creatorId_platform_createdAt_idx" ON "CreatorFollowerReading"("creatorId", "platform", "createdAt");

-- AddForeignKey
ALTER TABLE "CreatorFollowerReading" ADD CONSTRAINT "CreatorFollowerReading_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: one row per saved count that exists today. Its true source and time are unknown, so it
-- is marked BACKFILL and dated at the creator's last tier update (or now).
INSERT INTO "CreatorFollowerReading" ("id", "creatorId", "platform", "followerCount", "source", "createdAt")
SELECT gen_random_uuid()::text, c."id", 'instagram'::"SocialPlatform", c."manualInstagramFollowerCount", 'BACKFILL'::"FollowerReadingSource", COALESCE(c."tierUpdatedAt", CURRENT_TIMESTAMP)
FROM "Creator" c
WHERE c."manualInstagramFollowerCount" > 0;

INSERT INTO "CreatorFollowerReading" ("id", "creatorId", "platform", "followerCount", "source", "createdAt")
SELECT gen_random_uuid()::text, c."id", 'tiktok'::"SocialPlatform", c."manualTiktokFollowerCount", 'BACKFILL'::"FollowerReadingSource", COALESCE(c."tierUpdatedAt", CURRENT_TIMESTAMP)
FROM "Creator" c
WHERE c."manualTiktokFollowerCount" > 0;

INSERT INTO "CreatorFollowerReading" ("id", "creatorId", "platform", "followerCount", "source", "createdAt")
SELECT gen_random_uuid()::text, c."id", NULL, c."manualFollowerCount", 'BACKFILL'::"FollowerReadingSource", COALESCE(c."tierUpdatedAt", CURRENT_TIMESTAMP)
FROM "Creator" c
WHERE c."manualFollowerCount" > 0;

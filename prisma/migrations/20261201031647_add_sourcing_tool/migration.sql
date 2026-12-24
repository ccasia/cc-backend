-- CreateTable
CREATE TABLE "SourcedCreator" (
    "id" TEXT NOT NULL,
    "igCreatorId" TEXT NOT NULL,
    "username" TEXT,
    "platform" "SocialPlatform" NOT NULL DEFAULT 'instagram',
    "biography" TEXT,
    "country" TEXT,
    "gender" TEXT,
    "ageBucket" TEXT,
    "isVerified" BOOLEAN,
    "onboardedStatus" TEXT,
    "profilePictureUrl" TEXT,
    "portfolioUrl" TEXT,
    "email" TEXT,
    "category" TEXT,
    "badges" JSONB,
    "followers" INTEGER,
    "messagingId" TEXT,
    "rawProfile" JSONB,
    "lastRefreshedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourcedCreator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcingList" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourcingList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcingListCreator" (
    "id" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "sourcedCreatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourcingListCreator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcingMessageLog" (
    "id" TEXT NOT NULL,
    "sourcedCreatorId" TEXT NOT NULL,
    "sentByUserId" TEXT NOT NULL,
    "metaMessageId" TEXT,
    "text" TEXT,
    "attachmentType" TEXT,
    "attachmentUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourcingMessageLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SourcedCreator_igCreatorId_key" ON "SourcedCreator"("igCreatorId");

-- CreateIndex
CREATE INDEX "SourcedCreator_username_idx" ON "SourcedCreator"("username");

-- CreateIndex
CREATE INDEX "SourcedCreator_platform_idx" ON "SourcedCreator"("platform");

-- CreateIndex
CREATE INDEX "SourcingList_userId_idx" ON "SourcingList"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SourcingList_userId_name_key" ON "SourcingList"("userId", "name");

-- CreateIndex
CREATE INDEX "SourcingListCreator_sourcedCreatorId_idx" ON "SourcingListCreator"("sourcedCreatorId");

-- CreateIndex
CREATE UNIQUE INDEX "SourcingListCreator_listId_sourcedCreatorId_key" ON "SourcingListCreator"("listId", "sourcedCreatorId");

-- CreateIndex
CREATE INDEX "SourcingMessageLog_sourcedCreatorId_createdAt_idx" ON "SourcingMessageLog"("sourcedCreatorId", "createdAt");

-- CreateIndex
CREATE INDEX "SourcingMessageLog_sentByUserId_idx" ON "SourcingMessageLog"("sentByUserId");

-- CreateIndex
CREATE INDEX "SourcingMessageLog_createdAt_idx" ON "SourcingMessageLog"("createdAt");

-- AddForeignKey
ALTER TABLE "SourcingList" ADD CONSTRAINT "SourcingList_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingListCreator" ADD CONSTRAINT "SourcingListCreator_listId_fkey" FOREIGN KEY ("listId") REFERENCES "SourcingList"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingListCreator" ADD CONSTRAINT "SourcingListCreator_sourcedCreatorId_fkey" FOREIGN KEY ("sourcedCreatorId") REFERENCES "SourcedCreator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingMessageLog" ADD CONSTRAINT "SourcingMessageLog_sourcedCreatorId_fkey" FOREIGN KEY ("sourcedCreatorId") REFERENCES "SourcedCreator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingMessageLog" ADD CONSTRAINT "SourcingMessageLog_sentByUserId_fkey" FOREIGN KEY ("sentByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

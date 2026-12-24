-- CreateTable
CREATE TABLE "SubmissionReviewLink" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "allowComments" BOOLEAN NOT NULL DEFAULT true,
    "allowApprovals" BOOLEAN NOT NULL DEFAULT true,
    "passphraseEncrypted" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubmissionReviewLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubmissionReviewer" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubmissionReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewLink_token_key" ON "SubmissionReviewLink"("token");

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewLink_submissionId_key" ON "SubmissionReviewLink"("submissionId");

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewer_userId_key" ON "SubmissionReviewer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReviewer_linkId_email_key" ON "SubmissionReviewer"("linkId", "email");

-- AddForeignKey
ALTER TABLE "SubmissionReviewLink" ADD CONSTRAINT "SubmissionReviewLink_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionReviewLink" ADD CONSTRAINT "SubmissionReviewLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionReviewer" ADD CONSTRAINT "SubmissionReviewer_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "SubmissionReviewLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionReviewer" ADD CONSTRAINT "SubmissionReviewer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

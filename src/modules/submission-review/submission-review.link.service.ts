import crypto from 'crypto';
import { Prisma, SubmissionReviewLink } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { decryptPassphrase, encryptPassphrase } from './submission-review.passphrase';

/** Thrown for expected failures; the controller maps `status` straight onto the response. */
export class ReviewLinkError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const generateToken = () => crypto.randomBytes(32).toString('hex');

export const buildReviewLinkUrl = (token: string) => {
  const baseUrl = process.env.BASE_EMAIL_URL || 'http://localhost:3000';
  return `${baseUrl}/public/submission-review/${token}`;
};

export const toReviewLinkResponse = (link: SubmissionReviewLink | null) =>
  link
    ? {
        url: link.revokedAt ? null : buildReviewLinkUrl(link.token),
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
        revokedAt: link.revokedAt,
        allowComments: link.allowComments,
        allowApprovals: link.allowApprovals,
        hasPassphrase: link.passphraseEncrypted !== null,
        // Admin-only responses: the admin who shares the link passes this on to the client
        passphrase: link.passphraseEncrypted ? decryptPassphrase(link.passphraseEncrypted) : null,
      }
    : null;

export interface ReviewLinkSettings {
  allowComments?: boolean;
  allowApprovals?: boolean;
  /** A string sets the passphrase, null removes it, undefined leaves it alone. */
  passphrase?: string | null;
}

const PASSPHRASE_MIN_LENGTH = 4;
const PASSPHRASE_MAX_LENGTH = 128;

/** Only v4 submissions open in SubmissionViewer, so only they get a review link. */
const findReviewableSubmission = async (submissionId: string) => {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    select: { id: true, submissionVersion: true, reviewLink: true },
  });

  if (!submission) throw new ReviewLinkError(404, 'Submission not found');
  if (submission.submissionVersion !== 'v4') {
    throw new ReviewLinkError(400, 'Review links are only available for v4 submissions');
  }

  return submission;
};

export const getReviewLink = async (submissionId: string) => {
  const submission = await findReviewableSubmission(submissionId);
  return submission.reviewLink;
};

/**
 * Returns the submission's active link, creating it on first use.
 * A revoked link is rotated to a fresh token so the old URL stays dead.
 */
export const getOrCreateReviewLink = async (submissionId: string, adminId: string) => {
  const { reviewLink } = await findReviewableSubmission(submissionId);

  if (reviewLink && !reviewLink.revokedAt) return reviewLink;

  if (reviewLink) {
    return prisma.submissionReviewLink.update({
      where: { id: reviewLink.id },
      data: { token: generateToken(), revokedAt: null, createdById: adminId },
    });
  }

  try {
    return await prisma.submissionReviewLink.create({
      data: { submissionId, token: generateToken(), createdById: adminId },
    });
  } catch (error) {
    // Two CS copying at once: the loser reads the winner's link
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.submissionReviewLink.findUniqueOrThrow({ where: { submissionId } });
    }
    throw error;
  }
};

export const revokeReviewLink = async (submissionId: string) => {
  const { reviewLink } = await findReviewableSubmission(submissionId);

  if (!reviewLink || reviewLink.revokedAt) return reviewLink;

  return prisma.submissionReviewLink.update({
    where: { id: reviewLink.id },
    data: { revokedAt: new Date() },
  });
};

export const updateReviewLinkSettings = async (submissionId: string, settings: ReviewLinkSettings) => {
  const { reviewLink } = await findReviewableSubmission(submissionId);
  if (!reviewLink) throw new ReviewLinkError(404, 'This submission has no review link yet');

  const data: { allowComments?: boolean; allowApprovals?: boolean; passphraseEncrypted?: string | null } = {};

  if (settings.allowComments !== undefined) data.allowComments = settings.allowComments;
  if (settings.allowApprovals !== undefined) data.allowApprovals = settings.allowApprovals;

  if (settings.passphrase === null) {
    data.passphraseEncrypted = null;
  } else if (settings.passphrase !== undefined) {
    const passphrase = settings.passphrase.trim();
    if (passphrase.length < PASSPHRASE_MIN_LENGTH || passphrase.length > PASSPHRASE_MAX_LENGTH) {
      throw new ReviewLinkError(400, `Passphrase must be ${PASSPHRASE_MIN_LENGTH}-${PASSPHRASE_MAX_LENGTH} characters`);
    }
    data.passphraseEncrypted = encryptPassphrase(passphrase);
  }

  return prisma.submissionReviewLink.update({ where: { id: reviewLink.id }, data });
};

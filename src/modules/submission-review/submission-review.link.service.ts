import crypto from 'crypto';
import { Prisma, SubmissionReviewLink, SubmissionReviewSettings } from '@prisma/client';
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
    select: { id: true, submissionVersion: true, campaignId: true, userId: true, reviewLink: true },
  });

  if (!submission) throw new ReviewLinkError(404, 'Submission not found');
  if (submission.submissionVersion !== 'v4') {
    throw new ReviewLinkError(400, 'Review links are only available for v4 submissions');
  }

  return submission;
};

type ReviewableSubmission = Awaited<ReturnType<typeof findReviewableSubmission>>;

const creatorKey = (submission: ReviewableSubmission) => ({
  campaignId: submission.campaignId,
  creatorId: submission.userId,
});

/** The creator's settings in this campaign, made with the defaults the first time. */
const findOrCreateSettings = async (submission: ReviewableSubmission) => {
  const where = { campaignId_creatorId: creatorKey(submission) };
  const existing = await prisma.submissionReviewSettings.findUnique({ where });
  if (existing) return existing;

  try {
    return await prisma.submissionReviewSettings.create({ data: creatorKey(submission) });
  } catch (error) {
    // Made by another request at the same moment: use that one
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.submissionReviewSettings.findUniqueOrThrow({ where });
    }
    throw error;
  }
};

const settingsResponse = (settings: SubmissionReviewSettings | null) => ({
  allowComments: settings?.allowComments ?? true,
  allowApprovals: settings?.allowApprovals ?? true,
  hasPassphrase: Boolean(settings?.passphraseEncrypted),
  // Admin-only responses: the admin who shares the links passes this on to the client
  passphrase: settings?.passphraseEncrypted ? decryptPassphrase(settings.passphraseEncrypted) : null,
});

const linkResponse = (link: SubmissionReviewLink | null) =>
  link
    ? {
        url: link.revokedAt ? null : buildReviewLinkUrl(link.token),
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
        revokedAt: link.revokedAt,
      }
    : null;

/**
 * What the admin side shows for a submission: its own link, and its creator's settings in the
 * campaign with how many of their links are live (what turning off would cut).
 */
const reviewLinkState = async (submission: ReviewableSubmission, link: SubmissionReviewLink | null) => {
  const settings = await prisma.submissionReviewSettings.findUnique({
    where: { campaignId_creatorId: creatorKey(submission) },
  });
  const activeLinks = settings
    ? await prisma.submissionReviewLink.count({ where: { settingsId: settings.id, revokedAt: null } })
    : 0;
  return { link: linkResponse(link), settings: settingsResponse(settings), activeLinks };
};

export type ReviewLinkState = Awaited<ReturnType<typeof reviewLinkState>>;

export const getReviewLink = async (submissionId: string) => {
  const submission = await findReviewableSubmission(submissionId);
  return reviewLinkState(submission, submission.reviewLink);
};

/**
 * Returns the submission's active link, creating it on first use under its creator's settings.
 * A revoked link is rotated to a fresh token so the old URL stays dead.
 */
export const getOrCreateReviewLink = async (submissionId: string, adminId: string) => {
  const submission = await findReviewableSubmission(submissionId);
  const { reviewLink } = submission;

  let link = reviewLink;
  if (reviewLink?.revokedAt) {
    link = await prisma.submissionReviewLink.update({
      where: { id: reviewLink.id },
      data: { token: generateToken(), revokedAt: null, createdById: adminId },
    });
  } else if (!reviewLink) {
    const settings = await findOrCreateSettings(submission);
    try {
      link = await prisma.submissionReviewLink.create({
        data: { submissionId, settingsId: settings.id, token: generateToken(), createdById: adminId },
      });
    } catch (error) {
      // Two CS copying at once: the loser reads the winner's link
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      link = await prisma.submissionReviewLink.findUniqueOrThrow({ where: { submissionId } });
    }
  }

  return reviewLinkState(submission, link);
};

/** Turns off every live link of the submission's creator in its campaign. */
export const revokeCreatorReviewLinks = async (submissionId: string) => {
  const submission = await findReviewableSubmission(submissionId);
  const settings = await prisma.submissionReviewSettings.findUnique({
    where: { campaignId_creatorId: creatorKey(submission) },
  });

  if (settings) {
    await prisma.submissionReviewLink.updateMany({
      where: { settingsId: settings.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  const link = submission.reviewLink && (await prisma.submissionReviewLink.findUnique({ where: { submissionId } }));
  return reviewLinkState(submission, link);
};

/** Changes the creator's settings, for all of their links in the campaign (and later ones). */
export const updateReviewLinkSettings = async (submissionId: string, changes: ReviewLinkSettings) => {
  const submission = await findReviewableSubmission(submissionId);

  const data: { allowComments?: boolean; allowApprovals?: boolean; passphraseEncrypted?: string | null } = {};

  if (changes.allowComments !== undefined) data.allowComments = changes.allowComments;
  if (changes.allowApprovals !== undefined) data.allowApprovals = changes.allowApprovals;

  if (changes.passphrase === null) {
    data.passphraseEncrypted = null;
  } else if (changes.passphrase !== undefined) {
    const passphrase = changes.passphrase.trim();
    if (passphrase.length < PASSPHRASE_MIN_LENGTH || passphrase.length > PASSPHRASE_MAX_LENGTH) {
      throw new ReviewLinkError(400, `Passphrase must be ${PASSPHRASE_MIN_LENGTH}-${PASSPHRASE_MAX_LENGTH} characters`);
    }
    data.passphraseEncrypted = encryptPassphrase(passphrase);
  }

  const settings = await findOrCreateSettings(submission);
  await prisma.submissionReviewSettings.update({ where: { id: settings.id }, data });

  return reviewLinkState(submission, submission.reviewLink);
};

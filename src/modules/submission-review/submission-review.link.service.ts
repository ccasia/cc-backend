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
  /** A string sets the password, null removes it, undefined leaves it alone. */
  passphrase?: string | null;
}

const PASSPHRASE_MIN_LENGTH = 4;
const PASSPHRASE_MAX_LENGTH = 128;

/** Only v4 submissions open in SubmissionViewer, so only they get a review link. */
const findReviewableSubmission = async (submissionId: string) => {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    select: { id: true, submissionVersion: true, campaignId: true, reviewLink: true },
  });

  if (!submission) throw new ReviewLinkError(404, 'Submission not found');
  if (submission.submissionVersion !== 'v4') {
    throw new ReviewLinkError(400, 'Review links are only available for v4 submissions');
  }

  return submission;
};

/** The campaign's settings, made with the defaults the first time. */
const findOrCreateSettings = async (campaignId: string) => {
  const where = { campaignId };
  const existing = await prisma.submissionReviewSettings.findUnique({ where });
  if (existing) return existing;

  try {
    return await prisma.submissionReviewSettings.create({ data: { campaignId } });
  } catch (error) {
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
  passphrase: settings?.passphraseEncrypted ? decryptPassphrase(settings.passphraseEncrypted) : null,
});

const linkResponse = (link: SubmissionReviewLink) => ({
  url: link.revokedAt ? null : buildReviewLinkUrl(link.token),
  createdAt: link.createdAt,
  updatedAt: link.updatedAt,
  revokedAt: link.revokedAt,
});

const findCampaign = async (campaignId: string) => {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true } });
  if (!campaign) throw new ReviewLinkError(404, 'Campaign not found');
};

/** The campaign's settings, with how many of its links are live (what turning off would cut). */
const campaignSettingsState = async (campaignId: string) => {
  const settings = await prisma.submissionReviewSettings.findUnique({ where: { campaignId } });
  const activeLinks = settings
    ? await prisma.submissionReviewLink.count({ where: { settingsId: settings.id, revokedAt: null } })
    : 0;
  return { settings: settingsResponse(settings), activeLinks };
};

export type ReviewLinkSettingsState = Awaited<ReturnType<typeof campaignSettingsState>>;

export const getCampaignReviewLinkSettings = async (campaignId: string) => {
  await findCampaign(campaignId);
  return campaignSettingsState(campaignId);
};

/**
 * Returns the submission's active link, creating it on first use under its campaign's settings.
 * A revoked link is rotated to a fresh token so the old URL stays dead.
 */
export const getOrCreateReviewLink = async (submissionId: string, adminId: string) => {
  const submission = await findReviewableSubmission(submissionId);
  const { reviewLink } = submission;

  let link: SubmissionReviewLink;
  if (reviewLink && !reviewLink.revokedAt) {
    link = reviewLink;
  } else if (reviewLink) {
    link = await prisma.submissionReviewLink.update({
      where: { id: reviewLink.id },
      data: { token: generateToken(), revokedAt: null, createdById: adminId },
    });
  } else {
    const settings = await findOrCreateSettings(submission.campaignId);
    try {
      link = await prisma.submissionReviewLink.create({
        data: { submissionId, settingsId: settings.id, token: generateToken(), createdById: adminId },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      link = await prisma.submissionReviewLink.findUniqueOrThrow({ where: { submissionId } });
    }
  }

  return { link: linkResponse(link) };
};

/** Turns off every live link in the campaign. */
export const revokeCampaignReviewLinks = async (campaignId: string) => {
  await findCampaign(campaignId);
  await prisma.submissionReviewLink.updateMany({
    where: { settings: { campaignId }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return campaignSettingsState(campaignId);
};

/** Changes the campaign's settings, for all of its links (and later ones). */
export const updateCampaignReviewLinkSettings = async (campaignId: string, changes: ReviewLinkSettings) => {
  await findCampaign(campaignId);

  const data: { allowComments?: boolean; allowApprovals?: boolean; passphraseEncrypted?: string | null } = {};

  if (changes.allowComments !== undefined) data.allowComments = changes.allowComments;
  if (changes.allowApprovals !== undefined) data.allowApprovals = changes.allowApprovals;

  if (changes.passphrase === null) {
    data.passphraseEncrypted = null;
  } else if (changes.passphrase !== undefined) {
    const passphrase = changes.passphrase.trim();
    if (passphrase.length < PASSPHRASE_MIN_LENGTH || passphrase.length > PASSPHRASE_MAX_LENGTH) {
      throw new ReviewLinkError(400, `Password must be ${PASSPHRASE_MIN_LENGTH}-${PASSPHRASE_MAX_LENGTH} characters`);
    }
    data.passphraseEncrypted = encryptPassphrase(passphrase);
  }

  const settings = await findOrCreateSettings(campaignId);
  await prisma.submissionReviewSettings.update({ where: { id: settings.id }, data });

  return campaignSettingsState(campaignId);
};

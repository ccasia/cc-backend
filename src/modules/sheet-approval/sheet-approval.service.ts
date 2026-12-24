import crypto from 'crypto';
import { PitchStatus } from '@prisma/client';
import { decryptToken, encryptToken } from '@helper/encrypt';
import { getIo } from '../../config/socket';
import { onShortlisted } from '@/src/modules/gamification';
import { prisma } from '@/src/prisma/prisma';
import { ApproverDecisionConflictError, applyApproverDecisionTx } from '@controllers/approvalController';
import { LATEST_SCRAPE_EVIDENCE, normalizePitchStatusForV4 } from '@controllers/pitchController';
import { withScrapedEvidence } from '@services/guestProfileExtraction/selectedPostStats';
import { getSheet } from '../campaign-sheet/campaign-sheet.service';
import { getClientFields } from '../campaign-field';
import { createLinkNote, getLinkThread, getSummary } from '../creator-note/creator-note.service';

export class SheetApprovalError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const LINK_LIFETIME_DAYS = 7;
const COMMENT_MAX = 1000;
const NAME_MAX = 120;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ACTIONS = {
  approve: 'APPROVED',
  reject: 'REJECTED',
  maybe: 'MAYBE',
} as const;
type Action = keyof typeof ACTIONS;

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export const linkUrl = (token: string) =>
  `${process.env.BASE_EMAIL_URL || 'http://localhost'}/public/sheet-approval/${token}`;

const linkState = (link: { expiresAt: Date; revokedAt: Date | null }) => {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt <= new Date()) return 'expired';
  return 'active';
};

// Statuses the link's approver can decide on: the same ones the client can in the platform.
// Whoever is first wins (both paths check atomically). Maybe is final here too, so a Maybe
// can't be silently replaced by someone else's Approve / Reject a moment later.
const LINK_DECIDABLE: PitchStatus[] = ['SENT_TO_CLIENT', 'INVITED', 'AWAITING_APPROVAL'];

// ---------------------------------------------------------------------------
// Admin

/**
 * The campaign's approval link: the client's view of the sheet without logging in. Returns the
 * open link (its 7 days restart) or makes one. It isn't tied to particular creators and
 * doesn't change anyone's status: whoever opens it can decide the same creators the client
 * can in the platform, and whichever acts first wins.
 */
export const getOrCreateLink = async (campaignId: string, createdById: string) => {
  const expiresAt = new Date(Date.now() + LINK_LIFETIME_DAYS * 24 * 60 * 60 * 1000);

  const openLink = await prisma.sheetApprovalLink.findFirst({
    where: { campaignId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, tokenEncrypted: true },
  });

  if (openLink) {
    const token = decryptToken(openLink.tokenEncrypted as { iv: string; content: string });
    if (token) {
      const updated = await prisma.sheetApprovalLink.update({
        where: { id: openLink.id },
        data: { expiresAt },
        select: { id: true, expiresAt: true, createdAt: true },
      });
      return { ...updated, url: linkUrl(token), reused: true, state: 'active' };
    }
    // Can't recover the token (e.g. key changed): fall through and make a fresh link.
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const link = await prisma.$transaction(async (tx) => {
    const created = await tx.sheetApprovalLink.create({
      data: {
        tokenHash: hashToken(token),
        tokenEncrypted: encryptToken(token),
        campaignId,
        createdById,
        expiresAt,
      },
      select: { id: true, expiresAt: true, createdAt: true },
    });
    await tx.campaignLog.create({
      data: {
        campaignId,
        adminId: createdById,
        message: 'Client approval link created',
        metadata: { sheetApprovalLinkId: created.id },
      },
    });
    return created;
  });

  return { ...link, url: linkUrl(token), reused: false, state: 'active' };
};

export const listLinks = async (campaignId: string) => {
  const links = await prisma.sheetApprovalLink.findMany({
    where: { campaignId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      tokenEncrypted: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
      _count: { select: { pitches: true } },
      // So the dialog can leave out creators already on the open link.
      pitches: { select: { pitchId: true } },
      actions: {
        orderBy: { createdAt: 'desc' },
        select: { pitchId: true, action: true, approverName: true, approverEmail: true, createdAt: true },
      },
    },
  });

  return links.map(({ tokenEncrypted, _count, pitches, ...link }) => {
    const state = linkState(link);
    const token = state === 'active' ? decryptToken(tokenEncrypted as { iv: string; content: string }) : null;
    return {
      ...link,
      state,
      pitchIds: pitches.map((p) => p.pitchId),
      creatorCount: _count.pitches,
      decidedCount: new Set(link.actions.map((a) => a.pitchId)).size,
      url: token ? linkUrl(token) : null,
    };
  });
};

export const revokeLink = async (campaignId: string, linkId: string) => {
  const link = await prisma.sheetApprovalLink.findFirst({ where: { id: linkId, campaignId }, select: { id: true } });
  if (!link) throw new SheetApprovalError(404, 'Link not found');
  await prisma.sheetApprovalLink.update({ where: { id: linkId }, data: { revokedAt: new Date() } });
};

// ---------------------------------------------------------------------------
// Public (no login): token is the only key

const findUsableLink = async (token: string) => {
  if (typeof token !== 'string' || token.length < 20) throw new SheetApprovalError(404, 'Link not found');
  const link = await prisma.sheetApprovalLink.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      id: true,
      campaignId: true,
      expiresAt: true,
      revokedAt: true,
      pitches: { select: { pitchId: true } },
    },
  });
  if (!link) throw new SheetApprovalError(404, 'Link not found');
  const state = linkState(link);
  if (state !== 'active') {
    throw new SheetApprovalError(410, state === 'revoked' ? 'This link has been turned off' : 'This link has expired');
  }
  return link;
};

// Statuses a client can see, and how a client sees them (same rules as getPitchesV3 for clients).
const CLIENT_VISIBLE = [
  'SENT_TO_CLIENT',
  'INVITED',
  'APPROVED',
  'REJECTED',
  'MAYBE',
  'AGREEMENT_PENDING',
  'AGREEMENT_SUBMITTED',
  'AWAITING_APPROVAL',
];
const clientDisplayStatus = (status: string | null) => {
  if (status === 'SENT_TO_CLIENT' || status === 'INVITED') return 'PENDING_REVIEW';
  if (status === 'AGREEMENT_PENDING' || status === 'AGREEMENT_SUBMITTED') return 'APPROVED';
  return status;
};

// Only what a client sees of a creator: no contact details.
const toPublicUser = (user: any) => {
  const creator = user?.creator;
  return (
    user && {
      id: user.id,
      name: user.name,
      photoURL: user.photoURL,
      status: user.status,
      creator: creator && {
        id: creator.id,
        isGuest: creator.isGuest,
        // Shown in the creator popup (Languages / Age / Pronouns), same as a logged-in client sees
        languages: creator.languages,
        pronounce: creator.pronounce,
        birthDate: creator.birthDate,
        profileLink: creator.profileLink,
        instagramProfileLink: creator.instagramProfileLink,
        tiktokProfileLink: creator.tiktokProfileLink,
        threadsProfileLink: creator.threadsProfileLink,
        manualFollowerCount: creator.manualFollowerCount,
        manualInstagramFollowerCount: creator.manualInstagramFollowerCount,
        manualTiktokFollowerCount: creator.manualTiktokFollowerCount,
        manualInstagramEngagementRate: creator.manualInstagramEngagementRate,
        manualTiktokEngagementRate: creator.manualTiktokEngagementRate,
        creditTier: creator.creditTier,
        interests: creator.interests,
        instagramUser: creator.instagramUser && {
          username: creator.instagramUser.username,
          followers_count: creator.instagramUser.followers_count,
          engagement_rate: creator.instagramUser.engagement_rate,
          profile_picture_url: creator.instagramUser.profile_picture_url,
          averageLikes: creator.instagramUser.averageLikes,
          averageComments: creator.instagramUser.averageComments,
        },
        tiktokUser: creator.tiktokUser && {
          username: creator.tiktokUser.username,
          follower_count: creator.tiktokUser.follower_count,
          engagement_rate: creator.tiktokUser.engagement_rate,
          avatar_url: creator.tiktokUser.avatar_url,
          averageLikes: creator.tiktokUser.averageLikes,
          averageComments: creator.tiktokUser.averageComments,
        },
      },
    }
  );
};

// No admin or client user records, and statuses as a client sees them.
const toPublicPitch = (pitch: any) => {
  const status = normalizePitchStatusForV4(pitch);
  const { campaign, admin, client, rejectedByAdmin, rejectedByClient, user, ...rest } = pitch;
  return withScrapedEvidence({
    ...rest,
    status,
    displayStatus: clientDisplayStatus(status),
    user: toPublicUser(user),
  });
};

const publicCreatorInclude = {
  creator: {
    include: {
      instagramUser: true,
      tiktokUser: true,
      interests: { select: { id: true, name: true, rank: true } },
      creditTier: { select: { id: true, name: true, creditsPerVideo: true } },
    },
  },
} as const;

/**
 * The whole campaign as a logged-in client sees it, plus the comment threads' latest notes.
 * Whoever has the link can decide the same creators the client can (whoever acts first wins).
 */
export const getPublicSheet = async (token: string) => {
  const link = await findUsableLink(token);

  const [campaign, allPitches, tiers, sheet, actions, notes, fields] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id: link.campaignId },
      select: {
        id: true,
        name: true,
        isCreditTier: true,
        submissionVersion: true,
        campaignCredits: true,
        logistics: {
          select: {
            creatorId: true,
            deliveryDetails: {
              select: { items: { select: { quantity: true, product: { select: { productName: true } } } } },
            },
          },
        },
        shortlisted: {
          where: { userId: { not: null } },
          select: {
            id: true,
            userId: true,
            ugcVideos: true,
            creditPerVideo: true,
            selectedPlatform: true,
            shortlisted_date: true,
            creditTier: { select: { id: true, name: true, creditsPerVideo: true } },
            user: { include: publicCreatorInclude },
          },
        },
      },
    }),
    prisma.pitch.findMany({
      where: { campaignId: link.campaignId },
      include: {
        campaign: { select: { submissionVersion: true } },
        ...LATEST_SCRAPE_EVIDENCE,
        user: { include: publicCreatorInclude },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.creditTier.findMany({
      where: { isActive: true },
      orderBy: { minFollowers: 'asc' },
      // isActive is needed: the frontend tier lookup only accepts active tiers
      select: {
        id: true,
        name: true,
        minFollowers: true,
        maxFollowers: true,
        creditsPerVideo: true,
        isActive: true,
      },
    }),
    getSheet(link.campaignId, false),
    prisma.sheetApprovalAction.findMany({
      where: { linkId: link.id },
      orderBy: { createdAt: 'desc' },
      select: { pitchId: true, action: true, approverName: true, createdAt: true },
    }),
    // Latest client-thread comment per creator for the Comments column (read state doesn't apply
    // to a visitor; internal admin notes never reach the link).
    getSummary(link.campaignId, '', 'client'),
    // Custom columns, minus what admins hid from the client (the link sees what the client sees).
    getClientFields(link.campaignId),
  ]);

  if (!campaign) throw new SheetApprovalError(404, 'Campaign not found');

  // Same creators a logged-in client sees.
  const pitches = allPitches.filter((p) => CLIENT_VISIBLE.includes(normalizePitchStatusForV4(p) ?? ''));

  return {
    expiresAt: link.expiresAt,
    campaign: {
      ...campaign,
      shortlisted: campaign.shortlisted.map(({ user, ...sc }) => ({ ...sc, user: toPublicUser(user) })),
    },
    pitches: pitches.map(toPublicPitch),
    tiers,
    sheet: { options: sheet.options, values: sheet.values, statuses: sheet.statuses },
    fields,
    actions,
    notes,
  };
};

// ---------------------------------------------------------------------------
// Comments from the link: same thread as the sheet's Comments column

const NOTE_MAX = 5000;

const findCreatorUserId = async (campaignId: string, creatorId: string) => {
  const [pitch, shortlisted] = await Promise.all([
    prisma.pitch.findFirst({
      where: { campaignId, userId: creatorId },
      select: { id: true, status: true, campaign: { select: { submissionVersion: true } } },
    }),
    prisma.shortListedCreator.findFirst({ where: { campaignId, userId: creatorId }, select: { id: true } }),
  ]);
  // Only creators the client can see on the link
  const visible = shortlisted || (pitch && CLIENT_VISIBLE.includes(normalizePitchStatusForV4(pitch) ?? ''));
  if (!visible) throw new SheetApprovalError(404, 'Creator not found');
};

export const getLinkComments = async (token: string, creatorId: string) => {
  const link = await findUsableLink(token);
  await findCreatorUserId(link.campaignId, creatorId);
  return getLinkThread(link.campaignId, creatorId);
};

export const addLinkComment = async (token: string, creatorId: string, body: Record<string, unknown>) => {
  const link = await findUsableLink(token);
  await findCreatorUserId(link.campaignId, creatorId);

  const approverName = typeof body.approverName === 'string' ? body.approverName.trim().slice(0, NAME_MAX) : '';
  const approverEmail = typeof body.approverEmail === 'string' ? body.approverEmail.trim().toLowerCase() : '';
  if (!approverName) throw new SheetApprovalError(400, 'Approver name is required');
  if (!EMAIL_PATTERN.test(approverEmail)) throw new SheetApprovalError(400, 'A valid approver email is required');

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new SheetApprovalError(400, 'Write a comment first');
  if (text.length > NOTE_MAX) throw new SheetApprovalError(400, `Comments are limited to ${NOTE_MAX} characters`);

  return createLinkNote(link.campaignId, creatorId, { name: approverName, email: approverEmail }, text);
};

export const decide = async (token: string, pitchId: string, body: Record<string, unknown>) => {
  const link = await findUsableLink(token);

  const action = body.action as Action;
  if (!ACTIONS[action]) throw new SheetApprovalError(400, "action must be 'approve', 'reject', or 'maybe'");

  const approverName = typeof body.approverName === 'string' ? body.approverName.trim().slice(0, NAME_MAX) : '';
  const approverEmail = typeof body.approverEmail === 'string' ? body.approverEmail.trim().toLowerCase() : '';
  if (!approverName) throw new SheetApprovalError(400, 'Approver name is required');
  if (!EMAIL_PATTERN.test(approverEmail)) throw new SheetApprovalError(400, 'A valid approver email is required');

  const rawComment = typeof body.comment === 'string' ? body.comment.trim() : '';
  const comment = rawComment ? rawComment.slice(0, COMMENT_MAX) : null;

  // The link covers its whole campaign (no per-creator list), so the campaign check is what
  // keeps a token from deciding creators in other campaigns.
  const pitch = await prisma.pitch.findFirst({
    where: { id: pitchId, campaignId: link.campaignId },
    select: { status: true, user: { select: { name: true } } },
  });
  if (!pitch) throw new SheetApprovalError(404, 'Creator not found');
  // Approved, rejected and maybe are all final from the link (an admin can still change them).
  if (!LINK_DECIDABLE.includes(pitch.status as PitchStatus)) {
    throw new SheetApprovalError(409, `This creator has already been decided (${pitch?.status ?? 'unknown'}).`);
  }

  // The quick check above gives a clear message; this transaction is what stops two decisions that
  // arrive together. Losing the race rolls back the action record too, so only one is kept.
  let shortlistEvent;
  try {
    shortlistEvent = await prisma.$transaction(async (tx) => {
      const event = await applyApproverDecisionTx(tx, {
        pitchId,
        pitchStatus: ACTIONS[action],
        action,
        comment,
        fromStatuses: LINK_DECIDABLE,
      });
      await tx.sheetApprovalAction.create({
        data: { linkId: link.id, pitchId, action, approverName, approverEmail, comment },
      });
      return event;
    });
  } catch (error) {
    if (error instanceof ApproverDecisionConflictError) throw new SheetApprovalError(409, error.message);
    throw error;
  }

  if (shortlistEvent) onShortlisted(shortlistEvent.userId, shortlistEvent.campaignId);

  const creatorLabel = pitch.user?.name?.trim() || 'Creator';
  const verb = { approve: 'approved', reject: 'rejected', maybe: 'marked as maybe' }[action];
  await prisma.campaignLog
    .create({
      data: {
        campaignId: link.campaignId,
        message: `${creatorLabel} was ${verb} by ${approverName} <${approverEmail}> via approval link`,
        metadata: { pitchId, action, approverName, approverEmail, sheetApprovalLinkId: link.id },
      },
    })
    .catch((error) => console.error('Failed to write campaign log for sheet approval:', error));

  getIo()?.to(link.campaignId).emit('v3:pitch:status-updated', {
    pitchId,
    campaignId: link.campaignId,
    newStatus: ACTIONS[action],
    action,
    updatedAt: new Date().toISOString(),
  });

  return { pitchId, status: ACTIONS[action] };
};

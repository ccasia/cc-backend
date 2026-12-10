import crypto from 'crypto';
import jwt, { Secret } from 'jsonwebtoken';
import { SubmissionReviewLink, SubmissionReviewSettings, SubmissionReviewer, User } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { passphraseMatches } from './submission-review.passphrase';
import { v4OverviewSubmissionSelect } from '@services/submissionV4Service';
import { fetchCommentsForVideo } from '@services/submissionCommentService';
import { campaignHasClient } from '@utils/campaignFlow';
import { getIo } from '@configs/socket';
import { saveNotification } from '@controllers/notificationController';
import {
  CLIENT_REVIEW_STATUSES,
  ClientReviewActor,
  ClientReviewError,
  ClientReviewKind,
  CommentAuthorize,
  CreateCommentOptions,
  ReviewedSubmission,
  assertClientCampaignAccess,
  campaignFlowInclude,
  portalClientActor,
} from './submission-review.client.service';
import { VerifiedIdentity } from './submission-review.verification.service';

/**
 * Public (login-free) side of submission review links. Anyone with the URL can view; acting
 * needs a name + an email verified with a one-time code (submission-review.verification.service),
 * remembered in a signed httpOnly cookie that covers every link in that browser. A link's
 * switches and passphrase are its creator's in that campaign (SubmissionReviewSettings, shared by
 * all their links), and unlocking is remembered per those settings, so one passphrase entry opens
 * all of a creator's links. See SubmissionReviewLink / SubmissionReviewer.
 */

export const REVIEW_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days, renewed on each visit

/**
 * Which step of the flow link holders take part in, from whether the campaign has a client
 * (worked out on every request, so attaching a client later switches it):
 * - client: they stand in for the client — see what CS sent, comment (drafts until they
 *   request changes) and approve while it's with the client.
 * - admin: no client to send to, so they join the admin's review — see the creator's upload
 *   from PENDING_REVIEW and comment (published straight away; "Send to creator" forwards
 *   them with the admin's). No decisions.
 */
export type ReviewStage = 'client' | 'admin';

interface StagePolicy {
  visibleSubmissionStatuses: string[];
  /** Video versions shown; null = every version */
  visibleVideoStatuses: string[] | null;
  commentStatuses: string[];
  decisionStatuses: string[];
  /** Comments start as client drafts (published by "Request changes") */
  draftComments: boolean;
}

/**
 * Client stage matches the client portal (sections/.../submissions/v4/video-submission.jsx):
 * the submission only once it has reached the client, and only the video versions CS sent,
 * never a creator's new upload that CS hasn't vetted yet.
 */
const STAGE_POLICIES: Record<ReviewStage, StagePolicy> = {
  client: {
    visibleSubmissionStatuses: [
      'SENT_TO_CLIENT',
      'CLIENT_FEEDBACK',
      'CLIENT_APPROVED',
      'APPROVED',
      'REJECTED',
      'APPROVE_LINK',
      'POSTED',
    ],
    visibleVideoStatuses: ['SENT_TO_CLIENT', 'CLIENT_FEEDBACK', 'APPROVED'],
    commentStatuses: CLIENT_REVIEW_STATUSES,
    decisionStatuses: CLIENT_REVIEW_STATUSES,
    draftComments: true,
  },
  admin: {
    // Client statuses too, view-only: a campaign whose client was removed can have submissions
    // stuck mid client review, and their link shouldn't say "not ready" forever
    visibleSubmissionStatuses: [
      'PENDING_REVIEW',
      'CHANGES_REQUIRED',
      'SENT_TO_CLIENT',
      'CLIENT_FEEDBACK',
      'CLIENT_APPROVED',
      'APPROVED',
      'REJECTED',
      'APPROVE_LINK',
      'POSTED',
    ],
    visibleVideoStatuses: null,
    commentStatuses: ['PENDING_REVIEW'],
    decisionStatuses: [],
    draftComments: false,
  },
};

export type ResolvedReviewLink = SubmissionReviewLink & {
  settings: SubmissionReviewSettings;
  submission: { id: string; campaignId: string; status: ReviewedSubmission['status']; userId: string };
  stage: ReviewStage;
};

const policyOf = (link: ResolvedReviewLink) => STAGE_POLICIES[link.stage];

/**
 * What the per-link cookie remembers. (Cookies from before email verification also carry a
 * reviewerId; it's ignored, so those reviewers verify on their next action.)
 */
interface ReviewCookiePayload {
  /** The creator settings this unlock is for (their passphrase covers all their links) */
  settingsId: string;
  /** Fingerprint of the stored passphrase the browser unlocked with; stale once it changes. */
  unlocked?: string;
}

export interface ReviewSession {
  unlocked: boolean;
  /** The email this browser has proven: by code (verified cookie, any link), or by signing in */
  verified: VerifiedIdentity | null;
  /** verified came from a signed-in account: not written to the verified cookie */
  verifiedByAccount: boolean;
  /** That email's reviewer on this link, once it has one (see ensureReviewer) */
  reviewer: ReviewerWithUser | null;
}

const cookieSecret = () => {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not set');
  return secret as Secret;
};

/** Per creator settings, not per link: unlocking one of a creator's links unlocks them all. */
export const reviewCookieName = (link: ResolvedReviewLink) => `srl_${link.settingsId}`;

export const reviewCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.CROSS_SITE_COOKIES === 'true' || process.env.NODE_ENV === 'production',
  sameSite: (process.env.CROSS_SITE_COOKIES === 'true' ? 'none' : 'lax') as 'none' | 'lax',
  maxAge: REVIEW_COOKIE_MAX_AGE_MS,
  path: '/',
});

// Of the stored (encrypted) value, which is new each time it's set
const passphraseFingerprint = (passphraseEncrypted: string) =>
  crypto.createHash('sha256').update(passphraseEncrypted).digest('hex').slice(0, 16);

export const signReviewCookie = (payload: ReviewCookiePayload) =>
  jwt.sign(payload, cookieSecret(), { expiresIn: Math.floor(REVIEW_COOKIE_MAX_AGE_MS / 1000) });

const readReviewCookie = (raw: string | undefined, settingsId: string): ReviewCookiePayload | null => {
  if (!raw) return null;
  try {
    const payload = jwt.verify(raw, cookieSecret()) as ReviewCookiePayload;
    return payload.settingsId === settingsId ? payload : null;
  } catch {
    return null;
  }
};

/** Loads an active link by token: 404 when unknown, 410 when revoked. */
export const resolveReviewLink = async (token: string): Promise<ResolvedReviewLink> => {
  const found = await prisma.submissionReviewLink.findUnique({
    where: { token },
    include: {
      settings: true,
      submission: {
        select: {
          id: true,
          campaignId: true,
          status: true,
          userId: true,
          campaign: { select: campaignFlowInclude },
        },
      },
    },
  });

  if (!found) throw new ClientReviewError(404, { message: 'This review link does not exist' });
  if (found.revokedAt) throw new ClientReviewError(410, { message: 'This review link has been turned off' });

  const {
    submission: { campaign, ...submission },
    ...link
  } = found;
  return { ...link, submission, stage: campaignHasClient(campaign) ? 'client' : 'admin' };
};

/** Reads the browser's state for this link: its link cookie, plus who it has verified as. */
export const readReviewSession = async (
  link: ResolvedReviewLink,
  rawCookie: string | undefined,
  verified: VerifiedIdentity | null,
): Promise<ReviewSession> => {
  const payload = readReviewCookie(rawCookie, link.settingsId);

  const unlocked =
    link.settings.passphraseEncrypted === null ||
    (payload?.unlocked !== undefined && payload.unlocked === passphraseFingerprint(link.settings.passphraseEncrypted));

  const reviewer = verified
    ? await prisma.submissionReviewer.findUnique({
        where: { linkId_email: { linkId: link.id, email: verified.email } },
        include: { user: true },
      })
    : null;

  return { unlocked, verified, verifiedByAccount: false, reviewer };
};

/** Cookie value carrying the session forward (re-signed so the 7 days roll). */
export const sessionCookieValue = (link: ResolvedReviewLink, session: ReviewSession) =>
  signReviewCookie({
    settingsId: link.settingsId,
    ...(link.settings.passphraseEncrypted && session.unlocked
      ? { unlocked: passphraseFingerprint(link.settings.passphraseEncrypted) }
      : {}),
  });

export const unlockReviewLink = async (link: ResolvedReviewLink, passphrase: unknown) => {
  const stored = link.settings.passphraseEncrypted;
  if (!stored) return true;
  if (typeof passphrase !== 'string' || !passphrase.trim()) return false;
  return passphraseMatches(stored, passphrase.trim());
};

/** Who a reviewer appears as on comments. photo undefined leaves the reviewer's as it is. */
export interface ReviewerProfile {
  name: string;
  photo?: string | null;
}

type AccountForPhoto = Pick<User, 'role' | 'photoURL'> & {
  client?: { company: { logo: string | null } | null } | null;
};

/** The picture the platform shows for an account: a client's company logo, else their photo. */
const accountPhoto = (user: AccountForPhoto) =>
  (user.role === 'client' ? user.client?.company?.logo : null) || user.photoURL || null;

const accountPhotoSelect = { role: true, photoURL: true, client: { select: { company: { select: { logo: true } } } } };

/**
 * How an email reviews, whatever name was typed when verifying: as its platform account (name
 * and picture) if it has one, else under the name it first reviewed under on any link. One
 * email keeps one name, so verifying again under another can't rename comments already left.
 */
const reviewerIdentity = async ({ email, name }: VerifiedIdentity): Promise<ReviewerProfile & { email: string }> => {
  const account = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' }, status: { notIn: ['deleted', 'guest'] } },
    select: { name: true, ...accountPhotoSelect },
  });
  const accountName = account?.name?.trim();
  if (account && accountName) return { email, name: accountName, photo: accountPhoto(account) };

  const first = await prisma.submissionReviewer.findFirst({
    where: { email },
    orderBy: { createdAt: 'asc' },
    select: { name: true },
  });
  return { email, name: first?.name ?? name };
};

/**
 * Finds or creates the reviewer for (link, verified email). A new reviewer gets its own guest
 * User (status guest, role client, unroutable placeholder email, no password) so comments and
 * feedback have an author. A verified email that belongs to a client with access to the
 * campaign never gets here: that client acts as their own account (resolveReviewViewer).
 */
export const upsertReviewer = async (link: ResolvedReviewLink, identity: VerifiedIdentity) => {
  const { name, email, photo } = await reviewerIdentity(identity);
  const existing = await prisma.submissionReviewer.findUnique({
    where: { linkId_email: { linkId: link.id, email } },
  });

  if (existing) {
    return prisma.submissionReviewer.update({
      where: { id: existing.id },
      data: { name, lastSeenAt: new Date(), user: { update: { name, photoURL: photo } } },
      include: { user: true },
    });
  }

  try {
    return await prisma.submissionReviewer.create({
      data: {
        name,
        email,
        link: { connect: { id: link.id } },
        user: {
          create: {
            name,
            photoURL: photo ?? null,
            email: `review-guest-${crypto.randomUUID()}@guest.invalid`,
            role: 'client',
            status: 'guest',
            password: null,
          },
        },
      },
      include: { user: true },
    });
  } catch (error: any) {
    // Same email identified twice at once: use the one that won
    if (error?.code === 'P2002') {
      return prisma.submissionReviewer.findUniqueOrThrow({
        where: { linkId_email: { linkId: link.id, email } },
        include: { user: true },
      });
    }
    throw error;
  }
};

type ReviewerWithUser = SubmissionReviewer & { user: User };

/**
 * A signed-in account's reviewer appears as the account (name and picture), even if this
 * email reviewed under another name before; the comments it already left follow.
 */
export const syncReviewerProfile = async (
  reviewer: ReviewerWithUser,
  { name, photo = null }: ReviewerProfile,
): Promise<ReviewerWithUser> =>
  reviewer.name === name && reviewer.user.name === name && reviewer.user.photoURL === photo
    ? reviewer
    : prisma.submissionReviewer.update({
        where: { id: reviewer.id },
        data: { name, user: { update: { name, photoURL: photo } } },
        include: { user: true },
      });

/** A verified browser on a link it hasn't acted on yet gets its reviewer there, no new code. */
export const ensureReviewer = async (link: ResolvedReviewLink, session: ReviewSession) => {
  if (!session.reviewer && session.verified) session.reviewer = await upsertReviewer(link, session.verified);
  return session.reviewer;
};

export const reviewPermissions = (link: ResolvedReviewLink) => {
  const policy = policyOf(link);
  return {
    canComment: link.settings.allowComments && policy.commentStatuses.includes(link.submission.status),
    canDecide: link.settings.allowApprovals && policy.decisionStatuses.includes(link.submission.status),
  };
};

/** Options for createSubmissionComment from a review link. */
export const reviewLinkCommentOptions = (link: ResolvedReviewLink) => {
  const policy = policyOf(link);
  return {
    drawStatuses: policy.commentStatuses,
    ...(policy.draftComments ? {} : { isClientDraft: false }),
  };
};

/** Throws unless this link may perform `kind` on `submission` right now. */
const assertLinkMayAct = (link: ResolvedReviewLink, submission: ReviewedSubmission, kind: ClientReviewKind) => {
  if (submission.id !== link.submissionId) {
    throw new ClientReviewError(403, { message: 'This review link is for a different submission' });
  }
  const policy = policyOf(link);
  if (kind === 'decision' && policy.decisionStatuses.length === 0) {
    throw new ClientReviewError(403, { message: 'Approvals are not part of this review link' });
  }
  const statuses = kind === 'decision' ? policy.decisionStatuses : policy.commentStatuses;
  if (!statuses.includes(submission.status)) {
    throw new ClientReviewError(403, { message: 'This submission is not open for review right now' });
  }
  if (kind === 'comment' && !link.settings.allowComments) {
    throw new ClientReviewError(403, { message: 'Comments are turned off for this review link' });
  }
  if (kind === 'decision' && !link.settings.allowApprovals) {
    throw new ClientReviewError(403, { message: 'Approvals are turned off for this review link' });
  }
};

/** Actor for a reviewer acting through a review link. */
export const reviewLinkActor = (link: ResolvedReviewLink, reviewer: SubmissionReviewer): ClientReviewActor => ({
  userId: reviewer.userId,
  source: 'reviewLink',
  displayName: reviewer.name,
  logName: `${reviewer.name} <${reviewer.email}>`,
  logSuffix: ' via review link',
  completionAdminId: link.createdById,
  authorize: async (submission, kind) => assertLinkMayAct(link, submission, kind),
});

export const reviewLinkCommentAuthorize = (link: ResolvedReviewLink) => async (submission: ReviewedSubmission) =>
  assertLinkMayAct(link, submission, 'comment');

const isSubmissionVisible = (link: ResolvedReviewLink, status: string) =>
  policyOf(link).visibleSubmissionStatuses.includes(status);

const isVideoVisible = (link: ResolvedReviewLink, status: string) => {
  const statuses = policyOf(link).visibleVideoStatuses;
  return statuses === null || statuses.includes(status);
};

const visibleVideoIds = async (link: ResolvedReviewLink) => {
  const videos = await prisma.video.findMany({
    where: { submissionId: link.submissionId },
    select: { id: true, status: true },
  });
  return new Set(videos.filter((v) => isVideoVisible(link, v.status)).map((v) => v.id));
};

/** The submission in SubmissionViewer's shape, plus what the public page needs around it. */
// ----------------------------------------------------------------------
// Signed-in members: someone logged in to the platform with access to the campaign acts as
// themselves instead of as a guest. Admins (superadmins, or admins on the campaign) get the
// dashboard's admin viewer on the page; clients with portal access act through these routes
// with their own account, as in the portal. Members skip the passphrase and the link's
// switches, which only govern guests. Anyone else signed in is a guest like everyone else.
// A client who verifies the email on their account counts as signed in here (viaEmail).

export interface ReviewMember {
  kind: 'admin' | 'client';
  user: User;
  clientId: string | null;
  /** Not signed in: a client recognised by the email this browser verified */
  viaEmail: boolean;
}

export interface ReviewViewer {
  member: ReviewMember | null;
  /** Logged in, but without access to this campaign: reviewing as a guest */
  signedInWithoutAccess: boolean;
  /**
   * That signed-in guest's account name + email. Signing in already proved the email, so they
   * review under it without an emailed code.
   */
  account: (VerifiedIdentity & { photo: string | null }) | null;
}

const GUEST_VIEWER: ReviewViewer = { member: null, signedInWithoutAccess: false, account: null };

const accountIdentity = (user: User & AccountForPhoto): ReviewViewer['account'] =>
  user.email
    ? {
        email: user.email.toLowerCase(),
        name: user.name?.trim() || user.email.split('@')[0],
        photo: accountPhoto(user),
      }
    : null;

/**
 * A client with portal access to this campaign whose account email this browser verified:
 * acts as that account. Only on a campaign with a client, as for signed-in clients.
 */
const verifiedClientMember = async (link: ResolvedReviewLink, email: string): Promise<ReviewMember | null> => {
  if (link.stage !== 'client') return null;

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' }, role: 'client', status: { not: 'deleted' } },
    include: { client: { select: { id: true } } },
  });
  if (!user) return null;

  const { client, ...plainUser } = user;
  try {
    await assertClientCampaignAccess(user.id, client?.id ?? null, link.submission.campaignId);
    return { kind: 'client', user: plainUser, clientId: client?.id ?? null, viaEmail: true };
  } catch (error) {
    if (error instanceof ClientReviewError) return null;
    throw error;
  }
};

/**
 * Who is viewing: a signed-in member first, else a client recognised by their verified email,
 * else a guest (noting whether they're signed in to an account without access).
 */
export const resolveReviewViewer = async (
  link: ResolvedReviewLink,
  userId: string | undefined,
  verified: VerifiedIdentity | null,
): Promise<ReviewViewer> => {
  const signedIn = userId ? await signedInViewer(link, userId) : GUEST_VIEWER;
  if (signedIn.member || !verified) return signedIn;

  const member = await verifiedClientMember(link, verified.email);
  return member ? { member, signedInWithoutAccess: false, account: null } : signedIn;
};

/** Whoever is signed in to the platform, and whether they count as a member here. */
const signedInViewer = async (link: ResolvedReviewLink, userId: string): Promise<ReviewViewer> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      admin: { select: { mode: true } },
      client: { select: { id: true, company: { select: { logo: true } } } },
    },
  });
  if (!user || user.status === 'deleted') return GUEST_VIEWER;

  const { admin, client, ...plainUser } = user;
  const campaignId = link.submission.campaignId;

  if (user.role === 'admin' || user.role === 'superadmin') {
    // Superadmins see every campaign, as in isAdmin
    const isSuperadmin = user.role === 'superadmin' || ['god', 'advanced'].includes(admin?.mode ?? '');
    const onCampaign =
      isSuperadmin ||
      (await prisma.campaignAdmin.findUnique({
        where: { adminId_campaignId: { adminId: user.id, campaignId } },
        select: { adminId: true },
      })) !== null;
    return onCampaign
      ? {
          member: { kind: 'admin', user: plainUser, clientId: null, viaEmail: false },
          signedInWithoutAccess: false,
          account: null,
        }
      : { member: null, signedInWithoutAccess: true, account: accountIdentity({ ...plainUser, client }) };
  }

  // A client only has a part to play on a campaign with a client
  if (user.role === 'client' && link.stage === 'client') {
    try {
      await assertClientCampaignAccess(user.id, client?.id ?? null, campaignId);
      return {
        member: { kind: 'client', user: plainUser, clientId: client?.id ?? null, viaEmail: false },
        signedInWithoutAccess: false,
        account: null,
      };
    } catch (error) {
      if (!(error instanceof ClientReviewError)) throw error;
    }
  }

  return { member: null, signedInWithoutAccess: true, account: accountIdentity({ ...plainUser, client }) };
};

/** A client member acts as in the portal: whenever it's with the client, switches aside. */
const memberPermissions = (link: ResolvedReviewLink) => {
  const withClient = CLIENT_REVIEW_STATUSES.includes(link.submission.status);
  return { canComment: withClient, canDecide: withClient };
};

/** Who an action on the link is performed as, and the rules it runs under. */
export interface ReviewActing {
  user: User;
  actor: ClientReviewActor;
  commentAuthorize: CommentAuthorize;
  commentOptions: CreateCommentOptions;
  /** Set for guests: their comments on a campaign without a client notify the admins */
  guestName: string | null;
}

export const reviewActing = async (
  link: ResolvedReviewLink,
  session: ReviewSession,
  viewer: ReviewViewer,
): Promise<ReviewActing> => {
  const { member } = viewer;

  if (member?.kind === 'client') {
    const portal = await portalClientActor(member.user.id);
    // Portal rules, but only on the link's submission
    const authorize = async (submission: ReviewedSubmission) => {
      if (submission.id !== link.submissionId) {
        throw new ClientReviewError(403, { message: 'This review link is for a different submission' });
      }
      await assertClientCampaignAccess(member.user.id, member.clientId, submission.campaignId);
    };
    return {
      user: member.user,
      actor: { ...portal, logSuffix: ' via review link', authorize },
      commentAuthorize: authorize,
      commentOptions: {},
      guestName: null,
    };
  }

  const reviewer = await ensureReviewer(link, session);
  if (!reviewer) {
    throw new ClientReviewError(401, { message: 'Please confirm your email first', identityRequired: true });
  }
  void touchReviewer(reviewer.id);
  return {
    user: reviewer.user,
    actor: reviewLinkActor(link, reviewer),
    commentAuthorize: reviewLinkCommentAuthorize(link),
    commentOptions: reviewLinkCommentOptions(link),
    guestName: reviewer.name,
  };
};

export const getPublicReview = async (
  link: ResolvedReviewLink,
  session: ReviewSession,
  viewer: ReviewViewer = GUEST_VIEWER,
) => {
  // `admin` names the staff member who added a posting link: internal, not for the public page
  const select = { ...v4OverviewSubmissionSelect(link.submission.campaignId), admin: false } as const;

  const [found, campaign] = await Promise.all([
    prisma.submission.findUnique({ where: { id: link.submissionId }, select }),
    prisma.campaign.findUnique({
      where: { id: link.submission.campaignId },
      select: { name: true, company: { select: { name: true, logo: true } } },
    }),
  ]);

  const visible = found !== null && isSubmissionVisible(link, found.status);

  // Not with the client yet: who and what it is, but no media
  const submission =
    found && !visible
      ? { ...found, caption: null, content: null, videos: [], video: [], photos: [], rawFootages: [] }
      : found && { ...found, video: found.video.filter((v) => isVideoVisible(link, v.status)) };

  // A member's picture as the platform shows it; a client member's company is the campaign's
  const memberPhoto =
    viewer.member &&
    ((viewer.member.kind === 'client' ? campaign?.company?.logo : null) || viewer.member.user.photoURL || null);

  return {
    submission,
    visible,
    stage: link.stage,
    campaign: {
      name: campaign?.name ?? null,
      companyName: campaign?.company?.name ?? null,
      logo: campaign?.company?.logo ?? null,
    },
    link: { allowComments: link.settings.allowComments, allowApprovals: link.settings.allowApprovals },
    permissions: viewer.member?.kind === 'client' ? memberPermissions(link) : reviewPermissions(link),
    // Who comments are by: the signed-in client, else the guest who gave their name
    reviewer:
      viewer.member?.kind === 'client'
        ? {
            id: null,
            userId: viewer.member.user.id,
            name: viewer.member.user.name,
            email: viewer.member.user.email,
            photo: memberPhoto,
          }
        : session.reviewer
          ? {
              id: session.reviewer.id,
              userId: session.reviewer.userId,
              name: session.reviewer.name,
              email: session.reviewer.email,
              photo: session.reviewer.user.photoURL,
            }
          : null,
    member: viewer.member
      ? {
          role: viewer.member.kind,
          userId: viewer.member.user.id,
          name: viewer.member.user.name,
          viaEmail: viewer.member.viaEmail,
          photo: memberPhoto,
        }
      : null,
    signedInWithoutAccess: viewer.signedInWithoutAccess,
  };
};

/**
 * Comments as a portal client sees them (admin + client comments, client drafts included,
 * original text), limited to what the page shows: nothing before the submission is visible
 * to the link, and only threads on the video versions it shows.
 */
export const getPublicComments = async (
  link: ResolvedReviewLink,
  videoId: string | undefined,
  includeDeleted: boolean,
) => {
  if (!isSubmissionVisible(link, link.submission.status)) return [];

  const shownVideoIds = await visibleVideoIds(link);
  if (videoId && !shownVideoIds.has(videoId)) return [];

  const comments = await fetchCommentsForVideo(
    link.submissionId,
    videoId,
    { in: ['admin', 'superadmin', 'finance', 'client'] },
    false,
    false,
    includeDeleted,
  );

  return videoId ? comments : comments.filter((c: any) => !c.videoId || shownVideoIds.has(c.videoId));
};

const REVIEW_LINK_COMMENT_TITLE = '💬 Review link feedback';

/**
 * On a campaign without a client ('admin' stage), link comments are published straight away,
 * with no "Request changes" to tell anyone. Notifies the campaign's admins (and whoever made
 * the link): one unread notification per admin per submission, updated as more comments come
 * in. Client-stage comments are drafts, announced when the reviewer requests changes.
 * Never throws.
 */
export const notifyAdminsOfReviewLinkComment = async (link: ResolvedReviewLink, reviewerName: string) => {
  if (link.stage !== 'admin') return;

  try {
    const submission = await prisma.submission.findUnique({
      where: { id: link.submissionId },
      select: {
        user: { select: { name: true } },
        campaign: {
          select: {
            id: true,
            name: true,
            campaignAdmin: { select: { admin: { select: { userId: true, user: { select: { role: true } } } } } },
          },
        },
      },
    });
    if (!submission) return;

    const { campaign } = submission;
    const adminUserIds = new Set([
      link.createdById,
      ...campaign.campaignAdmin.filter((ca) => ca.admin.user.role === 'admin').map((ca) => ca.admin.userId),
    ]);
    const message = `${reviewerName} left feedback on ${submission.user?.name ?? 'a creator'}'s draft for ${campaign.name} via review link`;

    for (const userId of adminUserIds) {
      const existing = await prisma.userNotification.findFirst({
        where: {
          userId,
          read: false,
          notification: { title: REVIEW_LINK_COMMENT_TITLE, submissionId: link.submissionId },
        },
        include: { notification: true },
      });

      if (existing) {
        const notification = await prisma.notification.update({
          where: { id: existing.notification.id },
          data: { message, createdAt: new Date() },
        });
        getIo()?.to(userId).emit('notification', notification);
      } else {
        const notification = await saveNotification({
          userId,
          title: REVIEW_LINK_COMMENT_TITLE,
          message,
          entity: 'Draft',
          entityId: campaign.id,
          submissionId: link.submissionId,
          sendPush: false,
        });
        getIo()?.to(userId).emit('notification', notification);
      }
    }
  } catch (error) {
    console.error('[reviewLink] failed to notify admins of a comment', error);
  }
};

export const touchReviewer = (reviewerId: string) =>
  prisma.submissionReviewer
    .update({ where: { id: reviewerId }, data: { lastSeenAt: new Date() } })
    .catch(() => undefined);

const parseCookieHeader = (header: string | undefined): Record<string, string> => {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    try {
      cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // Malformed value: ignore that cookie
    }
  }
  return cookies;
};

/**
 * Socket.IO handshake for a review page: `auth: { reviewToken }`. Returns the submission the
 * socket may watch (its only room). Locked passphrase links need the unlocked cookie, which the
 * browser sends with the same-origin handshake.
 */
export const authorizeReviewSocket = async (reviewToken: string, cookieHeader: string | undefined) => {
  const link = await resolveReviewLink(reviewToken);
  // Only the passphrase matters here, not who the browser is
  const session = await readReviewSession(link, parseCookieHeader(cookieHeader)[reviewCookieName(link)], null);
  if (!session.unlocked) throw new ClientReviewError(401, { message: 'This review link needs a passphrase' });
  return link.submissionId;
};

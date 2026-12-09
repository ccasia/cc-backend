import { Request, Response } from 'express';
import {
  ClientReviewError,
  createSubmissionComment,
  decideContentAsClient,
  decideSubmissionAsClient,
  deleteOwnClientComment,
  toggleCommentAgreement,
} from './submission-review.client.service';
import {
  ensureReviewer,
  getPublicComments,
  getPublicReview,
  notifyAdminsOfReviewLinkComment,
  resolveReviewViewer,
  reviewCookieName,
  reviewCookieOptions,
  reviewActing,
  sessionCookieValue,
  unlockReviewLink,
  upsertReviewer,
} from './submission-review.service';
import {
  VERIFIED_COOKIE_MAX_AGE_MS,
  VERIFIED_COOKIE_NAME,
  sendReviewCode,
  signVerifiedCookie,
  verifyReviewCode,
} from './submission-review.verification.service';
import { reviewLinkOf, reviewSessionOf, reviewViewerOf } from './submission-review.middleware';

/**
 * Public (login-free) submission review: GET/POST /submission-review/:token/...
 * Guards live in submission-review.middleware; review logic in submission-review.client.service.
 */

const sendError = (res: Response, error: unknown, action: string) => {
  if (error instanceof ClientReviewError) return res.status(error.status).json(error.body);
  console.error(`Error ${action} via submission review link:`, error);
  return res.status(500).json({ message: `Failed to ${action}` });
};

/** Re-signs this browser's cookies so their lifetimes roll from the latest visit. */
const writeSessionCookie = (res: Response) => {
  const link = reviewLinkOf(res);
  const session = reviewSessionOf(res);
  res.cookie(reviewCookieName(link.id), sessionCookieValue(link, session), reviewCookieOptions());
  // Only a code proves an email for later visits; a signed-in account proves it while signed in
  if (session.verified && !session.verifiedByAccount) {
    res.cookie(VERIFIED_COOKIE_NAME, signVerifiedCookie(session.verified), {
      ...reviewCookieOptions(),
      maxAge: VERIFIED_COOKIE_MAX_AGE_MS,
    });
  }
};

/** Who this request acts as: the signed-in client member, else the guest reviewer. */
const actingFor = (res: Response) => reviewActing(reviewLinkOf(res), reviewSessionOf(res), reviewViewerOf(res));

// GET /submission-review/:token
export const getReview = async (_req: Request, res: Response) => {
  try {
    const link = reviewLinkOf(res);
    const session = reviewSessionOf(res);
    const viewer = reviewViewerOf(res);

    // Members skip the passphrase; marking this browser unlocked also lets the page's socket in
    if (viewer.member) session.unlocked = true;

    if (!session.unlocked) {
      return res.status(401).json({ message: 'This review link needs a passphrase', passphraseRequired: true });
    }

    // Verified on another link: they're known here too, without a new code
    if (!viewer.member) await ensureReviewer(link, session);

    writeSessionCookie(res);
    return res.status(200).json(await getPublicReview(link, session, viewer));
  } catch (error) {
    return sendError(res, error, 'load the review');
  }
};

// POST /submission-review/:token/unlock — { passphrase }
export const unlockReview = async (req: Request, res: Response) => {
  try {
    const link = reviewLinkOf(res);
    if (!(await unlockReviewLink(link, req.body?.passphrase))) {
      return res.status(401).json({ message: 'Incorrect passphrase', passphraseRequired: true });
    }

    reviewSessionOf(res).unlocked = true;
    writeSessionCookie(res);
    return res.status(200).json({ unlocked: true });
  } catch (error) {
    return sendError(res, error, 'unlock the review link');
  }
};

// POST /submission-review/:token/identify — { name, email }: emails a 6-digit code (also resends)
export const identifyReview = async (req: Request, res: Response) => {
  try {
    const sent = await sendReviewCode(req.body?.name, req.body?.email);
    return res.status(200).json({ codeSent: true, ...sent });
  } catch (error) {
    return sendError(res, error, 'send your code');
  }
};

// POST /submission-review/:token/verify — { email, code }: proves the email, for every link
export const verifyReview = async (req: Request, res: Response) => {
  try {
    const link = reviewLinkOf(res);
    const session = reviewSessionOf(res);
    const identity = await verifyReviewCode(req.body?.email, req.body?.code);

    session.verified = identity;
    session.verifiedByAccount = false;
    // A client with access acts as their account; anyone else is this link's reviewer
    const viewer = await resolveReviewViewer(link, req.session?.userid, identity);
    session.reviewer = viewer.member ? null : await upsertReviewer(link, identity);

    writeSessionCookie(res);
    return res.status(200).json({ verified: true });
  } catch (error) {
    return sendError(res, error, 'check your code');
  }
};

// GET /submission-review/:token/comments?videoId=&includeDeleted=
export const getReviewComments = async (req: Request, res: Response) => {
  try {
    const { videoId, includeDeleted } = req.query;
    const comments = await getPublicComments(
      reviewLinkOf(res),
      typeof videoId === 'string' ? videoId : undefined,
      includeDeleted === '1' || includeDeleted === 'true',
    );
    return res.status(200).json(comments);
  } catch (error) {
    return sendError(res, error, 'load comments');
  }
};

// POST /submission-review/:token/decision — { action: approve | request_changes, feedback?, reasons?, videoId? }
export const decideReview = async (req: Request, res: Response) => {
  try {
    const link = reviewLinkOf(res);
    const { actor } = await actingFor(res);
    // The link's submission, never one named in the body
    const body = await decideSubmissionAsClient({ ...(req.body ?? {}), submissionId: link.submissionId }, actor);
    return res.status(200).json(body);
  } catch (error) {
    return sendError(res, error, 'submit your decision');
  }
};

const decideContent = (decision: 'approve' | 'request_changes') => async (req: Request, res: Response) => {
  try {
    const { actor } = await actingFor(res);
    return res.status(200).json(await decideContentAsClient(decision, req.body ?? {}, actor));
  } catch (error) {
    return sendError(res, error, decision === 'approve' ? 'approve content' : 'request changes');
  }
};

// PATCH /submission-review/:token/content/approve — { contentType, contentId, feedback? }
export const approveReviewContent = decideContent('approve');

// PATCH /submission-review/:token/content/request-changes — { contentType, contentId, feedback, reasons? }
export const requestChangesReviewContent = decideContent('request_changes');

// POST /submission-review/:token/comments — { text, timestamp?, videoId?, parentId?, isClientDraft?, annotation? }
export const createReviewComment = async (req: Request, res: Response) => {
  try {
    const link = reviewLinkOf(res);
    const acting = await actingFor(res);
    const comment = await createSubmissionComment(
      acting.user,
      link.submissionId,
      req.body ?? {},
      acting.commentAuthorize,
      acting.commentOptions,
    );
    if (acting.guestName) void notifyAdminsOfReviewLinkComment(link, acting.guestName);
    return res.status(201).json(comment);
  } catch (error) {
    return sendError(res, error, 'add your comment');
  }
};

// POST /submission-review/:token/comments/:commentId/agree
export const toggleReviewCommentAgree = async (req: Request, res: Response) => {
  try {
    const acting = await actingFor(res);
    const result = await toggleCommentAgreement(req.params.commentId, acting.user.id, acting.commentAuthorize);
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error, 'update agreement');
  }
};

// DELETE /submission-review/:token/comments/:commentId — own comments only
export const deleteReviewComment = async (req: Request, res: Response) => {
  try {
    const acting = await actingFor(res);
    const result = await deleteOwnClientComment(req.params.commentId, acting.user.id, acting.commentAuthorize);
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error, 'delete your comment');
  }
};

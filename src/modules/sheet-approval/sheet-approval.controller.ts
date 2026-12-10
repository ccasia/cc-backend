import { Request, Response } from 'express';
import {
  SheetApprovalError,
  addLinkComment,
  findUsableLink,
  getOrCreateLink,
  getLinkComments,
  decide,
  getPublicSheet,
  listLinks,
  revokeLink,
} from './sheet-approval.service';
import { ClientReviewError } from '../submission-review/submission-review.client.service';
import { reviewCookieOptions } from '../submission-review/submission-review.service';
import {
  VERIFIED_COOKIE_MAX_AGE_MS,
  VERIFIED_COOKIE_NAME,
  VerifiedIdentity,
  readVerifiedCookie,
  sendReviewCode,
  signVerifiedCookie,
  verifyReviewCode,
} from '../submission-review/submission-review.verification.service';

const CODE_EMAIL_INTRO = 'Enter this code to confirm your email and review the creators you were sent';

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof SheetApprovalError) return res.status(error.status).json({ message: error.message });
  // From the shared email-code service (validation, rate limits, wrong / expired code)
  if (error instanceof ClientReviewError) return res.status(error.status).json(error.body);
  console.error(`${fallback}:`, error);
  return res.status(500).json({ message: fallback });
};

/**
 * Who this browser has proven to be with an emailed code. Same signed cookie as submission review
 * links, so a client who verified on one doesn't need another code on the other.
 */
const verifiedApprover = (req: Request) => readVerifiedCookie(req.cookies?.[VERIFIED_COOKIE_NAME]);

/** Writes (or re-signs, so the 7 days roll from the latest visit) the verified-email cookie. */
const writeVerifiedCookie = (res: Response, identity: VerifiedIdentity) => {
  res.cookie(VERIFIED_COOKIE_NAME, signVerifiedCookie(identity), {
    ...reviewCookieOptions(),
    maxAge: VERIFIED_COOKIE_MAX_AGE_MS,
  });
};

/** Acting needs a verified email; the page asks for one and retries. */
const requireApprover = (req: Request, res: Response) => {
  const approver = verifiedApprover(req);
  if (!approver) {
    res.status(401).json({ message: 'Please confirm your email first', identityRequired: true });
    return null;
  }
  return approver;
};

// Admin

export const listLinksHandler = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await listLinks(req.params.campaignId));
  } catch (error) {
    return handleError(res, error, 'Error loading approval links');
  }
};

export const createLinkHandler = async (req: Request, res: Response) => {
  try {
    // Returns the campaign's open link (or a new one); no creators to pick.
    return res.status(200).json(await getOrCreateLink(req.params.campaignId, req.userId as string));
  } catch (error) {
    return handleError(res, error, 'Error creating approval link');
  }
};

export const revokeLinkHandler = async (req: Request, res: Response) => {
  try {
    await revokeLink(req.params.campaignId, req.params.linkId);
    return res.status(204).send();
  } catch (error) {
    return handleError(res, error, 'Error turning off approval link');
  }
};

// Public

export const getPublicSheetHandler = async (req: Request, res: Response) => {
  try {
    const sheet = await getPublicSheet(req.params.token);
    const approver = verifiedApprover(req);
    if (approver) writeVerifiedCookie(res, approver);
    return res.status(200).json({ ...sheet, approver });
  } catch (error) {
    return handleError(res, error, 'Error loading approval link');
  }
};

// POST /public/sheet-approval/:token/identify — { name, email }: emails a 6-digit code (also resends)
export const identifyHandler = async (req: Request, res: Response) => {
  try {
    await findUsableLink(req.params.token);
    const sent = await sendReviewCode(req.body?.name, req.body?.email, CODE_EMAIL_INTRO);
    return res.status(200).json({ codeSent: true, ...sent });
  } catch (error) {
    return handleError(res, error, 'Error sending your code');
  }
};

// POST /public/sheet-approval/:token/verify — { email, code }: proves the email for this browser
export const verifyHandler = async (req: Request, res: Response) => {
  try {
    await findUsableLink(req.params.token);
    const identity = await verifyReviewCode(req.body?.email, req.body?.code);
    writeVerifiedCookie(res, identity);
    return res.status(200).json({ verified: true, approver: identity });
  } catch (error) {
    return handleError(res, error, 'Error checking your code');
  }
};

export const getCommentsHandler = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await getLinkComments(req.params.token, req.params.creatorId));
  } catch (error) {
    return handleError(res, error, 'Error loading comments');
  }
};

export const addCommentHandler = async (req: Request, res: Response) => {
  const approver = requireApprover(req, res);
  if (!approver) return undefined;
  try {
    return res.status(201).json(await addLinkComment(req.params.token, req.params.creatorId, req.body ?? {}, approver));
  } catch (error) {
    return handleError(res, error, 'Error saving comment');
  }
};

export const decideHandler = async (req: Request, res: Response) => {
  const approver = requireApprover(req, res);
  if (!approver) return undefined;
  try {
    return res.status(200).json(await decide(req.params.token, req.params.pitchId, req.body ?? {}, approver));
  } catch (error) {
    return handleError(res, error, 'Error saving decision');
  }
};

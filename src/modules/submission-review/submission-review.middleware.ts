import { NextFunction, Request, Response } from 'express';
import { ClientReviewError } from './submission-review.client.service';
import {
  ResolvedReviewLink,
  ReviewSession,
  ReviewViewer,
  ensureReviewer,
  syncReviewerProfile,
  readReviewSession,
  resolveReviewLink,
  resolveReviewViewer,
  reviewCookieName,
} from './submission-review.service';
import { VERIFIED_COOKIE_NAME, readVerifiedCookie } from './submission-review.verification.service';

/**
 * Guards for the public /submission-review/:token routes. The token in the URL is the only
 * authority for guests, whose identity comes from the signed verified-email cookie, never from
 * the body. A signed-in member of the campaign (platform session), or a client who verified
 * their account email, acts as themselves.
 */

export const reviewLinkOf = (res: Response) => res.locals.reviewLink as ResolvedReviewLink;
export const reviewSessionOf = (res: Response) => res.locals.reviewSession as ReviewSession;
export const reviewViewerOf = (res: Response) => res.locals.reviewViewer as ReviewViewer;

/**
 * Resolves :token (404 unknown, 410 revoked), reads this browser's cookies (the link's, and the
 * email it verified), and works out whether the viewer is a member of the campaign.
 */
export const loadReviewLink = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const link = await resolveReviewLink(req.params.token);
    const verified = readVerifiedCookie(req.cookies?.[VERIFIED_COOKIE_NAME]);
    const viewer = await resolveReviewViewer(link, req.session?.userid, verified);
    // Signed in without access: the account they're signed in to is who they review as
    const identity = viewer.account ?? verified;
    const session = await readReviewSession(link, req.cookies?.[reviewCookieName(link.id)], identity);
    session.verifiedByAccount = Boolean(viewer.account);
    if (viewer.account && session.reviewer) {
      session.reviewer = await syncReviewerProfile(session.reviewer, viewer.account);
    }

    res.locals.reviewLink = link;
    res.locals.reviewViewer = viewer;
    res.locals.reviewSession = session;
    return next();
  } catch (error) {
    if (error instanceof ClientReviewError) return res.status(error.status).json(error.body);
    console.error('Error resolving submission review link:', error);
    return res.status(500).json({ message: 'Failed to open review link' });
  }
};

/** Links with a passphrase stay closed until this browser has unlocked them (members skip it). */
export const requireUnlocked = (_req: Request, res: Response, next: NextFunction) => {
  if (reviewSessionOf(res).unlocked || reviewViewerOf(res).member) return next();
  return res.status(401).json({ message: 'This review link needs a passphrase', passphraseRequired: true });
};

/**
 * Acting needs a verified email first (asked on the first action, Frame.io-style), unless the
 * viewer is a client member. Admin members act through the admin routes, not these.
 */
export const requireReviewer = async (_req: Request, res: Response, next: NextFunction) => {
  const { member } = reviewViewerOf(res);
  if (member?.kind === 'admin') {
    return res.status(403).json({ message: 'Signed-in admins review with the admin tools' });
  }
  if (member?.kind === 'client') return next();

  try {
    if (await ensureReviewer(reviewLinkOf(res), reviewSessionOf(res))) return next();
  } catch (error) {
    console.error('Error preparing review link reviewer:', error);
    return res.status(500).json({ message: 'Something went wrong, please try again' });
  }
  return res.status(401).json({ message: 'Please confirm your email first', identityRequired: true });
};

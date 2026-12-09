import { Request, Response } from 'express';
import {
  ReviewLinkError,
  getReviewLink,
  getOrCreateReviewLink,
  revokeReviewLink,
  toReviewLinkResponse,
  updateReviewLinkSettings,
  ReviewLinkSettings,
} from './submission-review.link.service';

const handleError = (res: Response, error: unknown, action: string) => {
  if (error instanceof ReviewLinkError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(`Error ${action} submission review link:`, error);
  return res.status(500).json({ message: `Failed to ${action} review link` });
};

// GET /submissions/v4/submission/:submissionId/review-link — current link, without creating one
export const getSubmissionReviewLink = async (req: Request, res: Response) => {
  try {
    const link = await getReviewLink(req.params.submissionId);
    return res.status(200).json({ link: toReviewLinkResponse(link) });
  } catch (error) {
    return handleError(res, error, 'fetch');
  }
};

// POST /submissions/v4/submission/:submissionId/review-link — get or create the active link
export const createSubmissionReviewLink = async (req: Request, res: Response) => {
  const adminId = req.userId;
  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const link = await getOrCreateReviewLink(req.params.submissionId, adminId);
    return res.status(200).json({ link: toReviewLinkResponse(link) });
  } catch (error) {
    return handleError(res, error, 'create');
  }
};

// DELETE /submissions/v4/submission/:submissionId/review-link — revoke; the next copy rotates the token
export const revokeSubmissionReviewLink = async (req: Request, res: Response) => {
  try {
    const link = await revokeReviewLink(req.params.submissionId);
    return res.status(200).json({ link: toReviewLinkResponse(link) });
  } catch (error) {
    return handleError(res, error, 'revoke');
  }
};

// PATCH /submissions/v4/submission/:submissionId/review-link — { allowComments?, allowApprovals?, passphrase? }
export const updateSubmissionReviewLinkSettings = async (req: Request, res: Response) => {
  const { allowComments, allowApprovals, passphrase } = req.body ?? {};
  const settings: ReviewLinkSettings = {};

  for (const [key, value] of Object.entries({ allowComments, allowApprovals })) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return res.status(400).json({ message: `${key} must be a boolean` });
    settings[key as 'allowComments' | 'allowApprovals'] = value;
  }

  if (passphrase !== undefined) {
    if (passphrase !== null && typeof passphrase !== 'string') {
      return res.status(400).json({ message: 'passphrase must be a string or null' });
    }
    settings.passphrase = passphrase;
  }

  try {
    const link = await updateReviewLinkSettings(req.params.submissionId, settings);
    return res.status(200).json({ link: toReviewLinkResponse(link) });
  } catch (error) {
    return handleError(res, error, 'update');
  }
};

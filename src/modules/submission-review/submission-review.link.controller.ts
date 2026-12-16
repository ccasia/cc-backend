import { Request, Response } from 'express';
import {
  ReviewLinkError,
  ReviewLinkSettings,
  getOrCreateReviewLink,
  revokeCampaignReviewLinks,
  getCampaignReviewLinkSettings,
  updateCampaignReviewLinkSettings,
} from './submission-review.link.service';

const handleError = (res: Response, error: unknown, action: string) => {
  if (error instanceof ReviewLinkError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(`Error ${action} submission review link:`, error);
  return res.status(500).json({ message: `Failed to ${action} review link` });
};

// POST /submissions/v4/submission/:submissionId/review-link — get or create the active link
export const createSubmissionReviewLink = async (req: Request, res: Response) => {
  const adminId = req.userId;
  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    return res.status(200).json(await getOrCreateReviewLink(req.params.submissionId, adminId));
  } catch (error) {
    return handleError(res, error, 'create');
  }
};

// GET /submissions/v4/campaign/:campaignId/review-link-settings
export const getReviewLinkSettings = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await getCampaignReviewLinkSettings(req.params.campaignId));
  } catch (error) {
    return handleError(res, error, 'fetch');
  }
};

// PATCH /submissions/v4/campaign/:campaignId/review-link-settings — { allowComments?, allowApprovals?, passphrase? }
export const updateReviewLinkSettings = async (req: Request, res: Response) => {
  const { allowComments, allowApprovals, passphrase } = req.body ?? {};
  const settings: ReviewLinkSettings = {};

  for (const [key, value] of Object.entries({ allowComments, allowApprovals })) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return res.status(400).json({ message: `${key} must be a boolean` });
    settings[key as 'allowComments' | 'allowApprovals'] = value;
  }

  if (passphrase !== undefined) {
    if (passphrase !== null && typeof passphrase !== 'string') {
      return res.status(400).json({ message: 'Password must be text or null' });
    }
    settings.passphrase = passphrase;
  }

  try {
    return res.status(200).json(await updateCampaignReviewLinkSettings(req.params.campaignId, settings));
  } catch (error) {
    return handleError(res, error, 'update');
  }
};

// DELETE /submissions/v4/campaign/:campaignId/review-links — turns off every link in the campaign;
// copying one again rotates its token
export const revokeReviewLinks = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await revokeCampaignReviewLinks(req.params.campaignId));
  } catch (error) {
    return handleError(res, error, 'revoke');
  }
};

import { Request, Response } from 'express';
import {
  SheetApprovalError,
  addLinkComment,
  getOrCreateLink,
  getLinkComments,
  decide,
  getPublicSheet,
  listLinks,
  revokeLink,
} from './sheet-approval.service';

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof SheetApprovalError) return res.status(error.status).json({ message: error.message });
  console.error(`${fallback}:`, error);
  return res.status(500).json({ message: fallback });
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
    return res.status(200).json(await getPublicSheet(req.params.token));
  } catch (error) {
    return handleError(res, error, 'Error loading approval link');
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
  try {
    return res.status(201).json(await addLinkComment(req.params.token, req.params.creatorId, req.body ?? {}));
  } catch (error) {
    return handleError(res, error, 'Error saving comment');
  }
};

export const decideHandler = async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await decide(req.params.token, req.params.pitchId, req.body ?? {}));
  } catch (error) {
    return handleError(res, error, 'Error saving decision');
  }
};

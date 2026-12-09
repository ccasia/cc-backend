import { Request, Response } from 'express';
import {
  addCreatorToSourcingList,
  checkOutreachLimits,
  createSourcingList,
  deleteSourcingList,
  getSourcingConversationMessages,
  getSourcingConversations,
  getSourcingCreatorDetail,
  getSourcingListCreators,
  getSourcingLists,
  removeCreatorFromSourcingList,
  searchSourcingCreators,
  sendSourcingMessage,
} from '@services/sourcingService';
import { MetaApiError } from '@services/metaCreatorMarketplaceService';
import { isSourcingToolEnabled, sourcingToolStatus } from '@configs/metaCreatorMarketplace.config';
import { isTikTokOneConfigured } from '@configs/tiktokOne.config';
import { getTtoUsageToday } from '@services/tiktokOneService';

const parseStringArrayQuery = (value?: string | string[]) => {
  if (!value) return undefined;
  const raw = Array.isArray(value) ? value.join(',') : value;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
    return undefined;
  } catch {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
};

const parseOptionalInt = (value: unknown): number | undefined => {
  if (value == null || value === '') return undefined;
  const parsed = parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const parseBooleanQuery = (value: unknown): boolean | undefined => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
};

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof MetaApiError) {
    const status = error.status >= 400 && error.status < 500 ? error.status : 502;
    return res.status(status).json({
      message: error.userMessage,
      metaCode: error.code,
      metaSubcode: error.subcode,
    });
  }
  console.error(fallback, error);
  return res.status(400).json({ message: error instanceof Error ? error.message : fallback });
};

export const getSourcingStatusController = async (_req: Request, res: Response) => {
  return res.status(200).json({
    ...sourcingToolStatus(),
    tiktok: { configured: isTikTokOneConfigured(), usageToday: getTtoUsageToday() },
  });
};

export const searchSourcingCreatorsController = async (req: Request, res: Response) => {
  if (!isSourcingToolEnabled()) {
    return res.status(503).json({ message: 'Sourcing tool is not enabled' });
  }

  try {
    const data = await searchSourcingCreators({
      query: (req.query.query as string) || undefined,
      username: (req.query.username as string) || undefined,
      creatorCountries: parseStringArrayQuery(req.query.countries as string | string[]),
      creatorMinFollowers: parseOptionalInt(req.query.minFollowers),
      creatorMaxFollowers: parseOptionalInt(req.query.maxFollowers),
      creatorAgeBucket: (req.query.ageBucket as string) || undefined,
      creatorGender: (req.query.gender as 'male' | 'female') || undefined,
      creatorInterests: parseStringArrayQuery(req.query.interests as string | string[]),
      creatorLanguage: parseStringArrayQuery(req.query.languages as string | string[]),
      majorAudienceAgeBucket: (req.query.audienceAgeBucket as string) || undefined,
      majorAudienceGender: (req.query.audienceGender as 'male' | 'female') || undefined,
      majorAudienceCountries: parseStringArrayQuery(req.query.audienceCountries as string | string[]),
      similarToCreators: parseStringArrayQuery(req.query.similarToCreators as string | string[]),
      recommendationType: (req.query.recommendationType as string) || undefined,
      creatorLatestPostActivity: (req.query.latestPostActivity as string) || undefined,
      creatorFollowerGrowth: (req.query.followerGrowth as string) || undefined,
      verifiedAccount: parseBooleanQuery(req.query.verified),
      hasPublicContactEmail: parseBooleanQuery(req.query.hasEmail),
      excludeMessagedCreators: parseBooleanQuery(req.query.excludeMessaged),
      after: (req.query.after as string) || undefined,
      limit: parseOptionalInt(req.query.limit) || 25,
    });

    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error searching sourcing creators:');
  }
};

export const getSourcingCreatorDetailController = async (req: Request, res: Response) => {
  if (!isSourcingToolEnabled()) {
    return res.status(503).json({ message: 'Sourcing tool is not enabled' });
  }

  const username = String(req.params.username || '').trim();
  if (!username) return res.status(400).json({ message: 'username is required' });

  try {
    const data = await getSourcingCreatorDetail(username);
    if (!data) return res.status(404).json({ message: 'Creator not found' });
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching sourcing creator detail:');
  }
};

// ─── Shortlists ───────────────────────────────────────────────────────────────

export const getSourcingListsController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const data = await getSourcingLists(userId);
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching sourcing lists:');
  }
};

export const createSourcingListController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ message: 'List name is required' });

  try {
    const list = await createSourcingList(userId, name);
    return res.status(201).json({ message: 'List created', list });
  } catch (error) {
    return handleError(res, error, 'Error creating sourcing list:');
  }
};

export const deleteSourcingListController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const listId = String(req.params.listId || '').trim();
  if (!listId) return res.status(400).json({ message: 'listId is required' });

  try {
    const data = await deleteSourcingList(userId, listId);
    return res.status(200).json({ message: 'List deleted', ...data });
  } catch (error) {
    return handleError(res, error, 'Error deleting sourcing list:');
  }
};

export const getSourcingListCreatorsController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const listIds = parseStringArrayQuery(req.query.listIds as string | string[]) || [];

  try {
    const data = await getSourcingListCreators(userId, listIds);
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching sourcing list creators:');
  }
};

export const addCreatorToSourcingListController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const listId = String(req.params.listId || '').trim();
  const sourcedCreatorId = String(req.body?.sourcedCreatorId || '').trim();
  if (!listId) return res.status(400).json({ message: 'listId is required' });
  if (!sourcedCreatorId) return res.status(400).json({ message: 'sourcedCreatorId is required' });

  try {
    const entry = await addCreatorToSourcingList(userId, listId, sourcedCreatorId);
    return res.status(200).json({ message: 'Creator added to list', entry });
  } catch (error) {
    return handleError(res, error, 'Error adding creator to sourcing list:');
  }
};

export const removeCreatorFromSourcingListController = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const listId = String(req.params.listId || '').trim();
  const sourcedCreatorId = String(req.query.sourcedCreatorId || '').trim();
  if (!listId) return res.status(400).json({ message: 'listId is required' });
  if (!sourcedCreatorId) return res.status(400).json({ message: 'sourcedCreatorId is required' });

  try {
    const data = await removeCreatorFromSourcingList(userId, listId, sourcedCreatorId);
    return res.status(200).json({ message: 'Creator removed from list', ...data });
  } catch (error) {
    return handleError(res, error, 'Error removing creator from sourcing list:');
  }
};

// ─── Messaging ────────────────────────────────────────────────────────────────

export const getOutreachLimitsController = async (req: Request, res: Response) => {
  const sourcedCreatorId = String(req.params.sourcedCreatorId || '').trim();
  if (!sourcedCreatorId) return res.status(400).json({ message: 'sourcedCreatorId is required' });

  try {
    const data = await checkOutreachLimits(sourcedCreatorId);
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error checking outreach limits:');
  }
};

export const sendSourcingMessageController = async (req: Request, res: Response) => {
  if (!isSourcingToolEnabled()) {
    return res.status(503).json({ message: 'Sourcing tool is not enabled' });
  }

  const userId = req.userId;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });

  const sourcedCreatorId = String(req.body?.sourcedCreatorId || '').trim();
  if (!sourcedCreatorId) return res.status(400).json({ message: 'sourcedCreatorId is required' });

  const text = typeof req.body?.text === 'string' ? req.body.text : undefined;
  const attachment = req.body?.attachment;
  const validAttachment =
    attachment &&
    ['image', 'audio', 'video', 'file'].includes(attachment.type) &&
    typeof attachment.url === 'string' &&
    /^https?:\/\//.test(attachment.url)
      ? { type: attachment.type, url: attachment.url }
      : undefined;

  if (!text?.trim() && !validAttachment) {
    return res.status(400).json({ message: 'Message text or a valid attachment is required' });
  }

  try {
    const data = await sendSourcingMessage({
      sourcedCreatorId,
      sentByUserId: userId,
      payload: { text, attachment: validAttachment },
    });
    return res.status(200).json({ message: 'Message sent', ...data });
  } catch (error) {
    return handleError(res, error, 'Error sending sourcing message:');
  }
};

export const getSourcingConversationsController = async (req: Request, res: Response) => {
  if (!isSourcingToolEnabled()) {
    return res.status(503).json({ message: 'Sourcing tool is not enabled' });
  }

  try {
    const data = await getSourcingConversations((req.query.after as string) || undefined);
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching sourcing conversations:');
  }
};

export const getSourcingConversationMessagesController = async (req: Request, res: Response) => {
  if (!isSourcingToolEnabled()) {
    return res.status(503).json({ message: 'Sourcing tool is not enabled' });
  }

  const conversationId = String(req.params.conversationId || '').trim();
  if (!conversationId) return res.status(400).json({ message: 'conversationId is required' });

  try {
    const data = await getSourcingConversationMessages(
      conversationId,
      (req.query.after as string) || undefined,
    );
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching conversation messages:');
  }
};

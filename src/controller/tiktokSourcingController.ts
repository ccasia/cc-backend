import { Request, Response } from 'express';
import { isSourcingToolEnabled } from '@configs/metaCreatorMarketplace.config';
import { isTikTokOneConfigured } from '@configs/tiktokOne.config';
import { TikTokOneApiError, TtoDiscoverFilters } from '@services/tiktokOneService';
import {
  getTikTokCreatorDetail,
  getTikTokSearchLabels,
  loadTikTokCardStats,
  searchTikTokCreators,
} from '@services/tiktokSourcingService';

const SORT_FIELDS = ['RELEVANCE', 'FOLLOWERS', 'MEDIAN_VIEWS', 'ENGAGEMENT_RATE'] as const;
const FOLLOWER_AGES = ['18-24', '25-34', '35-44', '45-54', '55+'];
const GENDER_RATIOS = ['FEMALE_50', 'FEMALE_60', 'FEMALE_70', 'MALE_50', 'MALE_60', 'MALE_70'];
const CREATOR_FLAGS = ['highlyResponsive', 'highlyActive', 'highPotentialToDriveSales', 'highQualityContentCreator'];

const listQuery = (value: unknown): string[] => {
  if (value == null || value === '') return [];
  const raw = Array.isArray(value) ? value.join(',') : String(value);
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    // Fall through to comma-separated.
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};

const numberQuery = (value: unknown): number | undefined => {
  if (value == null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? (value as T) : undefined;

const guard = (res: Response) => {
  if (!isSourcingToolEnabled()) {
    res.status(503).json({ message: 'Sourcing tool is not enabled' });
    return false;
  }
  if (!isTikTokOneConfigured()) {
    res
      .status(503)
      .json({ message: 'TikTok sourcing is not configured. Set TTO_ACCESS_TOKEN and TTO_TCM_ACCOUNT_ID.' });
    return false;
  }
  return true;
};

const handleError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof TikTokOneApiError) {
    return res.status(error.status).json({
      message: error.userMessage,
      ttoCode: error.code,
      ttoRequestId: error.requestId,
    });
  }
  console.error(fallback, error);
  return res.status(500).json({ message: error instanceof Error ? error.message : fallback });
};

/**
 * GET /sourcing/tiktok/creators
 * `handle` does an exact profile lookup and ignores every other filter;
 * otherwise this is a TikTok One Discover search (country is required).
 */
export const searchTikTokCreatorsController = async (req: Request, res: Response) => {
  if (!guard(res)) return;

  const handle = String(req.query.handle || '').trim();

  try {
    if (handle) {
      const creator = await getTikTokCreatorDetail(handle);
      return res.status(200).json({ data: creator ? [creator] : [], pageInfo: null, servedFromCache: false });
    }

    const countryCodes = listQuery(req.query.countries);
    if (!countryCodes.length) return res.status(400).json({ message: 'Pick at least one creator country' });

    const minEngagementPercent = numberQuery(req.query.minEngagementRate);
    const flags = new Set(listQuery(req.query.flags).filter((flag) => CREATOR_FLAGS.includes(flag)));

    const filters: TtoDiscoverFilters = {
      countryCodes,
      keyword: String(req.query.keyword || '').trim() || undefined,
      contentLabelIds: listQuery(req.query.contentLabelIds),
      industryLabelIds: listQuery(req.query.industryLabelIds),
      minFollowers: numberQuery(req.query.minFollowers),
      maxFollowers: numberQuery(req.query.maxFollowers),
      minMedianViews: numberQuery(req.query.minMedianViews),
      // The UI speaks percent; TikTok wants a 0–1 fraction.
      minEngagementRate: minEngagementPercent != null ? Math.min(minEngagementPercent / 100, 1) : undefined,
      maxCreatorPrice: numberQuery(req.query.maxCreatorPrice),
      followerAge: oneOf(req.query.followerAge, FOLLOWER_AGES),
      followerGenderRatio: oneOf(req.query.followerGenderRatio, GENDER_RATIOS),
      highlyResponsive: flags.has('highlyResponsive') || undefined,
      highlyActive: flags.has('highlyActive') || undefined,
      highPotentialToDriveSales: flags.has('highPotentialToDriveSales') || undefined,
      highQualityContentCreator: flags.has('highQualityContentCreator') || undefined,
      sortField: oneOf(req.query.sortField, SORT_FIELDS),
      sortOrder: oneOf(req.query.sortOrder, ['ASC', 'DESC'] as const),
      page: numberQuery(req.query.page) || 1,
      pageSize: Math.min(numberQuery(req.query.pageSize) || 30, 200),
    };

    const data = await searchTikTokCreators(filters);
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error searching TikTok creators:');
  }
};

/** GET /sourcing/tiktok/creators/:handle   (?refresh=true skips the cache) */
export const getTikTokCreatorDetailController = async (req: Request, res: Response) => {
  if (!guard(res)) return;

  const handle = String(req.params.handle || '').trim();
  if (!handle) return res.status(400).json({ message: 'handle is required' });

  try {
    const data = await getTikTokCreatorDetail(handle, { refresh: req.query.refresh === 'true' });
    if (!data) return res.status(404).json({ message: 'Creator not found' });
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error fetching TikTok creator detail:');
  }
};

/** POST /sourcing/tiktok/creators/:handle/stats — one profile call to fill a search card. */
export const loadTikTokCardStatsController = async (req: Request, res: Response) => {
  if (!guard(res)) return;

  try {
    const data = await loadTikTokCardStats(String(req.params.handle || ''));
    if (!data) return res.status(404).json({ message: 'Creator not found' });
    return res.status(200).json(data);
  } catch (error) {
    return handleError(res, error, 'Error loading TikTok card stats:');
  }
};

/** GET /sourcing/tiktok/labels — content and industry labels for the search filters. */
export const getTikTokSearchLabelsController = async (_req: Request, res: Response) => {
  if (!guard(res)) return;

  try {
    const data = await getTikTokSearchLabels();
    return res.status(200).json({
      contentLabels: data.content_labels ?? [],
      industryLabels: data.industry_labels ?? [],
    });
  } catch (error) {
    return handleError(res, error, 'Error fetching TikTok search labels:');
  }
};

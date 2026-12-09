import axios, { AxiosError } from 'axios';
import { loadTikTokOneConfig, TTO_API_BASE_URL, TTO_DAILY_LIMITS, TtoQuotaKey } from '@configs/tiktokOne.config';

/**
 * Thin client for the TikTok One (TTO) Creator Marketplace API.
 *
 *   GET /tto/tcm/creator/discover/           search creators
 *   GET /tto/tcm/creator/public/             one creator's stats + audience
 *   GET /tto/tcm/creator/public/video/list/  one creator's recent videos
 *   GET /tto/tcm/category/label/             content/industry label IDs for search
 *
 * TikTok answers HTTP 200 even on failure; the real result is `code` (0 = OK).
 * Basic-tier apps get 50 calls/day on each creator endpoint, so every call is
 * counted here and callers are expected to cache.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TtoDiscoverFilters {
  countryCodes: string[];
  keyword?: string;
  contentLabelIds?: string[];
  industryLabelIds?: string[];
  minFollowers?: number;
  maxFollowers?: number;
  minMedianViews?: number;
  minEngagementRate?: number;
  maxCreatorPrice?: number;
  languages?: string[];
  followerCountryCodes?: string[];
  followerGenderRatio?: string;
  followerAge?: string;
  highlyResponsive?: boolean;
  highlyActive?: boolean;
  highPotentialToDriveSales?: boolean;
  highQualityContentCreator?: boolean;
  sortField?: 'RELEVANCE' | 'FOLLOWERS' | 'MEDIAN_VIEWS' | 'ENGAGEMENT_RATE';
  sortOrder?: 'ASC' | 'DESC';
  page?: number;
  pageSize?: number;
}

export interface TtoDiscoverCreator {
  handle_name: string;
  display_name?: string;
  profile_image?: string;
  followers_count?: number;
  following_count?: number;
  likes_count?: number;
  videos_count?: number;
}

export interface TtoPageInfo {
  page: number;
  page_size: number;
  total_number: number;
  total_page: number;
}

export interface TtoLabel {
  label_id: string;
  label_name: string;
}

export interface TtoShare {
  percentage: number;
  [key: string]: string | number | boolean;
}

export interface TtoPublicProfile {
  handle_name: string;
  display_name?: string;
  profile_image?: string;
  bio?: string;
  creator_id?: string;
  country_code?: string;
  followers_count?: number;
  following_count?: number;
  likes_count?: number;
  videos_count?: number;
  median_views?: number;
  engagement_rate?: number;
  creator_price?: number;
  currency?: string;
  industry_labels?: TtoLabel[];
  content_labels?: TtoLabel[];
  creator_labels?: string[];
  audience_ages?: TtoShare[];
  audience_countries?: TtoShare[];
  audience_genders?: TtoShare[];
  audience_usages?: TtoShare[];
  reached_audience_ages?: TtoShare[];
  reached_audience_countries?: TtoShare[];
  reached_audience_genders?: TtoShare[];
  reached_audience_personas?: TtoShare[];
  reached_audience_followers?: TtoShare[];
  engaged_audience_ages?: TtoShare[];
  engaged_audience_countries?: TtoShare[];
  engaged_audience_genders?: TtoShare[];
  engaged_audience_personas?: TtoShare[];
  engaged_audience_followers?: TtoShare[];
  [key: string]: unknown;
}

export interface TtoVideo {
  video_id: string;
  thumbnail_url?: string;
  embed_url?: string;
  caption?: string;
  likes?: number;
  comments?: number;
  shares?: number;
  favorites?: number;
  video_views?: number;
  create_time?: string;
  collaboration_status?: string;
}

// ─── Errors ───────────────────────────────────────────────────────────────────

export class TikTokOneApiError extends Error {
  code: number;
  status: number;
  requestId?: string;
  userMessage: string;

  constructor(code: number, message: string, requestId?: string) {
    super(message);
    this.name = 'TikTokOneApiError';
    this.code = code;
    this.requestId = requestId;
    this.status = statusForTtoCode(code);
    this.userMessage = friendlyTtoError(code, message);
  }
}

const RATE_LIMIT_CODES = new Set([40016, 40100, 40133]);
const TOKEN_CODES = new Set([40102, 40104, 40105, 40106]);

const statusForTtoCode = (code: number) => {
  if (RATE_LIMIT_CODES.has(code)) return 429;
  if (code === 40001) return 403;
  if (code === 40000 || code === 40002) return 400;
  if (code === 40007) return 404;
  return 502;
};

/** TTO return codes → operator-friendly messages (see Appendix - Return codes). */
export function friendlyTtoError(code: number, message: string): string {
  if (RATE_LIMIT_CODES.has(code)) {
    return 'TikTok rate limit reached for this endpoint (Basic tier: 20 calls/minute, 50 calls/day). Try again later.';
  }
  if (code === 40001) {
    return `TikTok denied access: this endpoint is probably not enabled for the app. Ask your TikTok Partner Manager to add it. (${message})`;
  }
  if (TOKEN_CODES.has(code)) {
    return 'TikTok rejected the access token. Re-authorize the TTO account and update TTO_ACCESS_TOKEN.';
  }
  if (code === 40000 || code === 40002) return `TikTok rejected a parameter: ${message}`;
  return `TikTok One API error ${code}: ${message}`;
}

// ─── Daily call counter ───────────────────────────────────────────────────────

/**
 * In-memory count of calls per endpoint for the current UTC day. It resets on
 * server restart, so it is a guide for operators, not TikTok's own counter.
 */
const usage = { day: '', counts: { discover: 0, publicProfile: 0, publicVideos: 0 } };

const today = () => new Date().toISOString().slice(0, 10);

const countCall = (key: TtoQuotaKey) => {
  if (usage.day !== today()) {
    usage.day = today();
    usage.counts = { discover: 0, publicProfile: 0, publicVideos: 0 };
  }
  usage.counts[key] += 1;
};

export const getTtoUsageToday = () => {
  const counts = usage.day === today() ? usage.counts : { discover: 0, publicProfile: 0, publicVideos: 0 };
  return (Object.keys(TTO_DAILY_LIMITS) as TtoQuotaKey[]).map((key) => ({
    endpoint: key,
    used: counts[key],
    limit: TTO_DAILY_LIMITS[key],
  }));
};

// ─── Request helper ───────────────────────────────────────────────────────────

const ttoGet = async <T>(path: string, params: Record<string, unknown>, quotaKey?: TtoQuotaKey): Promise<T> => {
  const { accessToken, accountId } = loadTikTokOneConfig();

  // GET array params go over the wire as JSON strings, e.g. country_codes=["MY"].
  const query: Record<string, string> = { tto_tcm_account_id: accountId };
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length) query[key] = JSON.stringify(value);
    } else {
      query[key] = String(value);
    }
  }

  if (quotaKey) countCall(quotaKey);

  try {
    const response = await axios.get(`${TTO_API_BASE_URL}${path}`, {
      params: query,
      headers: { 'Access-Token': accessToken },
      timeout: 30_000,
    });
    const body = response.data;
    if (body?.code !== 0) {
      throw new TikTokOneApiError(Number(body?.code ?? -1), body?.message ?? 'Unknown error', body?.request_id);
    }
    return body.data as T;
  } catch (error) {
    if (error instanceof TikTokOneApiError) throw error;
    if (error instanceof AxiosError) {
      const body = error.response?.data;
      throw new TikTokOneApiError(Number(body?.code ?? 50000), body?.message ?? error.message, body?.request_id);
    }
    throw new TikTokOneApiError(50000, error instanceof Error ? error.message : 'Unknown TikTok One API error');
  }
};

// ─── Endpoints ────────────────────────────────────────────────────────────────

export const discoverTtoCreators = (filters: TtoDiscoverFilters) =>
  ttoGet<{ creators?: TtoDiscoverCreator[]; page_info?: TtoPageInfo }>(
    '/tto/tcm/creator/discover/',
    {
      country_codes: filters.countryCodes,
      keyword_search: filters.keyword,
      content_label_ids: filters.contentLabelIds,
      industry_label_ids: filters.industryLabelIds,
      min_followers: filters.minFollowers,
      max_followers: filters.maxFollowers,
      min_median_views: filters.minMedianViews,
      min_engagement_rate: filters.minEngagementRate,
      max_creator_price: filters.maxCreatorPrice,
      creator_price_currency: filters.maxCreatorPrice != null ? 'USD' : undefined,
      languages: filters.languages,
      follower_country_codes: filters.followerCountryCodes,
      follower_gender_ratio: filters.followerGenderRatio,
      follower_age: filters.followerAge,
      highly_responsive: filters.highlyResponsive,
      highly_active: filters.highlyActive,
      high_potential_to_drive_sales: filters.highPotentialToDriveSales,
      high_quality_content_creator: filters.highQualityContentCreator,
      sort_field: filters.sortField,
      sort_order: filters.sortOrder,
      page: filters.page ?? 1,
      page_size: filters.pageSize ?? 30,
    },
    'discover',
  );

export const getTtoPublicProfile = (handle: string) =>
  ttoGet<TtoPublicProfile>('/tto/tcm/creator/public/', { handle_name: handle }, 'publicProfile');

export const getTtoPublicVideos = (handle: string, limit = 12) =>
  ttoGet<{ posts?: TtoVideo[]; page_info?: { has_more?: boolean; cursor?: number } }>(
    '/tto/tcm/creator/public/video/list/',
    { handle_name: handle, limit },
    'publicVideos',
  );

export const getTtoSearchLabels = () =>
  ttoGet<{ content_labels?: TtoLabel[]; industry_labels?: TtoLabel[] }>('/tto/tcm/category/label/', {
    label_type: 'SEARCH',
  });

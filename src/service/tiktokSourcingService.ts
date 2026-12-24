import { Prisma, SourcedCreator } from '@prisma/client';
import { prisma } from '../prisma/prisma';
import { ttoInsightsTtlMs } from '@configs/tiktokOne.config';
import {
  discoverTtoCreators,
  getTtoPublicProfile,
  getTtoPublicVideos,
  getTtoSearchLabels,
  getTtoUsageToday,
  TikTokOneApiError,
  TtoDiscoverCreator,
  TtoDiscoverFilters,
  TtoPageInfo,
  TtoPublicProfile,
  TtoShare,
  TtoVideo,
} from './tiktokOneService';

/**
 * TikTok side of the Sourcing Tool, backed by the TikTok One API.
 *
 * Quota is the constraint (Basic tier: 50 calls/day per creator endpoint), so:
 * - search results are cached in memory for SEARCH_TTL_MS per filter set;
 * - every creator seen is upserted into SourcedCreator (keyed by tiktokHandle),
 *   which also lets TikTok creators share the Instagram shortlists;
 * - a profile's public insights + videos are cached on the row and served
 *   from there until TTO_INSIGHTS_TTL_HOURS passes.
 */

const SEARCH_TTL_MS = 6 * 60 * 60 * 1000;
const LABELS_TTL_MS = 24 * 60 * 60 * 1000;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}
interface DiscoverResult {
  creators?: TtoDiscoverCreator[];
  page_info?: TtoPageInfo;
}
type LabelsResult = Awaited<ReturnType<typeof getTtoSearchLabels>>;

const searchCache = new Map<string, CacheEntry<DiscoverResult>>();
let labelsCache: CacheEntry<LabelsResult> | null = null;

// After TikTok refuses a profile (quota, no scope, not on TTO), skip that handle
// for a while instead of spending a call on every view.
const FAILED_PROFILE_BACKOFF_MS = 15 * 60 * 1000;
const failedProfiles = new Map<string, { retryAt: number; error: TikTokOneApiError }>();

export const normalizeHandle = (handle: string) => handle.trim().replace(/^@/, '').toLowerCase();

interface StoredInsights {
  profile?: TtoPublicProfile;
  videos?: TtoVideo[];
  videosError?: string | null;
}

const readInsights = (row: SourcedCreator): StoredInsights =>
  row.insights && typeof row.insights === 'object' ? (row.insights as StoredInsights) : {};

const labelNames = (labels?: { label_name: string }[]) => (labels ?? []).map((label) => label.label_name);

// Latest Discover row for the creator; carries likes and video counts for free.
const readDiscoverRow = (row: SourcedCreator): Partial<TtoDiscoverCreator> =>
  row.rawProfile && typeof row.rawProfile === 'object' ? (row.rawProfile as Partial<TtoDiscoverCreator>) : {};

// TikTok sends some bios and names HTML-escaped ("Vs&#39;lim").
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (text: string | null | undefined) =>
  text?.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] !== '#') return NAMED_ENTITIES[code.toLowerCase()] ?? match;
    const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  }) ?? null;

// ─── Response shapes ──────────────────────────────────────────────────────────

/** Card-level shape shared by search results, the handle lookup and shortlists. */
export const tiktokCardFromRow = (row: SourcedCreator, shortlistedInListIds: string[] = []) => {
  const profile = readInsights(row).profile;
  const discoverRow = readDiscoverRow(row);
  return {
    platform: 'tiktok' as const,
    id: row.tiktokHandle,
    username: row.username ?? row.tiktokHandle,
    displayName: decodeEntities(row.displayName),
    profile_picture_url: row.profilePictureUrl,
    biography: decodeEntities(row.biography),
    country: row.country,
    followers: row.followers,
    likesCount: profile?.likes_count ?? discoverRow.likes_count ?? null,
    videosCount: profile?.videos_count ?? discoverRow.videos_count ?? null,
    medianViews: row.medianViews,
    engagementRate: row.engagementRate,
    // TikTok sends price 0 and an empty currency when a creator has no rate.
    creatorPrice: row.creatorPrice || null,
    creatorPriceCurrency: row.creatorPriceCurrency || null,
    contentLabels: labelNames(profile?.content_labels),
    creatorLabels: profile?.creator_labels ?? [],
    insightsFetchedAt: row.insightsFetchedAt,
    sourcedCreatorId: row.id,
    shortlistedInListIds,
    canMessage: false,
  };
};

const shares = (list: TtoShare[] | undefined, key: string) =>
  (list ?? []).map((entry) => {
    const raw = entry[key];
    const label = typeof raw === 'boolean' ? (raw ? 'Followers' : 'Non-followers') : String(raw);
    return { label, percentage: Number(entry.percentage) || 0 };
  });

const mapVideo = (handle: string) => (video: TtoVideo) => ({
  id: video.video_id,
  url: `https://www.tiktok.com/@${handle}/video/${video.video_id}`,
  thumbnailUrl: video.thumbnail_url ?? null,
  caption: decodeEntities(video.caption) ?? '',
  views: video.video_views ?? null,
  likes: video.likes ?? null,
  comments: video.comments ?? null,
  shares: video.shares ?? null,
  createdAt: video.create_time ? new Date(Number(video.create_time)).toISOString() : null,
  isBrandedContent: video.collaboration_status === 'PAID_PARTNERSHIP',
});

const detailFromRow = (
  row: SourcedCreator,
  shortlistedInListIds: string[],
  meta: { servedFromCache: boolean; insightsError?: string | null },
) => {
  const { profile, videos, videosError } = readInsights(row);
  const handle = row.tiktokHandle ?? '';
  return {
    ...tiktokCardFromRow(row, shortlistedInListIds),
    followingCount: profile?.following_count ?? null,
    industryLabels: labelNames(profile?.industry_labels),
    audience: profile
      ? {
          followers: {
            ages: shares(profile.audience_ages, 'age'),
            genders: shares(profile.audience_genders, 'gender'),
            countries: shares(profile.audience_countries, 'country'),
            activity: shares(profile.audience_usages, 'usage'),
          },
          reached: {
            ages: shares(profile.reached_audience_ages, 'age'),
            genders: shares(profile.reached_audience_genders, 'gender'),
            countries: shares(profile.reached_audience_countries, 'country'),
            personas: shares(profile.reached_audience_personas, 'persona'),
            followers: shares(profile.reached_audience_followers, 'follower'),
          },
          engaged: {
            ages: shares(profile.engaged_audience_ages, 'age'),
            genders: shares(profile.engaged_audience_genders, 'gender'),
            countries: shares(profile.engaged_audience_countries, 'country'),
            personas: shares(profile.engaged_audience_personas, 'persona'),
            followers: shares(profile.engaged_audience_followers, 'follower'),
          },
        }
      : null,
    videos: (videos ?? []).map(mapVideo(handle)),
    videosError: videosError ?? null,
    insightsError: meta.insightsError ?? null,
    servedFromCache: meta.servedFromCache,
  };
};

// ─── Persistence ──────────────────────────────────────────────────────────────

const shortlistIdsByCreator = async (creatorIds: string[]) => {
  const map = new Map<string, string[]>();
  if (!creatorIds.length) return map;
  const entries = await prisma.sourcingListCreator.findMany({
    where: { sourcedCreatorId: { in: creatorIds } },
    select: { sourcedCreatorId: true, listId: true },
  });
  for (const entry of entries) {
    map.set(entry.sourcedCreatorId, [...(map.get(entry.sourcedCreatorId) ?? []), entry.listId]);
  }
  return map;
};

const upsertFromDiscover = (creator: TtoDiscoverCreator) => {
  const tiktokHandle = normalizeHandle(creator.handle_name);
  // Discover never carries insights, so this must not touch the insight columns.
  const data = {
    platform: 'tiktok' as const,
    username: creator.handle_name,
    displayName: creator.display_name ?? null,
    profilePictureUrl: creator.profile_image ?? null,
    followers: creator.followers_count ?? null,
    rawProfile: creator as object,
    lastRefreshedAt: new Date(),
  };
  return prisma.sourcedCreator.upsert({
    where: { tiktokHandle },
    create: { tiktokHandle, ...data },
    update: data,
  });
};

const upsertFromInsights = (handle: string, profile: TtoPublicProfile, insights: StoredInsights) => {
  const tiktokHandle = normalizeHandle(handle);
  const data = {
    platform: 'tiktok' as const,
    username: profile.handle_name ?? handle,
    displayName: profile.display_name ?? null,
    biography: profile.bio ?? null,
    country: profile.country_code ?? null,
    profilePictureUrl: profile.profile_image ?? null,
    followers: profile.followers_count ?? null,
    medianViews: profile.median_views != null ? Math.round(profile.median_views) : null,
    // TikTok returns a 0–1 fraction; the column stores a percent like Instagram's.
    engagementRate: profile.engagement_rate != null ? Number((profile.engagement_rate * 100).toFixed(2)) : null,
    creatorPrice: profile.creator_price || null,
    creatorPriceCurrency: profile.currency || null,
    category: profile.content_labels?.[0]?.label_name ?? null,
    badges: (profile.creator_labels ?? []) as Prisma.InputJsonValue,
    insights: insights as Prisma.InputJsonValue,
    insightsFetchedAt: new Date(),
    lastRefreshedAt: new Date(),
  };
  return prisma.sourcedCreator.upsert({
    where: { tiktokHandle },
    create: { tiktokHandle, ...data },
    update: data,
  });
};

// ─── Search ───────────────────────────────────────────────────────────────────

const usableCreators = (result: DiscoverResult) =>
  (result.creators ?? []).filter((creator) => typeof creator?.handle_name === 'string' && creator.handle_name.trim());

export const searchTikTokCreators = async (filters: TtoDiscoverFilters) => {
  const key = JSON.stringify(filters);
  const hit = searchCache.get(key);
  const servedFromCache = Boolean(hit && hit.expiresAt > Date.now());

  let result: DiscoverResult;
  let rows: SourcedCreator[];

  if (servedFromCache) {
    result = hit!.value;
    const handles = usableCreators(result).map((creator) => normalizeHandle(creator.handle_name));
    const found = await prisma.sourcedCreator.findMany({ where: { tiktokHandle: { in: handles } } });
    const byHandle = new Map(found.map((row) => [row.tiktokHandle, row]));
    rows = handles.map((handle) => byHandle.get(handle)).filter((row): row is SourcedCreator => Boolean(row));
  } else {
    result = await discoverTtoCreators(filters);
    for (const [cachedKey, entry] of searchCache) {
      if (entry.expiresAt <= Date.now()) searchCache.delete(cachedKey);
    }
    searchCache.set(key, { expiresAt: Date.now() + SEARCH_TTL_MS, value: result });
    rows = await Promise.all(usableCreators(result).map(upsertFromDiscover));
  }

  const listIds = await shortlistIdsByCreator(rows.map((row) => row.id));

  return {
    data: rows.map((row) => tiktokCardFromRow(row, listIds.get(row.id) ?? [])),
    pageInfo: result.page_info ?? null,
    servedFromCache,
  };
};

// ─── Profile detail ───────────────────────────────────────────────────────────

// A failed video call keeps the videos we already had instead of caching an empty list.
const fetchVideos = async (handle: string, fallback: TtoVideo[] = []) => {
  try {
    return { videos: (await getTtoPublicVideos(handle)).posts ?? [], videosError: null };
  } catch (error) {
    if (!(error instanceof TikTokOneApiError)) throw error;
    return { videos: fallback, videosError: error.userMessage };
  }
};

/**
 * Serve the cached profile while it is fresh; otherwise spend one public
 * profile call and one video-list call. If TikTok refuses (no scope, quota,
 * creator not on TTO) and we already know the creator, return what we have
 * with the reason instead of failing the whole drawer.
 */
export const getTikTokCreatorDetail = async (rawHandle: string, { refresh = false } = {}) => {
  const handle = normalizeHandle(rawHandle);
  if (!handle) return null;

  const existing = await prisma.sourcedCreator.findUnique({ where: { tiktokHandle: handle } });
  const isFresh =
    existing?.insightsFetchedAt != null && Date.now() - existing.insightsFetchedAt.getTime() < ttoInsightsTtlMs();

  let row = existing;
  let insightsError: string | null = null;
  const servedFromCache = Boolean(isFresh && !refresh);
  const recentFailure = failedProfiles.get(handle);

  if (!servedFromCache && !refresh && recentFailure && recentFailure.retryAt > Date.now()) {
    if (!existing) throw recentFailure.error;
    insightsError = recentFailure.error.userMessage;
  } else if (!servedFromCache) {
    try {
      const profile = await getTtoPublicProfile(handle);
      failedProfiles.delete(handle);
      const previousVideos = existing ? readInsights(existing).videos : undefined;
      const videoResult = await fetchVideos(handle, previousVideos);
      row = await upsertFromInsights(handle, profile, { profile, ...videoResult });
    } catch (error) {
      if (!(error instanceof TikTokOneApiError)) throw error;
      failedProfiles.set(handle, { retryAt: Date.now() + FAILED_PROFILE_BACKOFF_MS, error });
      if (!existing) throw error;
      insightsError = error.userMessage;
    }
  } else if (existing && readInsights(existing).videos === undefined) {
    // The card auto-loaded stats (profile only), so the drawer still owes one video call.
    const insights = { ...readInsights(existing), ...(await fetchVideos(handle)) };
    row = await prisma.sourcedCreator.update({
      where: { id: existing.id },
      data: { insights: insights as Prisma.InputJsonValue },
    });
  }

  if (!row) return null;
  const listIds = await shortlistIdsByCreator([row.id]);
  return detailFromRow(row, listIds.get(row.id) ?? [], { servedFromCache, insightsError });
};

// ─── Card stats (auto-load) ───────────────────────────────────────────────────

/** Profile calls auto-load leaves untouched each day, so admins can still open drawers. */
export const AUTO_STATS_RESERVE = 10;

const profileCallsLeftToday = () => {
  const entry = getTtoUsageToday().find((quota) => quota.endpoint === 'publicProfile');
  return entry ? entry.limit - entry.used : 0;
};

type TikTokCard = ReturnType<typeof tiktokCardFromRow>;
export interface CardStatsResult {
  status: 'cached' | 'loaded' | 'reserve' | 'failed';
  creator: TikTokCard | null;
  // Tells the client to pause its queue (reserve hit, rate limit, token/scope problem).
  stop: boolean;
  message?: string;
}

/**
 * Fill a search card's median views, ER and price with one public profile call.
 * Videos are left for the drawer, so this never spends the video quota.
 */
export const loadTikTokCardStats = async (rawHandle: string): Promise<CardStatsResult | null> => {
  const handle = normalizeHandle(rawHandle);
  const existing = handle ? await prisma.sourcedCreator.findUnique({ where: { tiktokHandle: handle } }) : null;
  if (!existing) return null;

  const toCard = async (row: SourcedCreator) =>
    tiktokCardFromRow(row, (await shortlistIdsByCreator([row.id])).get(row.id) ?? []);

  // Stale stats are still fine on a card; the drawer handles freshness.
  if (existing.insightsFetchedAt) return { status: 'cached', creator: await toCard(existing), stop: false };

  if (profileCallsLeftToday() <= AUTO_STATS_RESERVE) {
    return {
      status: 'reserve',
      creator: null,
      stop: true,
      message: `Auto-load paused: the last ${AUTO_STATS_RESERVE} profile calls today are kept for opening profiles.`,
    };
  }

  const recentFailure = failedProfiles.get(handle);
  if (recentFailure && recentFailure.retryAt > Date.now()) {
    return { status: 'failed', creator: null, stop: false, message: recentFailure.error.userMessage };
  }

  try {
    const profile = await getTtoPublicProfile(handle);
    failedProfiles.delete(handle);
    const { videos, videosError } = readInsights(existing);
    const row = await upsertFromInsights(handle, profile, { profile, videos, videosError });
    return { status: 'loaded', creator: await toCard(row), stop: false };
  } catch (error) {
    if (!(error instanceof TikTokOneApiError)) throw error;
    failedProfiles.set(handle, { retryAt: Date.now() + FAILED_PROFILE_BACKOFF_MS, error });
    // Not found / bad handle only affects this creator; anything else affects every call.
    const stop = error.status !== 404 && error.status !== 400;
    return { status: 'failed', creator: null, stop, message: error.userMessage };
  }
};

// ─── Labels ───────────────────────────────────────────────────────────────────

export const getTikTokSearchLabels = async () => {
  if (labelsCache && labelsCache.expiresAt > Date.now()) return labelsCache.value;
  const value = await getTtoSearchLabels();
  labelsCache = { expiresAt: Date.now() + LABELS_TTL_MS, value };
  return value;
};

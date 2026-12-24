import { prisma } from '../prisma/prisma';
import {
  CreatorSearchFilters,
  getConversationMessages,
  getMarketplaceCreatorDetail,
  listPartnershipConversations,
  PartnershipMessagePayload,
  searchMarketplaceCreators,
  sendPartnershipMessage,
} from './metaCreatorMarketplaceService';
import { tiktokCardFromRow } from './tiktokSourcingService';

/**
 * Sourcing Tool service.
 *
 * Search/detail calls hit Meta's Creator Discovery API live, and every creator
 * seen is upserted into SourcedCreator so shortlists and message logs have a
 * stable local anchor. Messaging goes through Meta's Creator Messaging API and
 * every send is logged locally so we can pre-warn on Meta's outreach limits
 * (2 messages / creator / 30 days, 250 unique creators / 24h).
 */

// ─── Meta API result shapes (what we read; everything else rides in rawProfile) ──

interface MetaCreatorResult {
  id?: string;
  username?: string;
  biography?: string;
  country?: string;
  gender?: string;
  age_bucket?: string;
  is_account_verified?: boolean;
  onboarded_status?: string;
  profile_picture_url?: string;
  portfolio_url?: string;
  email?: string;
  category?: string;
  badges?: unknown;
  messaging_id?: string;
  insights?: { data?: { name?: string; total_value?: { value?: number } }[] };
  recent_media?: { data?: MetaMediaItem[] } | MetaMediaItem[];
  [key: string]: unknown;
}

interface MetaMediaItem {
  likes?: number;
  comments?: number;
  views?: number | null;
  shares?: number;
  insights?: { data?: Array<{ name?: string; total_value?: { value?: number } }> };
  [key: string]: unknown;
}

/**
 * Live media items carry metrics as insights.data[] entries; mock items (and
 * any legacy payloads) carry flat likes/comments/views/shares. Flatten the
 * insights shape so compute, storage, and the frontend read one shape.
 */
const normalizeMediaItem = (item: MetaMediaItem): MetaMediaItem => {
  if (!item?.insights?.data?.length) return item;
  const flat: Record<string, number> = {};
  for (const entry of item.insights.data) {
    const value = entry?.total_value?.value;
    if (entry?.name && typeof value === 'number' && Number.isFinite(value)) {
      flat[entry.name] = value;
    }
  }
  const { insights, ...rest } = item;
  return { ...rest, ...flat };
};

/** Normalize both media edges in place on a Discovery payload. */
export const normalizeCreatorMedia = (creator: MetaCreatorResult): MetaCreatorResult => {
  for (const edge of ['recent_media', 'branded_content_media'] as const) {
    const raw = creator[edge] as { data?: MetaMediaItem[] } | MetaMediaItem[] | undefined;
    if (Array.isArray(raw)) {
      creator[edge] = raw.map(normalizeMediaItem);
    } else if (raw?.data) {
      raw.data = raw.data.map(normalizeMediaItem);
    }
  }
  return creator;
};

const followersFromInsights = (creator: MetaCreatorResult): number | null => {
  const metric = creator.insights?.data?.find((entry) => entry?.name === 'total_followers');
  const value = metric?.total_value?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const metricNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Average likes/views per recent post and the engagement rate:
 * (likes + comments + shares) per post ÷ followers × 100.
 *
 * Views are averaged only over posts that report them (Meta returns views for
 * video media only). Media rides on the payload only when the Discovery call
 * was a username lookup (live API) or in mock mode — search rows without
 * media return nulls, and the upsert keeps any previously stored values.
 */
export const computeEngagementMetrics = (creator: MetaCreatorResult) => {
  const raw = creator.recent_media;
  const items: MetaMediaItem[] = Array.isArray(raw) ? raw : (raw?.data ?? []);
  if (!items.length) return { avgLikes: null, avgViews: null, engagementRate: null };

  let likeSum = 0;
  let likeCount = 0;
  let viewSum = 0;
  let viewCount = 0;
  let interactionSum = 0;

  for (const item of items) {
    const likes = metricNumber(item.likes);
    const comments = metricNumber(item.comments);
    const shares = metricNumber(item.shares);
    const views = metricNumber(item.views);
    if (likes != null) {
      likeSum += likes;
      likeCount += 1;
    }
    if (views != null) {
      viewSum += views;
      viewCount += 1;
    }
    interactionSum += (likes ?? 0) + (comments ?? 0) + (shares ?? 0);
  }

  const avgLikes = likeCount ? Math.round(likeSum / likeCount) : null;
  const avgViews = viewCount ? Math.round(viewSum / viewCount) : null;

  const followers = followersFromInsights(creator);
  const engagementRate =
    followers && items.length ? Number(((interactionSum / items.length / followers) * 100).toFixed(2)) : null;

  return { avgLikes, avgViews, engagementRate };
};

/** Upsert a Discovery API result into the local snapshot. Returns the row, or null for unusable payloads. */
export const upsertSourcedCreator = async (creator: MetaCreatorResult) => {
  const igCreatorId = String(creator.id || '').trim();
  if (!igCreatorId) return null;

  const metrics = computeEngagementMetrics(creator);

  const data = {
    username: creator.username ?? null,
    biography: creator.biography ?? null,
    country: creator.country ?? null,
    gender: creator.gender ?? null,
    ageBucket: creator.age_bucket ?? null,
    isVerified: creator.is_account_verified ?? null,
    onboardedStatus: creator.onboarded_status == null ? null : String(creator.onboarded_status),
    profilePictureUrl: creator.profile_picture_url ?? null,
    portfolioUrl: creator.portfolio_url ?? null,
    email: creator.email ?? null,
    category: creator.category ?? null,
    badges: creator.badges ?? undefined,
    followers: followersFromInsights(creator),
    messagingId: creator.messaging_id ?? null,
    rawProfile: creator as object,
    lastRefreshedAt: new Date(),
    // A payload without media must not wipe metrics saved from an earlier
    // detail lookup: undefined leaves the existing column value untouched.
    ...(metrics.avgLikes != null ? { avgLikes: metrics.avgLikes } : {}),
    ...(metrics.avgViews != null ? { avgViews: metrics.avgViews } : {}),
    ...(metrics.engagementRate != null ? { engagementRate: metrics.engagementRate } : {}),
  };

  return prisma.sourcedCreator.upsert({
    where: { igCreatorId },
    create: { igCreatorId, ...data },
    update: data,
  });
};

// ─── Search & detail ──────────────────────────────────────────────────────────

export const searchSourcingCreators = async (filters: CreatorSearchFilters) => {
  const response = await searchMarketplaceCreators(filters);
  const results: MetaCreatorResult[] = Array.isArray(response?.data) ? response.data : [];

  const localRows = await Promise.all(results.map((creator) => upsertSourcedCreator(creator)));
  const localByIgId = new Map(localRows.filter(Boolean).map((row) => [row!.igCreatorId, row!]));

  // Flag shortlisted creators so cards can show bookmark state without N queries.
  const localIds = [...localByIgId.values()].map((row) => row.id);
  const shortlisted = localIds.length
    ? await prisma.sourcingListCreator.findMany({
        where: { sourcedCreatorId: { in: localIds } },
        select: { sourcedCreatorId: true, listId: true },
      })
    : [];
  const listsByCreator = new Map<string, string[]>();
  for (const entry of shortlisted) {
    const lists = listsByCreator.get(entry.sourcedCreatorId) ?? [];
    lists.push(entry.listId);
    listsByCreator.set(entry.sourcedCreatorId, lists);
  }

  return {
    data: results.map((creator) => {
      const local = creator.id ? localByIgId.get(String(creator.id)) : undefined;
      return {
        ...creator,
        followers: local?.followers ?? followersFromInsights(creator),
        avgLikes: local?.avgLikes ?? null,
        avgViews: local?.avgViews ?? null,
        engagementRate: local?.engagementRate ?? null,
        sourcedCreatorId: local?.id ?? null,
        shortlistedInListIds: local ? (listsByCreator.get(local.id) ?? []) : [],
        canMessage: Boolean(creator.messaging_id),
      };
    }),
    paging: response?.paging ?? null,
  };
};

export const getSourcingCreatorDetail = async (username: string) => {
  const response = await getMarketplaceCreatorDetail(username);

  const creator: MetaCreatorResult | undefined = Array.isArray(response?.data) ? response.data[0] : undefined;
  if (!creator) return null;

  normalizeCreatorMedia(creator);

  const local = await upsertSourcedCreator(creator);

  const recentMessages = local
    ? await prisma.sourcingMessageLog.findMany({
        where: { sourcedCreatorId: local.id },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          text: true,
          attachmentType: true,
          createdAt: true,
          sentBy: { select: { id: true, name: true } },
        },
      })
    : [];

  return {
    ...creator,
    followers: local?.followers ?? followersFromInsights(creator),
    avgLikes: local?.avgLikes ?? null,
    avgViews: local?.avgViews ?? null,
    engagementRate: local?.engagementRate ?? null,
    sourcedCreatorId: local?.id ?? null,
    canMessage: Boolean(creator.messaging_id),
    recentMessages,
  };
};

// ─── Shortlists ───────────────────────────────────────────────────────────────

export const getSourcingLists = async (userId: string) => {
  const lists = await prisma.sourcingList.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    include: { _count: { select: { creators: true } } },
  });
  return lists.map((list) => ({
    id: list.id,
    name: list.name,
    createdAt: list.createdAt,
    creatorCount: list._count.creators,
  }));
};

export const createSourcingList = async (userId: string, name: string) => {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('List name is required');
  const existing = await prisma.sourcingList.findUnique({
    where: { userId_name: { userId, name: trimmed } },
  });
  if (existing) throw new Error('A list with this name already exists');
  return prisma.sourcingList.create({ data: { userId, name: trimmed } });
};

export const deleteSourcingList = async (userId: string, listId: string) => {
  const list = await prisma.sourcingList.findFirst({ where: { id: listId, userId } });
  if (!list) throw new Error('List not found');
  await prisma.sourcingList.delete({ where: { id: listId } });
  return { deletedListId: listId };
};

export const addCreatorToSourcingList = async (userId: string, listId: string, sourcedCreatorId: string) => {
  const list = await prisma.sourcingList.findFirst({ where: { id: listId, userId } });
  if (!list) throw new Error('List not found');
  const creator = await prisma.sourcedCreator.findUnique({ where: { id: sourcedCreatorId } });
  if (!creator) throw new Error('Creator not found');

  return prisma.sourcingListCreator.upsert({
    where: { listId_sourcedCreatorId: { listId, sourcedCreatorId } },
    create: { listId, sourcedCreatorId },
    update: {},
  });
};

export const removeCreatorFromSourcingList = async (userId: string, listId: string, sourcedCreatorId: string) => {
  const list = await prisma.sourcingList.findFirst({ where: { id: listId, userId } });
  if (!list) throw new Error('List not found');
  await prisma.sourcingListCreator.deleteMany({ where: { listId, sourcedCreatorId } });
  return { removed: true };
};

export const getSourcingListCreators = async (userId: string, listIds: string[]) => {
  const lists = await prisma.sourcingList.findMany({
    where: { userId, ...(listIds.length ? { id: { in: listIds } } : {}) },
    select: { id: true },
  });
  const ownedIds = lists.map((list) => list.id);
  if (!ownedIds.length) return { data: [] };

  const entries = await prisma.sourcingListCreator.findMany({
    where: { listId: { in: ownedIds } },
    orderBy: { createdAt: 'desc' },
    include: { creator: true },
  });

  // One row per creator even when shortlisted in several lists.
  const byCreator = new Map<string, { creator: (typeof entries)[number]['creator']; listIds: string[] }>();
  for (const entry of entries) {
    const existing = byCreator.get(entry.sourcedCreatorId);
    if (existing) {
      existing.listIds.push(entry.listId);
    } else {
      byCreator.set(entry.sourcedCreatorId, { creator: entry.creator, listIds: [entry.listId] });
    }
  }

  return {
    data: [...byCreator.values()].map(({ creator, listIds: inLists }) =>
      creator.platform === 'tiktok'
        ? tiktokCardFromRow(creator, inLists)
        : {
            platform: creator.platform,
            sourcedCreatorId: creator.id,
            igCreatorId: creator.igCreatorId,
            username: creator.username,
            biography: creator.biography,
            country: creator.country,
            gender: creator.gender,
            ageBucket: creator.ageBucket,
            isVerified: creator.isVerified,
            profilePictureUrl: creator.profilePictureUrl,
            followers: creator.followers,
            avgLikes: creator.avgLikes,
            avgViews: creator.avgViews,
            engagementRate: creator.engagementRate,
            category: creator.category,
            badges: creator.badges,
            canMessage: Boolean(creator.messagingId),
            shortlistedInListIds: inLists,
            lastRefreshedAt: creator.lastRefreshedAt,
          },
    ),
  };
};

// ─── Messaging ────────────────────────────────────────────────────────────────

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/** Local pre-check mirroring Meta's documented outreach limits. */
export const checkOutreachLimits = async (sourcedCreatorId: string) => {
  const since30d = new Date(Date.now() - THIRTY_DAYS_MS);
  const since24h = new Date(Date.now() - TWENTY_FOUR_HOURS_MS);

  const [messagesToCreator30d, recentOutreach] = await Promise.all([
    prisma.sourcingMessageLog.count({
      where: { sourcedCreatorId, createdAt: { gte: since30d } },
    }),
    prisma.sourcingMessageLog.findMany({
      where: { createdAt: { gte: since24h } },
      distinct: ['sourcedCreatorId'],
      select: { sourcedCreatorId: true },
    }),
  ]);

  const alreadyContactedToday = recentOutreach.some((row) => row.sourcedCreatorId === sourcedCreatorId);
  const uniqueCreators24h = recentOutreach.length;

  return {
    messagesToCreator30d,
    uniqueCreators24h,
    blocked30d: messagesToCreator30d >= 2,
    blockedDailyCap: !alreadyContactedToday && uniqueCreators24h >= 250,
  };
};

export const sendSourcingMessage = async (args: {
  sourcedCreatorId: string;
  sentByUserId: string;
  payload: PartnershipMessagePayload;
}) => {
  const { sourcedCreatorId, sentByUserId, payload } = args;

  const creator = await prisma.sourcedCreator.findUnique({ where: { id: sourcedCreatorId } });
  if (!creator) throw new Error('Creator not found');
  if (!creator.messagingId) {
    throw new Error(
      'This creator cannot be messaged: Meta returned no messaging ID (not onboarded, over 250k followers, or opted out).',
    );
  }

  const text = payload.text?.trim();
  if (!text && !payload.attachment) throw new Error('Message text or attachment is required');

  const limits = await checkOutreachLimits(sourcedCreatorId);
  if (limits.blocked30d) {
    throw new Error('Outreach limit: 2 messages have already been sent to this creator in the last 30 days.');
  }
  if (limits.blockedDailyCap) {
    throw new Error('Outreach limit: 250 unique creators have already been contacted in the last 24 hours.');
  }

  const response = await sendPartnershipMessage(creator.messagingId, {
    text,
    attachment: payload.attachment,
  });

  const log = await prisma.sourcingMessageLog.create({
    data: {
      sourcedCreatorId,
      sentByUserId,
      metaMessageId: response?.message_id ?? null,
      text: text ?? null,
      attachmentType: payload.attachment?.type ?? null,
      attachmentUrl: payload.attachment?.url ?? null,
    },
  });

  return { metaResponse: response, log };
};

export const getSourcingConversations = async (after?: string) => {
  return listPartnershipConversations(after);
};

export const getSourcingConversationMessages = async (conversationId: string, after?: string) => {
  return getConversationMessages(conversationId, after);
};

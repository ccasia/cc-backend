import { Prisma, PrismaClient, CreditTier } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { DEFAULT_AGREEMENT_PLATFORM, parsePositiveFollowerCount } from '@utils/agreementFollowerUtils';

interface FollowerData {
  instagramFollowers?: number | null;
  tiktokFollowers?: number | null;
  manualFollowers?: number | null;
}

type PlatformType = 'instagram' | 'tiktok' | 'threads';

const isPlatform = (value: unknown): value is PlatformType =>
  value === 'instagram' || value === 'tiktok' || value === 'threads';

const linkIs = (link: string | null | undefined, platform: PlatformType) => {
  if (!link) return false;
  if (platform === 'tiktok') return /tiktok\.com/i.test(link);
  if (platform === 'threads') return /threads\.(com|net)/i.test(link);
  return /instagram\.com/i.test(link);
};

interface PlatformSeedCreator {
  profileLink?: string | null;
  instagramProfileLink?: string | null;
  tiktokProfileLink?: string | null;
  threadsProfileLink?: string | null;
  instagramUser?: { followers_count?: number | null } | null;
  tiktokUser?: { follower_count?: number | null } | null;
}

export const seedCreatorPlatform = (creator: PlatformSeedCreator): PlatformType => {
  const fromLinks: [string | null | undefined, PlatformType][] = [
    [creator.tiktokProfileLink, 'tiktok'],
    [creator.instagramProfileLink, 'instagram'],
    [creator.threadsProfileLink, 'threads'],
    [creator.profileLink, 'tiktok'],
    [creator.profileLink, 'instagram'],
    [creator.profileLink, 'threads'],
  ];
  const linked = fromLinks.find(([link, platform]) => linkIs(link, platform));
  if (linked) return linked[1];

  const ig = creator.instagramUser;
  const tt = creator.tiktokUser;
  const platforms: PlatformType[] = [];
  if (ig || creator.instagramProfileLink) platforms.push('instagram');
  if (tt || creator.tiktokProfileLink) platforms.push('tiktok');
  if (creator.threadsProfileLink) platforms.push('threads');

  if (!ig && tt && platforms.includes('tiktok')) return 'tiktok';
  if (ig && tt && (tt.follower_count || 0) > (ig.followers_count || 0)) return 'tiktok';
  return platforms[0] ?? DEFAULT_AGREEMENT_PLATFORM;
};

export const inferCreatorPlatform = async (
  userId: string,
  client: Prisma.TransactionClient | PrismaClient = prisma,
): Promise<PlatformType | null> => {
  const creator = await client.creator.findUnique({
    where: { userId },
    include: {
      instagramUser: { select: { followers_count: true } },
      tiktokUser: { select: { follower_count: true } },
    },
  });
  return creator ? seedCreatorPlatform(creator) : null;
};

interface TierCalculationResult {
  followerCount: number;
  tier: CreditTier | null;
}

interface CreditCostResult {
  totalCredits: number;
  creditPerVideo: number;
  tier: CreditTier;
}

/**
 * Get the highest follower count from all sources
 * Priority: Media Kit (Instagram/TikTok) supersedes Manual input
 * If media kit exists, uses highest between Instagram and TikTok
 */
export const getHighestFollowerCount = (data: FollowerData): number => {
  const instagram = data.instagramFollowers ?? 0;
  const tiktok = data.tiktokFollowers ?? 0;
  const manual = data.manualFollowers ?? 0;

  // If media kit exists (Instagram or TikTok has data), ignore manual count
  if (instagram > 0 || tiktok > 0) {
    return Math.max(instagram, tiktok);
  }

  return manual;
};

export const getFollowerCountByPlatform = (
  data: FollowerData & {
    manualInstagramFollowers?: number | null;
    manualTiktokFollowers?: number | null;
    hasInstagramConnected?: boolean;
    hasTiktokConnected?: boolean;
  },
  selectedPlatform: PlatformType,
): number => {
  const instagram = data.instagramFollowers ?? 0;
  const tiktok = data.tiktokFollowers ?? 0;
  const manualInstagram = data.manualInstagramFollowers ?? 0;
  const manualTiktok = data.manualTiktokFollowers ?? 0;
  const hasInstagramConnected = data.hasInstagramConnected ?? false;
  const hasTiktokConnected = data.hasTiktokConnected ?? false;

  // Threads has no connected account and no per-platform manual count.
  if (selectedPlatform === 'threads') return 0;

  if (selectedPlatform === 'tiktok') {
    if (hasTiktokConnected) return tiktok;
    return manualTiktok || 0;
  }

  if (hasInstagramConnected) return instagram;
  return manualInstagram || 0;
};

/**
 * Get credit tier based on follower count
 * Returns null if follower count is 0 or no matching tier found
 */
export const getTierByFollowerCount = async (followerCount: number): Promise<CreditTier | null> => {
  if (followerCount === 0) {
    return null; // No tier for creators without follower data
  }

  // Find the tier where followerCount falls within the range
  const tier = await prisma.creditTier.findFirst({
    where: {
      isActive: true,
      minFollowers: { lte: followerCount },
      OR: [
        { maxFollowers: { gte: followerCount } },
        { maxFollowers: null }, // Unlimited upper bound (e.g., Macro+ tier)
      ],
    },
    orderBy: [
      { minFollowers: 'desc' }, // Get the highest matching tier
    ],
  });

  return tier;
};

/**
 * Calculate credit tier for a creator based on their follower data
 * Fetches Instagram, TikTok, and manual follower counts
 */
export const calculateCreatorTier = async (
  userId: string,
  selectedPlatform?: PlatformType,
): Promise<TierCalculationResult> => {
  const creator = await prisma.creator.findUnique({
    where: { userId },
    include: {
      tiktokUser: {
        select: { follower_count: true },
      },
      instagramUser: {
        select: { followers_count: true },
      },
    },
  });

  if (!creator) {
    throw new Error('Creator not found');
  }

  const followerCount = getHighestFollowerCount({
    instagramFollowers: creator.instagramUser?.followers_count,
    tiktokFollowers: creator.tiktokUser?.follower_count,
    manualFollowers: creator.manualFollowerCount,
  });

  const resolvedFollowerCount = selectedPlatform
    ? getFollowerCountByPlatform(
        {
          instagramFollowers: creator.instagramUser?.followers_count,
          tiktokFollowers: creator.tiktokUser?.follower_count,
          manualFollowers: creator.manualFollowerCount,
          manualInstagramFollowers: (creator as any).manualInstagramFollowerCount,
          manualTiktokFollowers: (creator as any).manualTiktokFollowerCount,
          hasInstagramConnected: !!creator.instagramUser,
          hasTiktokConnected: !!creator.tiktokUser,
        },
        selectedPlatform,
      )
    : followerCount;

  const tier = await getTierByFollowerCount(resolvedFollowerCount);

  return {
    followerCount: resolvedFollowerCount,
    tier,
  };
};

/**
 * Update creator's credit tier in the database
 * Called when follower counts change (social media sync, manual input)
 */
export const updateCreatorTier = async (
  userId: string,
  prismaFunc?: PrismaClient,
  selectedPlatform?: PlatformType,
): Promise<CreditTier | null> => {
  const tx = prismaFunc ?? prisma;

  const { tier } = await calculateCreatorTier(userId, selectedPlatform);

  await tx.creator.update({
    where: { userId },
    data: {
      creditTierId: tier?.id ?? null,
      tierUpdatedAt: new Date(),
    },
  });

  return tier;
};

/**
 * Batch update tiers for multiple creators
 * Useful for migration scripts and bulk updates
 */
export const batchUpdateCreatorTiers = async (
  userIds: string[],
): Promise<{ userId: string; success: boolean; tier?: CreditTier | null; error?: string }[]> => {
  const results = [];

  for (const userId of userIds) {
    try {
      const tier = await updateCreatorTier(userId);
      results.push({ userId, success: true, tier });
    } catch (error: any) {
      results.push({ userId, success: false, error: error.message });
    }
  }

  return results;
};

/**
 * Resolve the tier for a campaign agreement.
 *
 * The admin's submitted follower count is authoritative: they source the creator
 * themselves and a media kit can be stale or absent. Only when no count is
 * submitted do we fall back to the creator's live follower data.
 *
 * Callers persist the result on ShortListedCreator as a per-campaign snapshot.
 * Do NOT use this to maintain Creator.creditTier, which tracks live socials.
 */
export const resolveAgreedTier = async (
  userId: string,
  selectedPlatform?: PlatformType,
  submittedFollowerCount?: number | null,
): Promise<TierCalculationResult> => {
  if (submittedFollowerCount && submittedFollowerCount > 0) {
    return {
      followerCount: submittedFollowerCount,
      tier: await getTierByFollowerCount(submittedFollowerCount),
    };
  }

  return calculateCreatorTier(userId, selectedPlatform);
};

type CampaignTier = Pick<CreditTier, 'id' | 'name' | 'creditsPerVideo'>;

export interface StoredCampaignTier {
  selectedPlatform?: string | null;
  creditTierId?: string | null;
  creditPerVideo?: number | null;
}

/**
 * The tier a campaign saved on ShortListedCreator at approval, priced at what was saved. Null when
 * none is saved, or it was saved for another platform, so the caller resolves a fresh tier.
 *
 * A campaign's tier is fixed once the client approves. Re-resolving the same follower count would
 * re-price the creator whenever tier ranges are edited, and a missing count would fall back to live
 * socials.
 */
export const getStoredCampaignTier = async (
  platform: PlatformType | undefined,
  shortlist: StoredCampaignTier | null | undefined,
): Promise<CampaignTier | null> => {
  if (!shortlist?.creditTierId) return null;
  // Rows written before selectedPlatform existed are read as the default platform, as agreements do.
  if (platform && (shortlist.selectedPlatform ?? DEFAULT_AGREEMENT_PLATFORM) !== platform) return null;

  const tier = await prisma.creditTier.findUnique({
    where: { id: shortlist.creditTierId },
    select: { id: true, name: true, creditsPerVideo: true },
  });
  return tier ? { ...tier, creditsPerVideo: shortlist.creditPerVideo ?? tier.creditsPerVideo } : null;
};

/**
 * The creator's live tier on the platform chosen at shortlisting, from the same numbers a master list
 * row shows (resolveRowTier in cc-frontend): the connected account, else the manual count for that
 * platform, else the pitch's own count, else the general manual count. A pitch with no platform
 * (a creator's own pitch, or an old row) is read on the platform the pitch list shows it on
 * (seedCreatorPlatform), and approval saves that platform on the shortlist.
 *
 * Rows show this tier until the client approves; approval saves it on ShortListedCreator, and from
 * then on agreements reuse the saved tier (see getStoredCampaignTier).
 */
export const resolveLiveRowTier = async (
  userId: string,
  pitch?: { selectedPlatform?: string | null; followerCount?: string | null } | null,
): Promise<{ platform: PlatformType; followerCount: number; tier: CreditTier | null }> => {
  const creator = await prisma.creator.findUnique({
    where: { userId },
    include: {
      instagramUser: { select: { followers_count: true } },
      tiktokUser: { select: { follower_count: true } },
    },
  });
  if (!creator) throw new Error('Creator not found');

  const saved = pitch?.selectedPlatform;
  const platform: PlatformType = isPlatform(saved) ? saved : seedCreatorPlatform(creator);

  // Threads has no connected account and no per-platform manual count.
  const platformCounts =
    platform === 'threads'
      ? []
      : [
          platform === 'tiktok' ? creator.tiktokUser?.follower_count : creator.instagramUser?.followers_count,
          platform === 'tiktok' ? creator.manualTiktokFollowerCount : creator.manualInstagramFollowerCount,
        ];

  const followerCount =
    // A registered creator's general manual count belongs to another platform,
    // so a Threads row reads it only for a guest (whose count is the Threads one).
    [
      ...platformCounts,
      pitch?.followerCount,
      platform !== 'threads' || creator.isGuest ? creator.manualFollowerCount : null,
    ]
      .map(parsePositiveFollowerCount)
      .find((count) => count !== null) ?? 0;

  return { platform, followerCount, tier: await getTierByFollowerCount(followerCount) };
};

/**
 * Calculate total credit cost for a creator based on video count and their tier
 * Used when shortlisting/assigning creators to credit tier campaigns
 */
export const calculateCreatorCreditCost = async (
  userId: string,
  videoCount: number,
  selectedPlatform?: PlatformType,
): Promise<CreditCostResult> => {
  const { tier, followerCount } = await calculateCreatorTier(userId, selectedPlatform);

  if (!tier) {
    throw new Error(
      followerCount === 0
        ? 'Creator does not have follower data. Please connect media kit or enter follower count manually.'
        : "No credit tier found for this creator's follower count.",
    );
  }

  const totalCredits = tier.creditsPerVideo * videoCount;

  return {
    totalCredits,
    creditPerVideo: tier.creditsPerVideo,
    tier,
  };
};

/**
 * Check if creator can pitch to a credit tier campaign
 * Returns true if creator has valid follower data (from any source)
 */
export const canPitchToCreditTierCampaign = async (userId: string): Promise<boolean> => {
  try {
    const { followerCount } = await calculateCreatorTier(userId);
    return followerCount > 0;
  } catch {
    return false;
  }
};

/**
 * Get all active credit tiers ordered by minimum followers
 */
export const getAllActiveTiers = async (): Promise<CreditTier[]> => {
  return prisma.creditTier.findMany({
    where: { isActive: true },
    orderBy: { minFollowers: 'asc' },
  });
};

/**
 * Get a creator's current tier info (with tier details)
 * Useful for API responses and display
 */
export const getCreatorTierInfo = async (
  userId: string,
): Promise<{
  followerCount: number;
  tier: CreditTier | null;
  source: 'instagram' | 'tiktok' | 'manual' | 'none';
}> => {
  const creator = await prisma.creator.findUnique({
    where: { userId },
    include: {
      tiktokUser: {
        select: { follower_count: true },
      },
      instagramUser: {
        select: { followers_count: true },
      },
      creditTier: true,
    },
  });

  if (!creator) {
    throw new Error('Creator not found');
  }

  const instagram = creator.instagramUser?.followers_count ?? 0;
  const tiktok = creator.tiktokUser?.follower_count ?? 0;
  const manual = creator.manualFollowerCount ?? 0;

  let followerCount: number;
  let source: 'instagram' | 'tiktok' | 'manual' | 'none';

  // Determine follower count and source
  if (instagram > 0 || tiktok > 0) {
    if (instagram >= tiktok) {
      followerCount = instagram;
      source = 'instagram';
    } else {
      followerCount = tiktok;
      source = 'tiktok';
    }
  } else if (manual > 0) {
    followerCount = manual;
    source = 'manual';
  } else {
    followerCount = 0;
    source = 'none';
  }

  return {
    followerCount,
    tier: creator.creditTier,
    source,
  };
};

/**
 * Update a creator's manual follower count
 * Used when creators without media kit enter their follower count manually
 */
export const updateManualFollowerCount = async (userId: string, followerCount: number): Promise<CreditTier | null> => {
  // Validate follower count
  if (followerCount < 0) {
    throw new Error('Follower count cannot be negative');
  }

  // Cap at reasonable maximum to prevent abuse
  const maxFollowerCount = 10000000; // 10 million
  if (followerCount > maxFollowerCount) {
    throw new Error(`Follower count cannot exceed ${maxFollowerCount.toLocaleString()}`);
  }

  // Update manual follower count and recalculate tier
  await prisma.creator.update({
    where: { userId },
    data: {
      manualFollowerCount: Math.floor(followerCount),
    },
  });

  // Recalculate and update tier
  return updateCreatorTier(userId);
};

/**
 * Calculate total credits used/assigned in a credit tier campaign
 * Considers per-video costs for each shortlisted creator
 */
// Reads CreatorAgreement, not ShortListedCreator's single cached creditPerVideo — a
// creator's rounds can each use a different platform/tier, so one cached value won't do.
export const calculateCampaignCreditsUsed = async (campaignId: string, excludeUserId?: string): Promise<number> => {
  const result = await prisma.creatorAgreement.aggregate({
    where: {
      campaignId,
      isSent: true,
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
    },
    _sum: { creditsAssigned: true },
  });

  return result._sum.creditsAssigned ?? 0;
};

import { PrismaClient, CreditTier, Prisma } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { DEFAULT_AGREEMENT_PLATFORM, headlineFollowerCount, resolveFollowerReading } from '@utils/followerReading';

export { headlineFollowerCount } from '@utils/followerReading';

type PlatformType = 'instagram' | 'tiktok' | 'threads';

interface TierCalculationResult {
  followerCount: number;
  tier: CreditTier | null;
}

type TierClient = Pick<PrismaClient, 'creator' | 'creditTier'> | Prisma.TransactionClient;

/**
 * Get credit tier based on follower count
 * Returns null if follower count is 0 or no matching tier found
 */
export const getTierByFollowerCount = async (
  followerCount: number,
  client: TierClient = prisma,
): Promise<CreditTier | null> => {
  if (followerCount === 0) {
    return null; // No tier for creators without follower data
  }

  // Find the tier where followerCount falls within the range
  const tier = await client.creditTier.findFirst({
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

  const resolvedFollowerCount = selectedPlatform
    ? resolveFollowerReading({ platform: selectedPlatform, creator }).followerCount
    : headlineFollowerCount(creator);

  const tier = await getTierByFollowerCount(resolvedFollowerCount);

  return {
    followerCount: resolvedFollowerCount,
    tier,
  };
};

/**
 * The only writer of Creator.creditTierId: recomputes the headline tier (headlineFollowerCount) from
 * what is saved now. Call it after any change to a creator's counts or connected accounts. Pass the
 * transaction client when inside one, so it reads the counts that transaction just wrote.
 */
export const updateCreatorTier = async (userId: string, client: TierClient = prisma): Promise<CreditTier | null> => {
  const creator = await client.creator.findUnique({
    where: { userId },
    include: {
      instagramUser: { select: { followers_count: true } },
      tiktokUser: { select: { follower_count: true } },
    },
  });
  if (!creator) return null;

  const tier = await getTierByFollowerCount(headlineFollowerCount(creator), client);

  await client.creator.update({
    where: { userId },
    data: { creditTierId: tier?.id ?? null, tierUpdatedAt: new Date() },
  });

  return tier;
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
 * row shows (resolveRowTier in cc-frontend). Both follow resolveFollowerReading: the connected
 * account, nothing while a scrape runs, the pitch's own count, the saved per-platform count, then the
 * general manual count. A pitch with no platform (a creator's own pitch, or an old row) is read as the
 * default platform, as agreements do.
 *
 * Rows show this tier until the client approves; approval saves it on ShortListedCreator, and from
 * then on agreements reuse the saved tier (see getStoredCampaignTier).
 */
export const resolveLiveRowTier = async (
  userId: string,
  pitch?: {
    selectedPlatform?: string | null;
    followerCount?: string | null;
    pendingExtractionId?: string | null;
  } | null,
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
  const platform: PlatformType =
    saved === 'tiktok' || saved === 'instagram' || saved === 'threads' ? saved : DEFAULT_AGREEMENT_PLATFORM;

  const { followerCount } = resolveFollowerReading({
    platform,
    creator,
    pitch: pitch && { ...pitch, selectedPlatform: platform },
    // A registered creator's general manual count belongs to another platform,
    // so a Threads row reads it only for a guest (whose count is the Threads one).
    legacyCount: platform !== 'threads' || creator.isGuest ? creator.manualFollowerCount : null,
  });

  return { platform, followerCount, tier: await getTierByFollowerCount(followerCount) };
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

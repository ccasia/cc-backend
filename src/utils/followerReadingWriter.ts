import { FollowerReadingSource, Prisma, SocialPlatform } from '@prisma/client';

export interface FollowerReadingWriteInput {
  platform: SocialPlatform | null; // null when the platform is unknown
  followerCount: number | null; // null clears the count
  source: FollowerReadingSource;
  actorId?: string | null;
  campaignId?: string | null;
  // Also write the general manualFollowerCount. Threads and unknown platforms only have that column.
  includeGeneral?: boolean;
}

export const FOLLOWER_COUNT_FIELDS = [
  'manualFollowerCount',
  'manualInstagramFollowerCount',
  'manualTiktokFollowerCount',
] as const;

const platformField = (platform: SocialPlatform | null) => {
  if (platform === 'instagram') return 'manualInstagramFollowerCount';
  if (platform === 'tiktok') return 'manualTiktokFollowerCount';
  return null;
};

// The only way to save a follower count on a Creator. Spread the result into a creator.update data
// object: it sets the saved columns and logs a CreatorFollowerReading with where the count came
// from, in the same statement. test/followerReadingWriter.test.ts fails on any other write.
export const followerReadingWrite = ({
  platform,
  followerCount,
  source,
  actorId,
  campaignId,
  includeGeneral = false,
}: FollowerReadingWriteInput) => {
  const field = platformField(platform);

  return {
    ...(field && { [field]: followerCount }),
    ...(includeGeneral && { manualFollowerCount: followerCount }),
    followerReadings: {
      create: { platform, followerCount, source, actorId: actorId ?? null, campaignId: campaignId ?? null },
    },
  } satisfies Prisma.CreatorUncheckedUpdateInput;
};

// Readings for follower counts a guest swap copied onto the platform creator.
export const guestCopyReadings = (copied: Partial<Record<(typeof FOLLOWER_COUNT_FIELDS)[number], unknown>>) => {
  const readings = FOLLOWER_COUNT_FIELDS.filter((field) => field in copied).map((field) => ({
    platform:
      field === 'manualInstagramFollowerCount'
        ? SocialPlatform.instagram
        : field === 'manualTiktokFollowerCount'
          ? SocialPlatform.tiktok
          : null,
    followerCount: copied[field] as number,
    source: FollowerReadingSource.GUEST_COPY,
  }));

  return readings.length ? { followerReadings: { create: readings } } : {};
};

// The latest saved readings, for labels like "Scraped 9 Dec" next to a count. Leaves out who typed
// it and the campaign, since clients read these payloads too.
export const LATEST_FOLLOWER_READINGS = {
  followerReadings: {
    orderBy: { createdAt: 'desc' as const },
    take: 10,
    select: { platform: true, followerCount: true, source: true, createdAt: true },
  },
};

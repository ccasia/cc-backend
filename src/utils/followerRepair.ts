// Pure decisions for src/scripts/repairFollowerCounts.ts. No database access here.

export type RepairPlatform = 'instagram' | 'tiktok';

// Something that set, or should have set, a creator's saved count on one platform.
export interface FollowerEvent {
  kind: 'scrape' | 'typed';
  followerCount: number;
  at: Date;
  campaignId?: string | null;
}

export type SavedCountPlan =
  | { action: 'update'; from: number | null; to: number; campaignId: string | null }
  | { action: 'keep'; reason: 'matches' | 'typed_later' | 'no_scrape' };

// Fix a saved count only when the newest event is a scrape that disagrees with it. A count someone
// typed after the scrape is a human decision and stays.
export const planSavedCountFix = (saved: number | null | undefined, events: FollowerEvent[]): SavedCountPlan => {
  const latest = [...events].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!latest) return { action: 'keep', reason: 'no_scrape' };
  if (latest.kind === 'typed') return { action: 'keep', reason: 'typed_later' };
  if ((saved ?? 0) === latest.followerCount) return { action: 'keep', reason: 'matches' };
  return { action: 'update', from: saved ?? null, to: latest.followerCount, campaignId: latest.campaignId ?? null };
};

export interface TierRange {
  id: string;
  name: string;
  minFollowers: number;
  maxFollowers: number | null;
  isActive: boolean;
}

// Same match as getTierByFollowerCount: the active tier with the highest minimum that fits.
export const tierForCount = <T extends TierRange>(tiers: T[], followerCount: number): T | null => {
  if (followerCount <= 0) return null;
  return (
    tiers
      .filter(
        (tier) =>
          tier.isActive &&
          tier.minFollowers <= followerCount &&
          (tier.maxFollowers === null || tier.maxFollowers >= followerCount),
      )
      .sort((a, b) => b.minFollowers - a.minFollowers)[0] ?? null
  );
};

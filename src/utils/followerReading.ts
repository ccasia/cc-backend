export type FollowerPlatform = 'instagram' | 'tiktok' | 'threads';

// Where a follower count came from, in the order resolveFollowerReading checks them.
export type FollowerSource =
  | 'override' // a superadmin typed it
  | 'locked' // the shortlist count the campaign's saved tier was priced on
  | 'connected' // the creator's connected Instagram/TikTok account
  | 'pending' // a scrape is still running; nothing is known yet
  | 'shortlist' // the campaign's shortlist count (a scrape or a typed count)
  | 'pitch' // the pitch's count (a scrape or a typed count)
  | 'saved' // the creator's saved per-platform count
  | 'legacy' // the creator's general manual count, when the caller says it belongs to this platform
  | 'seed' // typed by any admin when nothing else is known
  | 'none';

export interface FollowerReading {
  followerCount: number; // 0 when nothing is known for this platform
  source: FollowerSource;
}

type FollowerSnapshot = { selectedPlatform?: string | null; followerCount?: unknown } | null | undefined;

export interface CreatorFollowerColumns {
  instagramUser?: { followers_count?: unknown } | null;
  tiktokUser?: { follower_count?: unknown } | null;
  manualInstagramFollowerCount?: unknown;
  manualTiktokFollowerCount?: unknown;
}

export interface FollowerReadingInput {
  platform: FollowerPlatform;
  creator?: CreatorFollowerColumns | null;
  shortlist?: (FollowerSnapshot & { creditTierId?: string | null }) | null;
  pitch?: (FollowerSnapshot & { pendingExtractionId?: string | null }) | null;
  override?: unknown;
  seed?: unknown;
  legacyCount?: unknown;
}

// Snapshots written before selectedPlatform existed are read as this platform, as agreements do.
export const DEFAULT_AGREEMENT_PLATFORM: FollowerPlatform = 'instagram';

export const parsePositiveFollowerCount = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }

  const rawValue = String(value ?? '').trim();
  if (!rawValue || rawValue.startsWith('-')) return null;

  const parsed = Number.parseInt(rawValue.replace(/\D/g, ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const isForPlatform = (snapshot: FollowerSnapshot, platform: FollowerPlatform) =>
  !!snapshot && (snapshot.selectedPlatform ?? DEFAULT_AGREEMENT_PLATFORM) === platform;

const snapshotCount = (snapshot: FollowerSnapshot, platform: FollowerPlatform) =>
  isForPlatform(snapshot, platform) ? parsePositiveFollowerCount(snapshot?.followerCount) : null;

// Approval saved a tier for this platform, so the campaign is priced on the shortlist count.
export const isShortlistTierLocked = (shortlist: FollowerReadingInput['shortlist'], platform: FollowerPlatform) =>
  !!shortlist?.creditTierId && isForPlatform(shortlist, platform);

// The one follower order for a creator on one platform. Every reader goes through here, and
// cc-frontend's src/utils/follower-reading.js mirrors it.
//
// 1. A superadmin's typed count.
// 2. The shortlist count a saved campaign tier was priced on, so the count matches the price.
// 3. The connected account: it comes straight from Meta/TikTok's API.
// 4. Nothing while a scrape for this platform is still running (only a typed seed).
// 5. The campaign's own counts (shortlist, then pitch): a scrape or a typed count.
// 6. The creator's saved per-platform count, then the general manual count.
// 7. A count any admin typed, when nothing else is known.
export const resolveFollowerReading = ({
  platform,
  creator,
  shortlist,
  pitch,
  override,
  seed,
  legacyCount,
}: FollowerReadingInput): FollowerReading => {
  const reading = (followerCount: number, source: FollowerSource): FollowerReading => ({ followerCount, source });

  const overrideCount = parsePositiveFollowerCount(override);
  if (overrideCount) return reading(overrideCount, 'override');

  const shortlistCount = snapshotCount(shortlist, platform);
  if (shortlistCount && isShortlistTierLocked(shortlist, platform)) return reading(shortlistCount, 'locked');

  // Threads has no connected account and no per-platform saved column.
  const isThreads = platform === 'threads';
  const connected = isThreads
    ? null
    : parsePositiveFollowerCount(
        platform === 'tiktok' ? creator?.tiktokUser?.follower_count : creator?.instagramUser?.followers_count,
      );
  if (connected) return reading(connected, 'connected');

  const seedCount = parsePositiveFollowerCount(seed);
  if (pitch?.pendingExtractionId && isForPlatform(pitch, platform)) {
    return seedCount ? reading(seedCount, 'seed') : reading(0, 'pending');
  }

  if (shortlistCount) return reading(shortlistCount, 'shortlist');

  const pitchCount = snapshotCount(pitch, platform);
  if (pitchCount) return reading(pitchCount, 'pitch');

  const saved = isThreads
    ? null
    : parsePositiveFollowerCount(
        platform === 'tiktok' ? creator?.manualTiktokFollowerCount : creator?.manualInstagramFollowerCount,
      );
  if (saved) return reading(saved, 'saved');

  const legacy = parsePositiveFollowerCount(legacyCount);
  if (legacy) return reading(legacy, 'legacy');

  if (seedCount) return reading(seedCount, 'seed');
  return reading(0, 'none');
};

type HeadlineCreator = CreatorFollowerColumns & { manualFollowerCount?: unknown };

/**
 * The count behind Creator.creditTier, the creator's headline tier: the higher of their Instagram and
 * TikTok counts (each in resolveFollowerReading's order), else the general manual count (a Threads
 * guest, or a creator's own pitch with no platform). Campaign prices never read it: they use the
 * per-platform tier saved on ShortListedCreator.
 */
export const headlineFollowerCount = (creator: HeadlineCreator | null | undefined): number => {
  const best = Math.max(
    resolveFollowerReading({ platform: 'instagram', creator }).followerCount,
    resolveFollowerReading({ platform: 'tiktok', creator }).followerCount,
  );
  return best || parsePositiveFollowerCount(creator?.manualFollowerCount) || 0;
};

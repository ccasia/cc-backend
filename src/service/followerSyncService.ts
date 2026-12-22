import { ensureValidInstagramToken, ensureValidTikTokToken } from '@controllers/socialController';
import { getInstagramOverviewService, getTikTokOverviewService } from '@services/socialMediaService';
import { updateCreatorTier } from '@services/creditTierService';
import { prisma } from '@/src/prisma/prisma';
import connection from '../config/redis';

/**
 * Daily follower sync.
 *
 * Follower counts used to refresh only when someone opened a creator's media kit, so the master
 * list, the sheet and the creator's tier showed whatever was saved last (sometimes months old).
 * This job fetches just the profile overview (followers only, no posts or insights, to stay light
 * on rate limits) for every connected creator, then recalculates their general tier.
 *
 * It only touches Creator.creditTier, the live tier. Campaign tiers saved on ShortListedCreator
 * and CreatorAgreement are left alone, so prices the client already approved never move.
 */

// ~2,000 connected creators, and TikTok limits the whole app (~600 user/info calls a minute; most
// creators also need a token refresh first). 5 every ~2-3s keeps TikTok around 200-300 calls a
// minute, well under the limit; a full run takes roughly 15-20 minutes.
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 2000;

export interface FollowerSyncResult {
  creators: number;
  instagram: { updated: number; failed: number };
  tiktok: { updated: number; failed: number };
  tierFailed: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const toCount = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

async function syncInstagramFollowers(userId: string, creatorId: string): Promise<void> {
  const accessToken = await ensureValidInstagramToken(userId);
  const overview = await getInstagramOverviewService(accessToken);
  const followers = toCount(overview?.followers_count);
  if (followers === null) throw new Error('Instagram returned no follower count');

  await prisma.instagramUser.update({
    where: { creatorId },
    data: { followers_count: followers, lastUpdated: new Date() },
  });
}

async function syncTiktokFollowers(userId: string, creatorId: string): Promise<void> {
  const accessToken = await ensureValidTikTokToken(userId);
  const res = await getTikTokOverviewService(accessToken);
  const followers = toCount(res?.data?.user?.follower_count);
  if (followers === null) throw new Error('TikTok returned no follower count');

  await prisma.tiktokUser.update({
    where: { creatorId },
    data: { follower_count: followers, lastUpdated: new Date() },
  });
}

export async function syncAllCreatorFollowers(): Promise<FollowerSyncResult> {
  const creators = await prisma.creator.findMany({
    where: {
      OR: [
        { isFacebookConnected: true, instagramUser: { isNot: null } },
        { isTiktokConnected: true, tiktokUser: { isNot: null } },
      ],
    },
    select: {
      id: true,
      userId: true,
      isFacebookConnected: true,
      isTiktokConnected: true,
      instagramUser: { select: { id: true } },
      tiktokUser: { select: { id: true } },
    },
  });

  const result: FollowerSyncResult = {
    creators: creators.length,
    instagram: { updated: 0, failed: 0 },
    tiktok: { updated: 0, failed: 0 },
    tierFailed: 0,
  };

  const syncCreator = async (creator: (typeof creators)[number]) => {
    let changed = false;

    if (creator.isFacebookConnected && creator.instagramUser) {
      try {
        await syncInstagramFollowers(creator.userId, creator.id);
        result.instagram.updated++;
        changed = true;
      } catch (error) {
        result.instagram.failed++;
        console.error(`[FollowerSync] Instagram failed for creator ${creator.id}:`, (error as Error)?.message);
      }
    }

    if (creator.isTiktokConnected && creator.tiktokUser) {
      try {
        await syncTiktokFollowers(creator.userId, creator.id);
        result.tiktok.updated++;
        changed = true;
      } catch (error) {
        result.tiktok.failed++;
        console.error(`[FollowerSync] TikTok failed for creator ${creator.id}:`, (error as Error)?.message);
      }
    }

    if (!changed) return;

    try {
      await updateCreatorTier(creator.userId);
    } catch (error) {
      result.tierFailed++;
      console.error(`[FollowerSync] Tier update failed for creator ${creator.id}:`, (error as Error)?.message);
    }
  };

  for (let i = 0; i < creators.length; i += BATCH_SIZE) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.allSettled(creators.slice(i, i + BATCH_SIZE).map(syncCreator));
    // Spread requests out so a large creator base doesn't hit platform rate limits.
    // eslint-disable-next-line no-await-in-loop
    if (i + BATCH_SIZE < creators.length) await sleep(BATCH_DELAY_MS);
  }

  return result;
}

// ---------------------------------------------------------------------------
// One run at a time (cron + superadmin button), across all server instances.

const LOCK_KEY = 'follower-sync:lock';
const LAST_RUN_KEY = 'follower-sync:last-run';
// Safety expiry in case a server dies mid-run; a normal run releases it when done.
const LOCK_TTL_SECONDS = 2 * 60 * 60;

export type FollowerSyncTrigger = 'cron' | 'manual';

export interface FollowerSyncLastRun {
  trigger: FollowerSyncTrigger;
  triggeredBy?: string;
  startedAt: string;
  finishedAt: string;
  result?: FollowerSyncResult;
  error?: string;
}

export interface FollowerSyncStatus {
  running: boolean;
  lastRun: FollowerSyncLastRun | null;
}

export async function getFollowerSyncStatus(): Promise<FollowerSyncStatus> {
  const [lock, lastRun] = await Promise.all([connection.get(LOCK_KEY), connection.get(LAST_RUN_KEY)]);
  return { running: Boolean(lock), lastRun: lastRun ? JSON.parse(lastRun) : null };
}

/**
 * Runs the sync if no other run holds the lock. Resolves to null when one is already running.
 * Await it (cron) or fire and forget (button); either way the result is saved as the last run.
 */
export async function runFollowerSyncWithLock(
  trigger: FollowerSyncTrigger,
  triggeredBy?: string,
): Promise<FollowerSyncLastRun | null> {
  const acquired = await connection.set(LOCK_KEY, trigger, 'EX', LOCK_TTL_SECONDS, 'NX');
  if (!acquired) return null;

  const startedAt = new Date().toISOString();
  const lastRun: FollowerSyncLastRun = { trigger, triggeredBy, startedAt, finishedAt: startedAt };

  try {
    lastRun.result = await syncAllCreatorFollowers();
  } catch (error) {
    lastRun.error = (error as Error)?.message ?? 'Unknown error';
  } finally {
    lastRun.finishedAt = new Date().toISOString();
    await connection.set(LAST_RUN_KEY, JSON.stringify(lastRun)).catch(() => undefined);
    await connection.del(LOCK_KEY).catch(() => undefined);
  }

  return lastRun;
}

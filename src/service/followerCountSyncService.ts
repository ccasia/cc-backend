import axios from 'axios';
import { prisma } from '@/src/prisma/prisma';
import { updateCreatorTier } from '@services/creditTierService';
import { getUsableInstagramToken, getUsableTiktokToken } from '@services/socialTokenRefreshService';

/**
 * Daily re-sync of connected follower counts. Nothing else refreshes them on a
 * schedule: connect, the media kit page and discovery only update the creator
 * they touch, so a count can sit for months and under-price a credit tier.
 *
 * Rate limits (checked 2026-12-15):
 * - TikTok /v2/user/info/: 600 requests a minute, sliding window, 429
 *   `rate_limit_exceeded`. The docs do not say per app or per token, so we
 *   assume per app and use half of it.
 * - Instagram (Business Use Case): 4800 x impressions per 24 hours for each
 *   app and account pair. One call a day per account is well inside it; only an
 *   account with almost no reach can hit 80002.
 */

const MINUTE_MS = 60 * 1000;
/** A count synced this recently (media kit page, connect) is left until tomorrow. */
const RESYNC_AFTER_MS = 20 * 60 * MINUTE_MS;
const CONCURRENCY = 5;

export const TIKTOK_CALLS_PER_MINUTE = 300;
export const INSTAGRAM_CALLS_PER_MINUTE = 120;

export type SyncOutcome = 'synced' | 'failed' | 'skipped' | 'rate_limited';

export interface PlatformSyncResult {
  evaluated: number;
  synced: number;
  failed: number;
  skipped: number;
  stoppedEarly: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` over `items` in batches of CONCURRENCY, spaced so the run never
 * goes over `callsPerMinute`. Stops at the first app-level rate limit: rows are
 * stalest first, so tomorrow's run picks up where this one stopped.
 */
export async function runPaced<T>(
  items: T[],
  callsPerMinute: number,
  work: (item: T) => Promise<SyncOutcome>,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<PlatformSyncResult> {
  const result: PlatformSyncResult = { evaluated: items.length, synced: 0, failed: 0, skipped: 0, stoppedEarly: false };
  const batchGapMs = (MINUTE_MS / callsPerMinute) * CONCURRENCY;

  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const started = Date.now();
    // eslint-disable-next-line no-await-in-loop
    const outcomes = await Promise.all(
      items.slice(i, i + CONCURRENCY).map((item) => work(item).catch((): SyncOutcome => 'failed')),
    );

    outcomes.forEach((outcome) => {
      if (outcome === 'synced') result.synced++;
      else if (outcome === 'skipped') result.skipped++;
      else result.failed++;
    });

    if (outcomes.includes('rate_limited')) {
      result.stoppedEarly = true;
      break;
    }

    const remaining = batchGapMs - (Date.now() - started);
    // eslint-disable-next-line no-await-in-loop
    if (i + CONCURRENCY < items.length && remaining > 0) await wait(remaining);
  }

  return result;
}

const toCount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;

/** TikTok answers 429 (some docs say 400) with error code `rate_limit_exceeded`. */
export const isTiktokRateLimit = (error: any): boolean =>
  error?.response?.status === 429 || error?.response?.data?.error?.code === 'rate_limit_exceeded';

/** App-wide throttles stop the run. Account-level ones (17, 613, 80002) only skip that account. */
const INSTAGRAM_APP_LIMIT_CODES = [4];
const INSTAGRAM_ACCOUNT_LIMIT_CODES = [17, 32, 613, 80002];

export const instagramLimitScope = (error: any): 'app' | 'account' | null => {
  const code = error?.response?.data?.error?.code;
  if (error?.response?.status === 429 || INSTAGRAM_APP_LIMIT_CODES.includes(code)) return 'app';
  if (INSTAGRAM_ACCOUNT_LIMIT_CODES.includes(code)) return 'account';
  return null;
};

const describeError = (error: any) => ({
  status: error?.response?.status,
  error: error?.response?.data?.error,
  message: error?.message,
});

const refreshTier = async (userId: string, label: string) => {
  try {
    await updateCreatorTier(userId);
  } catch (error) {
    console.warn(`[${label}] Tier update failed for user ${userId}:`, (error as Error)?.message);
  }
};

export async function syncTiktokFollowerCounts(now: Date = new Date()): Promise<PlatformSyncResult> {
  const rows = await prisma.tiktokUser.findMany({
    where: {
      creator: { isTiktokConnected: true },
      OR: [{ lastUpdated: null }, { lastUpdated: { lt: new Date(now.getTime() - RESYNC_AFTER_MS) } }],
    },
    orderBy: { lastUpdated: { sort: 'asc', nulls: 'first' } },
    select: {
      creatorId: true,
      follower_count: true,
      creator: { select: { userId: true, tiktokData: true } },
    },
  });

  const due = rows.filter((row) => (row.creator?.tiktokData as { refresh_token?: unknown })?.refresh_token);

  const result = await runPaced(due, TIKTOK_CALLS_PER_MINUTE, async (row) => {
    try {
      const accessToken = await getUsableTiktokToken(row.creatorId, row.creator.tiktokData, now);
      const res = await axios.get('https://open.tiktokapis.com/v2/user/info/', {
        params: { fields: 'follower_count,following_count,likes_count' },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const user = res.data?.data?.user;
      const followerCount = toCount(user?.follower_count);
      if (followerCount === null) return 'failed';

      await prisma.tiktokUser.update({
        where: { creatorId: row.creatorId },
        data: {
          follower_count: followerCount,
          following_count: toCount(user?.following_count) ?? undefined,
          likes_count: toCount(user?.likes_count) ?? undefined,
          lastUpdated: new Date(),
        },
      });

      if (followerCount !== row.follower_count) await refreshTier(row.creator.userId, 'TiktokFollowerSync');
      return 'synced';
    } catch (error) {
      if (isTiktokRateLimit(error)) return 'rate_limited';
      console.error(`[TiktokFollowerSync] Failed for creator ${row.creatorId}:`, describeError(error));
      return 'failed';
    }
  });

  return { ...result, skipped: result.skipped + (rows.length - due.length), evaluated: rows.length };
}

export async function syncInstagramFollowerCounts(now: Date = new Date()): Promise<PlatformSyncResult> {
  const nowUnix = Math.floor(now.getTime() / 1000);
  const rows = await prisma.instagramUser.findMany({
    where: {
      creator: { isFacebookConnected: true },
      AND: [
        { OR: [{ expiresIn: null }, { expiresIn: { gt: nowUnix } }] },
        { OR: [{ lastUpdated: null }, { lastUpdated: { lt: new Date(now.getTime() - RESYNC_AFTER_MS) } }] },
      ],
    },
    orderBy: { lastUpdated: { sort: 'asc', nulls: 'first' } },
    select: {
      creatorId: true,
      accessToken: true,
      expiresIn: true,
      followers_count: true,
      creator: { select: { userId: true } },
    },
  });

  const due = rows.filter((row) => row.accessToken);

  const result = await runPaced(due, INSTAGRAM_CALLS_PER_MINUTE, async (row) => {
    try {
      const accessToken = await getUsableInstagramToken(row, now);
      const res = await axios.get('https://graph.instagram.com/v22.0/me', {
        params: { access_token: accessToken, fields: 'followers_count,follows_count,media_count' },
      });

      const followerCount = toCount(res.data?.followers_count);
      if (followerCount === null) return 'failed';

      await prisma.instagramUser.update({
        where: { creatorId: row.creatorId },
        data: {
          followers_count: followerCount,
          follows_count: toCount(res.data?.follows_count) ?? undefined,
          media_count: toCount(res.data?.media_count) ?? undefined,
          lastUpdated: new Date(),
        },
      });

      if (followerCount !== row.followers_count) await refreshTier(row.creator.userId, 'InstagramFollowerSync');
      return 'synced';
    } catch (error) {
      const scope = instagramLimitScope(error);
      if (scope === 'app') return 'rate_limited';
      if (scope === 'account') return 'skipped';
      console.error(`[InstagramFollowerSync] Failed for creator ${row.creatorId}:`, describeError(error));
      return 'failed';
    }
  });

  return { ...result, skipped: result.skipped + (rows.length - due.length), evaluated: rows.length };
}

/** Daily cron. The platforms have separate limits, so they run side by side. */
export async function syncConnectedFollowerCounts(now: Date = new Date()) {
  const [tiktok, instagram] = await Promise.allSettled([
    syncTiktokFollowerCounts(now),
    syncInstagramFollowerCounts(now),
  ]);

  return {
    tiktok: tiktok.status === 'fulfilled' ? tiktok.value : tiktok.reason?.message,
    instagram: instagram.status === 'fulfilled' ? instagram.value : instagram.reason?.message,
  };
}

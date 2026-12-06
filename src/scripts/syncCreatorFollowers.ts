/**
 * Runs the daily follower sync once, right now (same job the 04:00 cron runs).
 *
 * Fetches the current follower count from Instagram/TikTok for every connected creator,
 * saves it, and recalculates each creator's live tier. Campaign tiers already saved on
 * shortlisted creators and agreements are not touched.
 *
 * Run with: yarn sync-followers
 */

// Must load first: the token encryption helpers read ENCRYPTION_KEY when imported.
import 'dotenv/config';
import { syncAllCreatorFollowers } from '@services/followerSyncService';
import { prisma } from '@/src/prisma/prisma';

async function main() {
  const startedAt = Date.now();
  console.log('[FollowerSync] Starting manual run...');

  try {
    const result = await syncAllCreatorFollowers();
    console.log('[FollowerSync] Done in', `${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('[FollowerSync] Manual run failed:', error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    // Imported modules (socket, queues) can keep the process alive; this is a one-off run.
    process.exit();
  }
}

main();

import { CronJob } from 'cron';

import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import LocalizedFormat from 'dayjs/plugin/localizedFormat';
import { saveNotification } from '@controllers/notificationController';

import {
  reminderDueDate,
  escalationAgreementUnsigned,
  escalationDraftNotSubmitted,
  escalationPostingNotSubmitted,
} from '@helper/notification';
import { fetchInsightsForAllCampaigns } from '@services/insightFetchService';
import { capturePostEngagementSnapshots } from '@services/postEngagementSnapshotService';
import { emitter } from './socketEmitter';
import { queueDailyPostScrapes } from '@services/postMetricsScrape/dailyPostScrapes';
import { snapshotLeaderboard } from '../modules/gamification';
import { publishDueReleaseNotes } from '@modules/release-note';
import { syncLatestVersionsFromStores } from '@modules/app-version';
import { sendArchetypeQuizPushForToday } from '@modules/archetype-quiz';
import { reconcileStuckLogistics } from '../service/logisticsService';
import { refreshDueInstagramTokens, refreshDueTiktokTokens } from '@services/socialTokenRefreshService';
import { syncConnectedFollowerCounts } from '@services/followerCountSyncService';
import { runFollowerSyncWithLock } from '@services/followerSyncService';
import { prisma } from '@/src/prisma/prisma';

dayjs.extend(LocalizedFormat);
dayjs.extend(utc);
dayjs.extend(timezone);

const mapping: any = {
  AGREEMENT_FORM: 'Agreement',
  FIRST_DRAFT: 'Draft',
  FINAL_DRAFT: 'Draft',
  POSTING: 'Posting',
};

new CronJob(
  '0 0 * * *', // cronTime
  async function () {
    const today = dayjs().tz('Asia/Kuala_Lumpur').startOf('day').toISOString();
    const todayStart = dayjs().tz('Asia/Kuala_Lumpur').startOf('day').toDate();
    const todayEnd = dayjs().tz('Asia/Kuala_Lumpur').endOf('day').toDate();

    await prisma.campaign.updateMany({
      where: {
        status: 'SCHEDULED',

        campaignBrief: {
          startDate: {
            gte: todayStart,
            lte: todayEnd,
          },
        },
      },
      data: {
        status: 'ACTIVE',
        publishedAt: new Date(),
      },
    });

    // Update campaign timeline status
    await prisma.campaignTimeline.updateMany({
      where: {
        endDate: {
          equals: today,
        },
      },
      data: {
        status: 'CLOSED',
      },
    });

    // Remind creator about due date
    const submissions = await prisma.submission.findMany({ include: { submissionType: true, campaign: true } });

    submissions.map(async (submission) => {
      const startTrigger = dayjs(submission.dueDate).subtract(2, 'day');
      const today = dayjs();

      if (
        !submission.content &&
        (startTrigger.isBefore(today, 'date') || startTrigger.isSame(today, 'date')) &&
        today.isBefore(dayjs(submission.dueDate), 'date')
      ) {
        const { title, message } = reminderDueDate(
          submission.campaign.name,
          dayjs(submission.dueDate).format('D MMMM, YYYY'),
          mapping[submission.submissionType.type],
        ) as any;

        const data = await saveNotification({
          userId: submission.userId,
          entity: 'Timeline',
          message: message,
          title: title,
          entityId: submission.campaignId,
        });

        emitter.to(submission.userId).emit('notification', data);
      }
    });
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur', // timeZone
);

const AGREEMENT_ESCALATION_DAYS = [1, 2, 4, 7]; // days after agreement sent
const DRAFT_ESCALATION_DAYS = [3]; // days after the draft step became active (still unsubmitted)
const POSTING_ESCALATION_DAYS = [3]; // days after the posting step became active (still unsubmitted)

new CronJob(
  '0 9 * * *',
  async function () {
    const now = dayjs().tz('Asia/Kuala_Lumpur');
    const daysSince = (from: Date | null | undefined) =>
      from ? now.startOf('day').diff(dayjs(from).tz('Asia/Kuala_Lumpur').startOf('day'), 'day') : null;

    const notify = async (
      userId: string,
      campaignId: string,
      submissionId: string,
      built: { title: string; message: string },
    ) => {
      const data = await saveNotification({
        userId,
        entity: 'Timeline',
        message: built.message,
        title: built.title,
        entityId: campaignId,
        submissionId,
      });
      if (userId) emitter.to(userId).emit('notification', data);
    };

    try {
      // 1. Agreement Unsigned — agreement sent but AGREEMENT_FORM submission not yet signed.
      const agreements = await prisma.creatorAgreement.findMany({
        where: { isSent: true },
      });

      for (const agreement of agreements) {
        const elapsed = daysSince(agreement.completedAt);
        if (elapsed === null || !AGREEMENT_ESCALATION_DAYS.includes(elapsed)) continue;

        const submission = await prisma.submission.findFirst({
          where: {
            userId: agreement.userId,
            campaignId: agreement.campaignId,
            submissionType: { type: 'AGREEMENT_FORM' },
            contentOrder: agreement.round,
          },
          include: { campaign: { select: { name: true } } },
        });

        // Still unsigned = no content submitted and not yet approved.
        if (!submission || submission.content || submission.status === 'APPROVED') continue;

        await notify(
          agreement.userId,
          agreement.campaignId,
          submission.id,
          escalationAgreementUnsigned(submission.campaign.name),
        );
      }

      // 2. Draft not submitted (v4 VIDEO) — the creator still hasn't uploaded a draft.
      // v4 VIDEO submissions have no startDate/dueDate, so anchor on createdAt (when the
      // step became active = agreement approved).
      const pendingDrafts = await prisma.submission.findMany({
        where: {
          submissionVersion: 'v4',
          content: null,
          submissionType: { type: 'VIDEO' },
          status: 'NOT_STARTED',
        },
        include: { campaign: { select: { name: true } } },
      });

      for (const submission of pendingDrafts) {
        const elapsed = daysSince(submission.createdAt);
        if (elapsed === null || !DRAFT_ESCALATION_DAYS.includes(elapsed)) continue;

        await notify(
          submission.userId,
          submission.campaignId,
          submission.id,
          escalationDraftNotSubmitted(submission.campaign.name),
        );
      }

      // 3. Posting link not submitted (v4 VIDEO) — the video is approved but the creator
      // hasn't dropped the posting link yet (link is stored in `content`; adding it moves
      // the submission to APPROVE_LINK). Anchor on approvedAt (fallback updatedAt).
      const pendingPostingLinks = await prisma.submission.findMany({
        where: {
          submissionVersion: 'v4',
          content: null,
          submissionType: { type: 'VIDEO' },
          status: { in: ['APPROVED', 'CLIENT_APPROVED'] },
        },
        include: { campaign: { select: { name: true } } },
      });

      for (const submission of pendingPostingLinks) {
        const elapsed = daysSince(submission.approvedAt ?? submission.updatedAt);
        if (elapsed === null || !POSTING_ESCALATION_DAYS.includes(elapsed)) continue;

        await notify(
          submission.userId,
          submission.campaignId,
          submission.id,
          escalationPostingNotSubmitted(submission.campaign.name),
        );
      }
    } catch (error) {
      console.error('[Cronjob] Escalation reminders failed:', error);
    }
  },
  null,
  true,
  'Asia/Kuala_Lumpur',
);

// Daily insight collection cronjob - runs at 12 AM Asia/Kuala_Lumpur time
// Collects Instagram/TikTok metrics for all active campaigns with posting URLs
new CronJob(
  '0 0 * * *', // 12:00 AM daily
  async function () {
    console.log('[Cronjob] Starting daily insight collection at', dayjs().tz('Asia/Kuala_Lumpur').format());

    try {
      const result = await fetchInsightsForAllCampaigns();

      console.log('[Cronjob] Daily insight collection completed:', {
        processed: result.processed,
        success: result.success,
        failed: result.failed,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Daily insight collection failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

// Daily Bright Data scrape - runs at 12 AM Asia/Kuala_Lumpur time
// Scrapes posts of creators with no connected account until their campaign period ends
new CronJob(
  '0 0 * * *', // 12:00 AM daily
  async function () {
    console.log('[Cronjob] Starting daily post scrape at', dayjs().tz('Asia/Kuala_Lumpur').format());

    try {
      const result = await queueDailyPostScrapes();

      console.log('[Cronjob] Daily post scrape queued:', {
        evaluated: result.evaluated,
        queued: result.queued,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Daily post scrape failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  '0 1 * * *',
  async function () {
    console.log('[Cronjob] Starting post engagement snapshot collection at', dayjs().tz('Asia/Kuala_Lumpur').format());

    try {
      const result = await capturePostEngagementSnapshots();

      console.log('[Cronjob] Post engagement snapshot collection completed:', {
        processed: result.processed,
        captured: result.captured,
        skipped: result.skipped,
        failed: result.failed,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Post engagement snapshot collection failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  '30 0 1 * *',
  async function () {
    const periodId = dayjs().tz('Asia/Kuala_Lumpur').subtract(1, 'month').format('YYYY-MM');

    console.log('[Cronjob] Starting leaderboard snapshot for', periodId);

    try {
      const result = await snapshotLeaderboard(periodId);

      console.log('[Cronjob] Leaderboard snapshot completed:', {
        periodId: result.periodId,
        ranked: result.ranked,
        awarded: result.awarded,
        skipped: result.skipped,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Leaderboard snapshot failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  '15 2 * * *', // 02:15 AM daily
  async function () {
    console.log('[Cronjob] Starting logistics reconciliation at', dayjs().tz('Asia/Kuala_Lumpur').format());

    try {
      const result = await reconcileStuckLogistics();

      console.log('[Cronjob] Logistics reconciliation completed:', {
        scanned: result.scanned,
        completed: result.completed,
        failed: result.failed,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Logistics reconciliation failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

// Instagram tokens can only be refreshed before they expire, and TikTok refresh
// tokens lapse after 180 days unused, so keep every connection alive here.
new CronJob(
  '30 3 * * *', // 03:30 AM daily
  async function () {
    const [instagram, tiktok] = await Promise.allSettled([refreshDueInstagramTokens(), refreshDueTiktokTokens()]);

    console.log('[Cronjob] Social token refresh completed:', {
      instagram: instagram.status === 'fulfilled' ? instagram.value : instagram.reason?.message,
      tiktok: tiktok.status === 'fulfilled' ? tiktok.value : tiktok.reason?.message,
      timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
    });
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

// Follower counts otherwise refresh only when a media kit is opened, so refresh them (and the
// creator's live tier) daily. Runs after the 03:30 token refresh so tokens are fresh.
new CronJob(
  '0 4 * * *', // 04:00 AM daily
  async function () {
    try {
      const run = await runFollowerSyncWithLock('cron');
      if (!run) {
        console.log('[Cronjob] Follower sync skipped: a run is already in progress');
        return;
      }
      console.log('[Cronjob] Follower sync completed:', {
        ...run,
        timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
      });
    } catch (error) {
      console.error('[Cronjob] Follower sync failed:', (error as Error)?.message);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

// Connected follower counts only change on connect or a media kit view, so re-sync them daily.
// Runs after the token refresh, and apart from the midnight jobs that share the same API quotas.
new CronJob(
  '30 4 * * *', // 04:30 AM daily
  async function () {
    const result = await syncConnectedFollowerCounts();

    console.log('[Cronjob] Follower count sync completed:', {
      ...result,
      timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
    });
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  '0 0,8,16 * * *', // 00:00, 08:00, 16:00 MYT
  async function () {
    try {
      const result = await publishDueReleaseNotes();

      if (result.published > 0) {
        console.log('[Cronjob] Published scheduled release notes:', {
          published: result.published,
          timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
        });
      }
    } catch (error) {
      console.error('[Cronjob] Scheduled release note publish failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  '20 * * * *', // hourly at :20 — raise mobile latestVersion once a store release is live
  async function () {
    const result = await syncLatestVersionsFromStores();
    if (result.ios === 'updated' || result.android === 'updated') {
      console.log('[Cronjob] App store version sync:', result);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

new CronJob(
  // Each quiz push has its own MYT send time, so check every minute. A run after a missed time
  // catches up for a few hours; the push log makes sure each day sends only once.
  '* * * * *',
  async function () {
    try {
      const result = await sendArchetypeQuizPushForToday();

      if (result.sent) {
        console.log('[Cronjob] Archetype quiz push sent:', {
          date: result.date,
          recipients: result.recipients,
          timestamp: dayjs().tz('Asia/Kuala_Lumpur').format(),
        });
      }
    } catch (error) {
      console.error('[Cronjob] Archetype quiz push failed:', error);
    }
  },
  null, // onComplete
  true, // start
  'Asia/Kuala_Lumpur',
);

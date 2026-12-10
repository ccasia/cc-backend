/**
 * Repair follower counts and creator tiers after the follower-count unification.
 *
 *  1. Saved counts (Creator.manualInstagramFollowerCount / manualTiktokFollowerCount): sets one to the
 *     newest scrape when the newest event for that creator and platform is a scrape that disagrees
 *     (planSavedCountFix). A count typed after the scrape (a CreatorFollowerReading) stays. Each fix is
 *     logged as a SCRAPE CreatorFollowerReading. Fixes with a later override in the audit log are
 *     flagged "check" so you can review them before --apply.
 *  2. Creator tiers (Creator.creditTierId): recomputes every creator's headline tier
 *     (headlineFollowerCount), using the fixed counts.
 *  3. Campaign shortlists: never changed. It lists shortlists whose count differs from the scrape run
 *     for that campaign, so a superadmin can decide. A tier saved at approval is locked on purpose.
 *
 * Dry run by default: prints every change and writes nothing. Run it again with --apply to write.
 * Running it twice changes nothing the second time.
 *
 * Usage (inside the backend container):
 *   npx tsx src/scripts/repairFollowerCounts.ts
 *   npx tsx src/scripts/repairFollowerCounts.ts --apply
 */
import { PrismaClient } from '@prisma/client';

import { headlineFollowerCount } from '../utils/followerReading';
import { followerReadingWrite } from '../utils/followerReadingWriter';
import { FollowerEvent, planSavedCountFix, RepairPlatform, tierForCount } from '../utils/followerRepair';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const SCRAPED_STATUSES = new Set(['READY', 'INSUFFICIENT_DATA']);
const PAGE_SIZE = 500;

const asPlatform = (value?: string | null): RepairPlatform | null =>
  value === 'instagram' || value === 'tiktok' ? value : null;

const eventKey = (userId: string, platform: RepairPlatform) => `${userId}:${platform}`;

interface SavedCountFix {
  userId: string;
  name: string;
  platform: RepairPlatform;
  from: number | null;
  to: number;
  campaignId: string | null;
  note: string | null;
}

interface DroppedScrape {
  userId: string;
  campaignId: string;
  platform: RepairPlatform;
  scraped: number;
}

async function collectEvents() {
  const events = new Map<string, FollowerEvent[]>();
  const laterOverrides = new Map<string, string[]>();
  const dropped = new Map<string, DroppedScrape>();
  const push = (userId: string, platform: RepairPlatform, event: FollowerEvent) => {
    const key = eventKey(userId, platform);
    events.set(key, [...(events.get(key) ?? []), event]);
  };

  // Audits are trusted for scrapes only. A `manual_override` audit is also written when a scrape lands
  // on a pitch that already had a count (and by the old shortlist bug), so it cannot prove a human
  // typed after the scrape. Those are shown as notes for review instead.
  const audits = await prisma.guestCreatorMetricAudit.findMany({
    where: { extractionId: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: {
      source: true,
      finalFollowerCount: true,
      createdAt: true,
      pitch: { select: { userId: true, campaignId: true } },
      extraction: {
        select: { platform: true, status: true, resultFollowerCount: true, completedAt: true, campaignId: true },
      },
    },
  });

  for (const audit of audits) {
    const extraction = audit.extraction;
    const platform = asPlatform(extraction?.platform);
    const scraped = extraction?.resultFollowerCount ?? 0;
    if (!extraction || !platform || !SCRAPED_STATUSES.has(extraction.status) || scraped <= 0) continue;
    const { userId, campaignId } = audit.pitch;
    const at = extraction.completedAt ?? audit.createdAt;
    push(userId, platform, { kind: 'scrape', followerCount: scraped, at, campaignId: extraction.campaignId });

    const key = eventKey(userId, platform);
    const final = audit.finalFollowerCount ?? 0;
    if (audit.source === 'manual_override' && final > 0 && final !== scraped) {
      laterOverrides.set(key, [...(laterOverrides.get(key) ?? []), `${final} kept on ${campaignId}`]);
    }

    // The pitch kept another count, so the scrape never reached that campaign (later audits win).
    const pitchKey = `${userId}:${campaignId}`;
    if (final !== scraped) dropped.set(pitchKey, { userId, campaignId, platform, scraped });
    else dropped.delete(pitchKey);
  }

  const readings = await prisma.creatorFollowerReading.findMany({
    where: { source: { not: 'BACKFILL' }, platform: { in: ['instagram', 'tiktok'] }, followerCount: { gt: 0 } },
    select: {
      platform: true,
      followerCount: true,
      source: true,
      createdAt: true,
      campaignId: true,
      creator: { select: { userId: true } },
    },
  });

  for (const reading of readings) {
    const platform = asPlatform(reading.platform);
    if (!platform) continue;
    push(reading.creator.userId, platform, {
      kind: reading.source === 'SCRAPE' ? 'scrape' : 'typed',
      followerCount: reading.followerCount as number,
      at: reading.createdAt,
      campaignId: reading.campaignId,
    });
  }

  return { events, laterOverrides, dropped: [...dropped.values()] };
}

async function planSavedCountFixes(
  events: Map<string, FollowerEvent[]>,
  laterOverrides: Map<string, string[]>,
): Promise<SavedCountFix[]> {
  const userIds = [...new Set([...events.keys()].map((key) => key.split(':')[0]))];
  const creators = await prisma.creator.findMany({
    where: { userId: { in: userIds } },
    select: {
      userId: true,
      manualInstagramFollowerCount: true,
      manualTiktokFollowerCount: true,
      user: { select: { name: true } },
    },
  });

  return creators.flatMap((creator) =>
    (['instagram', 'tiktok'] as const).flatMap((platform) => {
      const saved = platform === 'tiktok' ? creator.manualTiktokFollowerCount : creator.manualInstagramFollowerCount;
      const plan = planSavedCountFix(saved, events.get(eventKey(creator.userId, platform)) ?? []);
      if (plan.action !== 'update') return [];
      return [
        {
          userId: creator.userId,
          name: creator.user?.name ?? '(no name)',
          platform,
          from: plan.from,
          to: plan.to,
          campaignId: plan.campaignId,
          note: laterOverrides.get(eventKey(creator.userId, platform))?.join('; ') ?? null,
        },
      ];
    }),
  );
}

async function planTierChanges(fixes: SavedCountFix[]) {
  const tiers = await prisma.creditTier.findMany();
  const tierName = new Map(tiers.map((tier) => [tier.id, tier.name]));
  const fixed = new Map(fixes.map((fix) => [eventKey(fix.userId, fix.platform), fix.to]));
  const changes: { userId: string; from: string | null; to: string | null }[] = [];

  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.creator.findMany({
      take: PAGE_SIZE,
      ...(cursor && { skip: 1, cursor: { id: cursor } }),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        userId: true,
        creditTierId: true,
        manualFollowerCount: true,
        manualInstagramFollowerCount: true,
        manualTiktokFollowerCount: true,
        instagramUser: { select: { followers_count: true } },
        tiktokUser: { select: { follower_count: true } },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;

    for (const creator of page) {
      const counts = {
        ...creator,
        manualInstagramFollowerCount:
          fixed.get(eventKey(creator.userId, 'instagram')) ?? creator.manualInstagramFollowerCount,
        manualTiktokFollowerCount: fixed.get(eventKey(creator.userId, 'tiktok')) ?? creator.manualTiktokFollowerCount,
      };
      const target = tierForCount(tiers, headlineFollowerCount(counts))?.id ?? null;
      if (target !== creator.creditTierId)
        changes.push({ userId: creator.userId, from: creator.creditTierId, to: target });
    }
  }

  return { changes, tierName };
}

async function reportDroppedScrapes(dropped: DroppedScrape[]) {
  const rows = await Promise.all(
    dropped.map(async (item) => {
      const [shortlist, sentAgreement, campaign, user] = await Promise.all([
        prisma.shortListedCreator.findUnique({
          where: { userId_campaignId: { userId: item.userId, campaignId: item.campaignId } },
          select: { followerCount: true, selectedPlatform: true, creditTier: { select: { name: true } } },
        }),
        prisma.creatorAgreement.findFirst({
          where: { userId: item.userId, campaignId: item.campaignId, isSent: true },
          select: { id: true },
        }),
        prisma.campaign.findUnique({ where: { id: item.campaignId }, select: { campaignId: true, name: true } }),
        prisma.user.findUnique({ where: { id: item.userId }, select: { name: true } }),
      ]);
      if (!shortlist || shortlist.followerCount === item.scraped) return null;
      return { ...item, shortlist, sent: Boolean(sentAgreement), campaign, name: user?.name ?? '(no name)' };
    }),
  );

  return rows.filter((row): row is NonNullable<typeof row> => row !== null);
}

async function main() {
  console.log(APPLY ? 'APPLY: writing changes.\n' : 'DRY RUN: nothing is written. Re-run with --apply to write.\n');

  const { events, laterOverrides, dropped } = await collectEvents();

  const fixes = await planSavedCountFixes(events, laterOverrides);
  console.log(`1. Saved counts to fix: ${fixes.length}`);
  for (const fix of fixes) {
    const note = fix.note ? `  [check: an audit says ${fix.note}]` : '';
    console.log(`   ${fix.name} (${fix.userId}) ${fix.platform}: ${fix.from ?? 'empty'} -> ${fix.to}${note}`);
  }

  const { changes, tierName } = await planTierChanges(fixes);
  const byMove = new Map<string, number>();
  for (const change of changes) {
    const move = `${tierName.get(change.from ?? '') ?? 'none'} -> ${tierName.get(change.to ?? '') ?? 'none'}`;
    byMove.set(move, (byMove.get(move) ?? 0) + 1);
  }
  console.log(`\n2. Creator tiers to change: ${changes.length}`);
  for (const [move, count] of [...byMove].sort((a, b) => b[1] - a[1])) console.log(`   ${move}: ${count}`);

  const report = await reportDroppedScrapes(dropped);
  console.log(`\n3. Shortlists whose count differs from that campaign's scrape (not changed): ${report.length}`);
  for (const row of report) {
    console.log(
      `   ${row.campaign?.campaignId ?? row.campaignId} ${row.campaign?.name ?? ''} | ${row.name} (${row.userId}) ` +
        `${row.platform}: shortlist ${row.shortlist.followerCount ?? 'empty'}, scraped ${row.scraped}, ` +
        `tier ${row.shortlist.creditTier?.name ?? 'not saved'}, agreement ${row.sent ? 'sent' : 'not sent'}`,
    );
  }

  if (!APPLY) return;

  for (const fix of fixes) {
    await prisma.creator.update({
      where: { userId: fix.userId },
      data: followerReadingWrite({
        platform: fix.platform,
        followerCount: fix.to,
        source: 'SCRAPE',
        campaignId: fix.campaignId,
      }),
    });
  }

  const byTarget = new Map<string | null, string[]>();
  for (const change of changes) byTarget.set(change.to, [...(byTarget.get(change.to) ?? []), change.userId]);
  for (const [creditTierId, userIds] of byTarget) {
    for (let i = 0; i < userIds.length; i += PAGE_SIZE) {
      await prisma.creator.updateMany({
        where: { userId: { in: userIds.slice(i, i + PAGE_SIZE) } },
        data: { creditTierId, tierUpdatedAt: new Date() },
      });
    }
  }

  console.log(`\nWrote ${fixes.length} saved counts and ${changes.length} creator tiers.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect())
  .catch(() => undefined);

import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { logAdminChange } from '@services/campaignServices';
import { moveBookmarks, moveDiscoveryProfiles } from '@services/creatorDiscoveryProfileService';
import { prisma } from '@/src/prisma/prisma';
import { syncCampaignCreditCounters } from '@modules/campaign/agreement/agreement.service';

type SwapUser = Prisma.UserGetPayload<{ include: { creator: true } }>;
interface SwapUsers {
  guestUser: SwapUser;
  platformUser: SwapUser;
}

/** Loads both users and checks that one is a guest and the other an active platform creator. */
async function loadSwapUsers(
  guestUserId: string,
  platformUserId: string,
): Promise<SwapUsers | { status: number; message: string }> {
  // Validate guest user exists and is actually a guest
  const guestUser = await prisma.user.findUnique({
    where: { id: guestUserId },
    include: { creator: true },
  });

  if (!guestUser) {
    return { status: 404, message: 'Guest user not found.' };
  }

  if (guestUser.status !== 'guest' || !guestUser.creator?.isGuest) {
    return { status: 400, message: 'The specified user is not a guest creator.' };
  }

  // Validate platform user exists and is active
  const platformUser = await prisma.user.findUnique({
    where: { id: platformUserId },
    include: { creator: true },
  });

  if (!platformUser) {
    return { status: 404, message: 'Platform creator not found.' };
  }

  if (platformUser.status !== 'active') {
    return { status: 400, message: 'Platform creator must be active to be assigned to campaigns.' };
  }

  if (!platformUser.creator || platformUser.creator.isGuest) {
    return { status: 400, message: 'The specified user is not a valid platform creator.' };
  }

  return { guestUser, platformUser };
}

async function logLinkInCampaigns(
  tx: Prisma.TransactionClient,
  { guestUser, platformUser }: SwapUsers,
  campaignIds: string[],
  adminId: string | undefined,
) {
  const guestName = guestUser.name?.trim() || 'Non-platform creator';
  const platformName = platformUser.name?.trim() || 'a platform creator';
  const guestLink =
    guestUser.creator?.profileLink ||
    guestUser.creator?.instagramProfileLink ||
    guestUser.creator?.tiktokProfileLink ||
    null;
  await tx.campaignLog.createMany({
    data: campaignIds.map((campaignId) => ({
      campaignId,
      adminId: adminId ?? null,
      message: `Linked non-platform creator ${guestName} to ${platformName}`,
      metadata: {
        action: 'link_creator',
        guestUserId: guestUser.id,
        guestName,
        guestProfileLink: guestLink,
        platformUserId: platformUser.id,
        platformName,
        platformEmail: platformUser.email,
      },
    })),
  });
}

const CREATOR_METRIC_FIELDS = [
  'manualFollowerCount',
  'manualInstagramFollowerCount',
  'manualTiktokFollowerCount',
  'manualInstagramEngagementRate',
  'manualTiktokEngagementRate',
] as const;

const isEmptyMetric = (value: number | null | undefined) => value == null || value === 0;

/**
 * Copies the guest's creator-level metrics and tier into the platform creator's
 * empty fields. The Creator Master List falls back to these in every campaign.
 */
async function copyGuestMetrics(tx: Prisma.TransactionClient, { guestUser, platformUser }: SwapUsers) {
  const guest = guestUser.creator;
  const platform = platformUser.creator;
  if (!guest || !platform) return;

  const data: Prisma.CreatorUncheckedUpdateInput = {};
  for (const field of CREATOR_METRIC_FIELDS) {
    if (isEmptyMetric(platform[field]) && !isEmptyMetric(guest[field])) data[field] = guest[field];
  }
  if (!platform.creditTierId && guest.creditTierId) data.creditTierId = guest.creditTierId;
  if (!platform.profileLink && guest.profileLink) data.profileLink = guest.profileLink;
  if (Object.keys(data).length === 0) return;

  await tx.creator.update({ where: { id: platform.id }, data });
  console.log(`[SWAP] Copied guest metrics to platform creator: ${Object.keys(data).join(', ')}`);
}

/** Moves one campaign's guest records (shortlist, pitch, submissions, agreements, logistics, thread) to the platform creator. */
async function swapGuestInCampaign(
  tx: Prisma.TransactionClient,
  { guestUser, platformUser }: SwapUsers,
  campaignId: string,
  // False when copyGuestMetrics already owns the creator-level fields (link across campaigns).
  copyCreatorFields = true,
) {
  const guestUserId = guestUser.id;
  const platformUserId = platformUser.id;

  // 1. Get guest creator's current data before swap (from shortlist or pitch)
  const guestShortlist = await tx.shortListedCreator.findUnique({
    where: {
      userId_campaignId: {
        userId: guestUserId,
        campaignId,
      },
    },
  });

  const guestPitch = await tx.pitch.findFirst({
    where: {
      userId: guestUserId,
      campaignId,
    },
  });

  // Guest must exist in either shortlist or pitch table
  if (!guestShortlist && !guestPitch) {
    throw new Error('Guest creator is not shortlisted or pitched for this campaign.');
  }

  console.log(`[SWAP] Found guest shortlist:`, guestShortlist);
  console.log(`[SWAP] Found guest pitch:`, guestPitch?.id);

  // Fallback for tier snapshot when shortlist row hasn't been created yet
  const guestCreator = await tx.creator.findUnique({
    where: { userId: guestUserId },
    include: { creditTier: true },
  });

  // Pitch.followerCount is free text; it holds the count the admin typed when sourcing.
  const guestFollowerDigits = String(guestPitch?.followerCount ?? '').replace(/\D/g, '');
  const parsedGuestFollowerCount = Number.parseInt(guestFollowerDigits, 10);
  const guestFollowerCount =
    Number.isFinite(parsedGuestFollowerCount) && parsedGuestFollowerCount > 0 ? parsedGuestFollowerCount : null;

  // Store guest data to transfer - prioritize shortlist data, fallback to pitch data.
  // selectedPlatform and followerCount are the admin's sourcing decision for this campaign;
  // losing them here is what lets the agreement fall back to the creator's own media kit.
  const transferData = {
    ugcVideos: guestShortlist?.ugcVideos ?? guestPitch?.ugcCredits ?? null,
    amount: guestShortlist?.amount ?? guestPitch?.amount ?? null,
    currency: guestShortlist?.currency ?? null,
    adminComments: guestShortlist?.adminComments ?? guestPitch?.adminComments ?? null,
    isAgreementReady: guestShortlist?.isAgreementReady ?? false,
    isCampaignDone: guestShortlist?.isCampaignDone ?? false,
    isCreatorPaid: guestShortlist?.isCreatorPaid ?? false,
    shortlisted_date: guestShortlist?.shortlisted_date ?? new Date(),
    creditTierId: guestShortlist?.creditTierId ?? guestCreator?.creditTierId ?? null,
    creditPerVideo: guestShortlist?.creditPerVideo ?? guestCreator?.creditTier?.creditsPerVideo ?? null,
    selectedPlatform: guestShortlist?.selectedPlatform ?? guestPitch?.selectedPlatform ?? null,
    followerCount: guestShortlist?.followerCount ?? guestFollowerCount,
  };

  // Transfer guest creator's profileLink to platform creator
  if (copyCreatorFields && guestUser.creator?.profileLink && platformUser.creator) {
    await tx.creator.update({
      where: { id: platformUser.creator.id },
      data: {
        profileLink: guestUser.creator.profileLink,
      },
    });
    console.log(`[SWAP] Transferred guest profile link to platform creator: ${guestUser.creator.profileLink}`);
  }

  // Carry the follower count the admin sourced onto the platform creator. It is recorded
  // per platform, so copy the platform-specific fields - the legacy manualFollowerCount is
  // not what the guest shortlist writes.
  // Threads has no per-platform column, so a Threads count is never copied into one.
  const sourcedPlatform = guestShortlist?.selectedPlatform ?? guestPitch?.selectedPlatform;
  if (copyCreatorFields && platformUser.creator && guestCreator && sourcedPlatform !== 'threads') {
    const guestPlatform = sourcedPlatform;
    const manualCount =
      guestPlatform === 'tiktok' ? guestCreator.manualTiktokFollowerCount : guestCreator.manualInstagramFollowerCount;
    const followerCountToCopy = (manualCount ?? 0) > 0 ? manualCount : guestFollowerCount;

    if (followerCountToCopy != null && followerCountToCopy > 0) {
      await tx.creator.update({
        where: { id: platformUser.creator.id },
        data:
          guestPlatform === 'tiktok'
            ? { manualTiktokFollowerCount: followerCountToCopy }
            : { manualInstagramFollowerCount: followerCountToCopy },
      });
      console.log(
        `[SWAP] Transferred sourced ${guestPlatform ?? 'instagram'} follower count (${followerCountToCopy}) to platform creator`,
      );
    }
  }

  // 2. Delete old shortlist entry for guest (if exists)
  if (guestShortlist) {
    await tx.shortListedCreator.delete({
      where: {
        userId_campaignId: {
          userId: guestUserId,
          campaignId,
        },
      },
    });
    console.log(`[SWAP] Deleted guest shortlist entry`);
  } else {
    console.log(`[SWAP] No guest shortlist entry to delete`);
  }

  // 3. Create new shortlist entry for platform creator with transferred data
  await tx.shortListedCreator.create({
    data: {
      userId: platformUserId,
      campaignId,
      ...transferData,
    },
  });
  console.log(`[SWAP] Created platform creator shortlist entry`);

  // 4. Update or create pitch for platform creator (guestPitch already fetched above)
  if (guestPitch) {
    console.log(`[SWAP] Processing guest pitch:`, guestPitch.id);

    // Carries the review trail too, or the client's Maybe/reject reason is lost on link.
    const pitchData = {
      status: guestPitch.status,
      adminComments: guestPitch.adminComments,
      adminCommentedBy: guestPitch.adminCommentedBy,
      amount: guestPitch.amount,
      ugcCredits: guestPitch.ugcCredits,
      agreementTemplateId: guestPitch.agreementTemplateId,
      followerCount: guestPitch.followerCount,
      engagementRate: guestPitch.engagementRate,
      selectedPlatform: guestPitch.selectedPlatform,
      approvedByAdminId: guestPitch.approvedByAdminId,
      approvedByClientId: guestPitch.approvedByClientId,
      rejectedByAdminId: guestPitch.rejectedByAdminId,
      rejectedByClientId: guestPitch.rejectedByClientId,
      maybeByClientId: guestPitch.maybeByClientId,
      rejectionReason: guestPitch.rejectionReason,
      customRejectionText: guestPitch.customRejectionText,
      clientVisibleApprovalNote: guestPitch.clientVisibleApprovalNote,
      completedAt: guestPitch.completedAt,
    };

    // Check if platform creator already has a pitch for this campaign
    const existingPlatformPitch = await tx.pitch.findFirst({
      where: {
        userId: platformUserId,
        campaignId,
      },
    });

    if (existingPlatformPitch) {
      // Update existing platform pitch with guest pitch data
      await tx.pitch.update({
        where: { id: existingPlatformPitch.id },
        data: pitchData,
      });
      console.log(`[SWAP] Updated existing platform pitch with guest data`);
    } else {
      // Create new pitch for platform creator
      await tx.pitch.create({
        data: {
          userId: platformUserId,
          campaignId,
          type: guestPitch.type,
          content: `Platform creator ${platformUser.name} has been assigned to replace guest creator.`,
          ...pitchData,
        },
      });
      console.log(`[SWAP] Created new platform pitch with guest data`);
    }

    // Delete guest pitch
    await tx.pitch.delete({
      where: { id: guestPitch.id },
    });
    console.log(`[SWAP] Deleted guest pitch`);
  }

  // 5. Update Submissions (if any)
  const submissionUpdates = await tx.submission.updateMany({
    where: {
      userId: guestUserId,
      campaignId,
    },
    data: {
      userId: platformUserId,
    },
  });
  console.log(`[SWAP] Updated ${submissionUpdates.count} submission(s)`);

  // 5.1 Ensure platform creator has AGREEMENT_FORM submission
  // Check if we need to create one (only if guest didn't have one that got transferred)
  const existingAgreementSubmission = await tx.submission.findFirst({
    where: {
      userId: platformUserId,
      campaignId,
      submissionType: {
        type: 'AGREEMENT_FORM',
      },
    },
  });

  if (!existingAgreementSubmission) {
    console.log(`[SWAP] No AGREEMENT_FORM submission found after transfer, creating one for platform creator`);

    // Get the AGREEMENT_FORM timeline from campaign
    const agreementTimeline = await tx.campaignTimeline.findFirst({
      where: {
        campaignId,
        for: 'creator',
        submissionType: {
          type: 'AGREEMENT_FORM',
        },
      },
      include: {
        submissionType: true,
      },
    });

    if (agreementTimeline) {
      // Get the platform creator's board to create task
      const platformCreatorBoard = await tx.board.findUnique({
        where: { userId: platformUserId },
        include: { columns: true },
      });

      const inProgressColumn = platformCreatorBoard?.columns.find((c) => c.name.includes('In Progress'));

      // Create the agreement submission (without complex dependencies for now)
      await tx.submission.create({
        data: {
          campaignId,
          userId: platformUserId,
          submissionTypeId: agreementTimeline.submissionTypeId as string,
          dueDate: agreementTimeline.endDate,
          status: 'IN_PROGRESS',
          contentOrder: 1, // round 1's AGREEMENT_FORM submission
          ...(inProgressColumn && {
            task: {
              create: {
                name: agreementTimeline.name,
                position: 0,
                columnId: inProgressColumn.id,
                priority: '',
                status: 'In Progress',
              },
            },
          }),
        },
      });

      console.log(`[SWAP] ✅ Created AGREEMENT_FORM submission for platform creator`);
    } else {
      console.log(`[SWAP] ⚠️ No AGREEMENT_FORM timeline found in campaign`);
    }
  } else {
    console.log(`[SWAP] ✅ Platform creator already has AGREEMENT_FORM submission (transferred from guest)`);
  }

  // 6. Update CreatorAgreements (if any)
  const agreementUpdates = await tx.creatorAgreement.updateMany({
    where: {
      userId: guestUserId,
      campaignId,
    },
    data: {
      userId: platformUserId,
    },
  });
  console.log(`[SWAP] Updated ${agreementUpdates.count} creator agreement(s)`);

  // 7. Update Logistics (if any)
  const logisticUpdates = await tx.logistic.updateMany({
    where: {
      creatorId: guestUserId,
      campaignId,
    },
    data: {
      creatorId: platformUserId,
    },
  });
  console.log(`[SWAP] Updated ${logisticUpdates.count} logistic record(s)`);

  // 8. Update Tasks (if any)
  const taskUpdates = await tx.task.updateMany({
    where: {
      submission: {
        userId: guestUserId,
        campaignId,
      },
    },
    data: {
      // Tasks are linked through submission, already updated
    },
  });

  // 9. Update UserThread (campaign thread) - Remove guest, ensure platform creator is added
  const campaignThread = await tx.thread.findUnique({
    where: { campaignId },
  });

  if (campaignThread) {
    // Delete guest from thread
    await tx.userThread.deleteMany({
      where: {
        userId: guestUserId,
        threadId: campaignThread.id,
      },
    });
    console.log(`[SWAP] Removed guest from thread`);

    // Add platform creator to thread (if not already)
    const existingUserThread = await tx.userThread.findUnique({
      where: {
        userId_threadId: {
          userId: platformUserId,
          threadId: campaignThread.id,
        },
      },
    });

    if (!existingUserThread) {
      await tx.userThread.create({
        data: {
          userId: platformUserId,
          threadId: campaignThread.id,
        },
      });
      console.log(`[SWAP] Added platform creator to thread`);
    }
  }

  await moveCreatorNotes(tx, campaignId, guestUserId, platformUserId);

  return transferData;
}

/**
 * Admin notes are keyed by the creator's user id and cascade with it, so they must
 * follow the creator before the guest user is deleted. Read state has no FK and would
 * otherwise be left pointing at the dead guest id.
 */
async function moveCreatorNotes(
  tx: Prisma.TransactionClient,
  campaignId: string,
  guestUserId: string,
  platformUserId: string,
) {
  // One pinned note per thread: the platform creator's existing pin wins.
  const platformPin = await tx.creatorNote.findFirst({
    where: { campaignId, creatorId: platformUserId, isPinned: true },
    select: { id: true },
  });
  if (platformPin) {
    await tx.creatorNote.updateMany({
      where: { campaignId, creatorId: guestUserId, isPinned: true },
      data: { isPinned: false, pinnedAt: null, pinnedById: null },
    });
  }

  const movedNotes = await tx.creatorNote.updateMany({
    where: { campaignId, creatorId: guestUserId },
    data: { creatorId: platformUserId },
  });

  const platformStates = await tx.creatorNoteReadState.findMany({
    where: { campaignId, creatorId: platformUserId },
    select: { userId: true },
  });
  await tx.creatorNoteReadState.deleteMany({
    where: { campaignId, creatorId: guestUserId, userId: { in: platformStates.map((s) => s.userId) } },
  });
  await tx.creatorNoteReadState.updateMany({
    where: { campaignId, creatorId: guestUserId },
    data: { creatorId: platformUserId },
  });

  console.log(`[SWAP] Moved ${movedNotes.count} creator note(s)`);
}

/** Deletes the guest user when no shortlist, pitch, or submission still points at it. */
async function deleteGuestIfOrphaned(
  tx: Prisma.TransactionClient,
  guestUserId: string,
  platformUserId: string,
): Promise<boolean> {
  // 10. Check if guest user has any other relationships
  const otherShortlists = await tx.shortListedCreator.count({
    where: { userId: guestUserId },
  });

  const otherPitches = await tx.pitch.count({
    where: { userId: guestUserId },
  });

  const otherSubmissions = await tx.submission.count({
    where: { userId: guestUserId },
  });

  const xpRows = await tx.xpTransaction.count({
    where: { userId: guestUserId },
  });

  console.log(
    `[SWAP] Guest user other relationships: ${otherShortlists} shortlists, ${otherPitches} pitches, ${otherSubmissions} submissions`,
  );

  // 11. If guest user has no other relationships, delete guest user and creator
  if (xpRows > 0) {
    console.log(`[SWAP] Guest user has ${xpRows} XP row(s), which can't be deleted; keeping user record`);
    return false;
  }

  if (otherShortlists === 0 && otherPitches === 0 && otherSubmissions === 0) {
    console.log(`[SWAP] Guest user has no other relationships, deleting...`);

    // Saved scrapes cascade with the guest creator, so move them first.
    await moveDiscoveryProfiles(tx, guestUserId, platformUserId);
    await moveBookmarks(tx, guestUserId, platformUserId);

    const deletedNotifications = await tx.userNotification.deleteMany({
      where: { userId: guestUserId },
    });
    console.log(`[SWAP] Deleted ${deletedNotifications.count} notification(s)`);

    // Delete guest creator (foreign key constraint)
    await tx.creator.delete({
      where: { userId: guestUserId },
    });
    console.log(`[SWAP] Deleted guest creator record`);

    // Delete guest user
    await tx.user.delete({
      where: { id: guestUserId },
    });
    console.log(`[SWAP] Deleted guest user record`);
    return true;
  }

  console.log(`[SWAP] Guest user has other relationships, keeping user record`);
  return false;
}

/**
 * Swap a guest creator with an existing platform creator
 *
 * This endpoint:
 * 1. Updates all references from guest user to real user
 * 2. Deletes the orphaned guest user and creator records
 * 3. Maintains data integrity across all related tables
 *
 * POST /api/campaign/swapCreator
 * Body: { campaignId, guestUserId, platformUserId }
 */
export const swapGuestWithPlatformCreator = async (req: Request, res: Response) => {
  const { campaignId, guestUserId, platformUserId } = req.body;
  const adminId = req.userId;

  // Validate input
  if (!campaignId || !guestUserId || !platformUserId) {
    return res.status(400).json({
      message: 'Campaign ID, guest user ID, and platform user ID are required.',
    });
  }

  if (guestUserId === platformUserId) {
    return res.status(400).json({
      message: 'Guest user and platform user cannot be the same.',
    });
  }

  try {
    // Validate campaign exists
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { id: true, name: true },
    });

    if (!campaign) {
      return res.status(404).json({ message: 'Campaign not found.' });
    }

    const users = await loadSwapUsers(guestUserId, platformUserId);
    if ('status' in users) {
      return res.status(users.status).json({ message: users.message });
    }
    const { guestUser, platformUser } = users;

    // Check if platform creator is already shortlisted for this campaign
    const existingShortlist = await prisma.shortListedCreator.findUnique({
      where: {
        userId_campaignId: {
          userId: platformUserId,
          campaignId,
        },
      },
    });

    if (existingShortlist) {
      return res.status(400).json({
        message: 'This platform creator is already shortlisted for this campaign.',
      });
    }

    // Perform the swap in a transaction
    const result = await prisma.$transaction(async (tx) => {
      console.log(
        `[SWAP] Starting swap: Guest ${guestUserId} -> Platform ${platformUserId} for campaign ${campaignId}`,
      );

      await copyGuestMetrics(tx, users);
      const transferData = await swapGuestInCampaign(tx, users, campaignId);
      const guestDeleted = await deleteGuestIfOrphaned(tx, guestUserId, platformUserId);
      await logLinkInCampaigns(tx, users, [campaignId], adminId);
      const platformPitch = await tx.pitch.findFirst({
        where: { userId: platformUserId, campaignId },
        select: { id: true },
      });

      return {
        guestUserId,
        platformUserId,
        platformPitchId: platformPitch?.id ?? null,
        transferredData: transferData,
        guestDeleted,
      };
    });

    // Log admin activity
    const adminLogMessage = `Swapped guest creator ${guestUser.name} with platform creator ${platformUser.name} for campaign "${campaign.name}"`;
    logAdminChange(adminLogMessage, adminId, req);
    await syncCampaignCreditCounters(campaignId);

    return res.status(200).json({
      message: 'Successfully swapped guest creator with platform creator.',
      result,
    });
  } catch (error) {
    console.error('[SWAP] Error swapping creators:', error);
    return res.status(400).json({
      message: error instanceof Error ? error.message : 'Failed to swap creators',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Link a guest creator to a platform creator in every campaign the guest is in.
 * The Discovery Tool uses this, because it has no campaign context.
 *
 * POST /api/campaign/linkGuestCreator
 * Body: { guestUserId, platformUserId }
 */
export const linkGuestAcrossCampaigns = async (req: Request, res: Response) => {
  const { guestUserId, platformUserId } = req.body;
  const adminId = req.userId;

  if (!guestUserId || !platformUserId) {
    return res.status(400).json({ message: 'Guest user ID and platform user ID are required.' });
  }

  if (guestUserId === platformUserId) {
    return res.status(400).json({ message: 'Guest user and platform user cannot be the same.' });
  }

  try {
    const users = await loadSwapUsers(guestUserId, platformUserId);
    if ('status' in users) {
      return res.status(users.status).json({ message: users.message });
    }
    const { guestUser, platformUser } = users;

    const [pitches, shortlists] = await Promise.all([
      prisma.pitch.findMany({ where: { userId: guestUserId }, select: { campaignId: true } }),
      prisma.shortListedCreator.findMany({ where: { userId: guestUserId }, select: { campaignId: true } }),
    ]);
    const campaignIds = [
      ...new Set([...pitches, ...shortlists].map((row) => row.campaignId).filter(Boolean)),
    ] as string[];

    // The platform creator must not already be in any of these campaigns. A V4
    // invite creates only a pitch, so check pitches as well as shortlists, or
    // the link would silently overwrite that pitch.
    const [shortlistConflicts, pitchConflicts] = await Promise.all([
      prisma.shortListedCreator.findMany({
        where: { userId: platformUserId, campaignId: { in: campaignIds } },
        select: { campaign: { select: { name: true } } },
      }),
      prisma.pitch.findMany({
        where: { userId: platformUserId, campaignId: { in: campaignIds } },
        select: { campaign: { select: { name: true } } },
      }),
    ]);
    const conflictNames = [
      ...new Set([...shortlistConflicts, ...pitchConflicts].map((row) => row.campaign?.name).filter(Boolean)),
    ];
    if (conflictNames.length > 0) {
      return res.status(400).json({
        message: `This platform creator is already in: ${conflictNames.join(', ')}. Remove one of the two creators from those campaigns first.`,
      });
    }

    const result = await prisma.$transaction(
      async (tx) => {
        console.log(
          `[LINK] Linking guest ${guestUserId} -> platform ${platformUserId} in ${campaignIds.length} campaign(s)`,
        );
        await copyGuestMetrics(tx, users);
        for (const campaignId of campaignIds) {
          await swapGuestInCampaign(tx, users, campaignId, false);
        }
        const guestDeleted = await deleteGuestIfOrphaned(tx, guestUserId, platformUserId);
        await logLinkInCampaigns(tx, users, campaignIds, adminId);
        return { guestUserId, platformUserId, campaignIds, guestDeleted };
      },
      { timeout: 60_000 },
    );

    logAdminChange(
      `Linked guest creator ${guestUser.name} with platform creator ${platformUser.name} in ${campaignIds.length} campaign(s)`,
      adminId,
      req,
    );

    return res.status(200).json({
      message: `Linked creator in ${campaignIds.length} campaign(s).`,
      result,
    });
  } catch (error) {
    console.error('[LINK] Error linking creators:', error);
    return res.status(400).json({
      message: error instanceof Error ? error.message : 'Failed to link creators',
    });
  }
};

/**
 * Clean up orphaned guest users
 *
 * Finds and deletes guest users that have no active relationships
 *
 * POST /api/campaign/cleanupGuestCreators
 */
export const cleanupOrphanedGuestUsers = async (req: Request, res: Response) => {
  const adminId = req.userId;

  try {
    // Find all guest users
    const guestUsers = await prisma.user.findMany({
      where: {
        status: 'guest',
        creator: {
          isGuest: true,
        },
      },
      include: {
        creator: true,
        shortlisted: true,
        pitch: true,
        submission: true,
        _count: { select: { xpTransactions: true } },
      },
    });

    console.log(`[CLEANUP] Found ${guestUsers.length} guest users`);

    const orphanedGuests = guestUsers.filter(
      (user) =>
        user.shortlisted.length === 0 &&
        user.pitch.length === 0 &&
        user.submission.length === 0 &&
        user._count.xpTransactions === 0,
    );

    console.log(`[CLEANUP] Found ${orphanedGuests.length} orphaned guest users`);

    if (orphanedGuests.length === 0) {
      return res.status(200).json({
        message: 'No orphaned guest users found.',
        deleted: 0,
      });
    }

    // Delete orphaned guests
    const deleted = await prisma.$transaction(async (tx) => {
      let count = 0;

      for (const guest of orphanedGuests) {
        try {
          await tx.userNotification.deleteMany({
            where: { userId: guest.id },
          });

          // Delete creator
          await tx.creator.delete({
            where: { userId: guest.id },
          });

          // Delete user
          await tx.user.delete({
            where: { id: guest.id },
          });

          count++;
          console.log(`[CLEANUP] Deleted orphaned guest: ${guest.name} (${guest.id})`);
        } catch (error) {
          console.error(`[CLEANUP] Failed to delete guest ${guest.id}:`, error);
        }
      }

      return count;
    });

    // Log admin activity
    const adminLogMessage = `Cleaned up ${deleted} orphaned guest creator(s)`;
    logAdminChange(adminLogMessage, adminId, req);

    return res.status(200).json({
      message: `Successfully cleaned up ${deleted} orphaned guest users.`,
      deleted,
    });
  } catch (error) {
    console.error('[CLEANUP] Error cleaning up orphaned guests:', error);
    return res.status(500).json({
      message: 'Failed to cleanup orphaned guest users',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get list of guest creators for a campaign
 *
 * Returns all guest creators shortlisted for a specific campaign
 *
 * GET /api/campaign/:campaignId/guestCreators
 */
export const getGuestCreatorsForCampaign = async (req: Request, res: Response) => {
  const { campaignId } = req.params;

  try {
    const guestCreators = await prisma.shortListedCreator.findMany({
      where: {
        campaignId,
        user: {
          status: 'guest',
          creator: {
            isGuest: true,
          },
        },
      },
      include: {
        user: {
          include: {
            creator: true,
          },
        },
      },
    });

    return res.status(200).json({
      guestCreators: guestCreators.map((sc) => ({
        id: sc.id,
        userId: sc.userId,
        name: sc.user?.name,
        email: sc.user?.email,
        ugcVideos: sc.ugcVideos,
        amount: sc.amount,
        currency: sc.currency,
        adminComments: sc.adminComments,
        shortlisted_date: sc.shortlisted_date,
      })),
    });
  } catch (error) {
    console.error('[GET_GUESTS] Error fetching guest creators:', error);
    return res.status(500).json({
      message: 'Failed to fetch guest creators',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

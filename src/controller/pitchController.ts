import { createDiscoveryMetricAudit } from '@services/creatorDiscoveryProfileService';
import { Request, Response } from 'express';
import { canManageCampaignCreators } from '@services/guestProfileExtraction/campaignCreatorPolicy';
import { classifyMetricProvenance } from '@services/guestProfileExtraction/metricProvenance';
import { normalizeProfileUrl } from '@services/guestProfileExtraction/profileUrlNormalizer';
import {
  parseFollowerCount,
  parsePrimaryMetric,
  primaryMetricInvalidMessage,
  RECENT_VIEWS_INVALID_MESSAGE,
} from '@services/guestProfileExtraction/guestCreateService';
import {
  applyExtractionToPendingPitchesSafe,
  assignCreditTier,
} from '@services/guestProfileExtraction/pendingPitchMetrics';
import { withScrapedEvidence } from '@services/guestProfileExtraction/selectedPostStats';
import { inferCreatorPlatform, resolveLiveRowTier } from '@services/creditTierService';
import { PitchStatus, SocialPlatform } from '@prisma/client';
import dayjs from 'dayjs';

import { saveNotification } from './notificationController';
import { notificationPitchForClientReview } from '@helper/notification';
import { campaignHasClient } from '@utils/campaignFlow';
import { isCSLUser, isSuperadminUser } from '@utils/briefRoles';
import {
  CREATOR_CAMPAIGN_MEMBERSHIP_UPDATED_EVENT,
  createCreatorCampaignMembershipUpdatedPayload,
} from '@utils/campaignMembershipEvents';
import { getIo } from '../config/socket';
import { awardXp, onShortlisted, progressAchievement } from '@/src/modules/gamification';
import { deleteCreatorReceipts, deleteReceiptFiles } from '@/src/modules/reimbursement/reimbursement.service';
import { prisma } from '@/src/prisma/prisma';
import { syncCampaignCreditCounters } from '@modules/campaign/agreement/agreement.service';

export const LATEST_SCRAPE_EVIDENCE = {
  guestCreatorMetricAudits: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      formulaVersion: true,
      extraction: {
        select: { selectedPosts: true, formulaVersion: true },
      },
    },
  },
  // Drives the loader's status line while the scrape runs.
  pendingExtraction: {
    select: { status: true, createdAt: true, topUpRunId: true },
  },
};

const emitCreatorCampaignMembershipUpdated = ({
  userId,
  campaignId,
  pitchId,
  action,
}: {
  userId: string;
  campaignId: string;
  pitchId?: string;
  action: 'withdraw' | 'remove';
}) => {
  const payload = createCreatorCampaignMembershipUpdatedPayload({
    userId,
    campaignId,
    pitchId,
    action,
  });
  if (userId) {
    getIo().to(userId).emit(CREATOR_CAMPAIGN_MEMBERSHIP_UPDATED_EVENT, payload);
  }

  getIo().to(campaignId).emit(CREATOR_CAMPAIGN_MEMBERSHIP_UPDATED_EVENT, payload);
};

// ShortListedCreator fields for an approval. On a credit tier campaign this saves the tier from the
// live data the master list row showed (resolveLiveRowTier); agreements reuse it from then on. A
// shortlist that already has a tier keeps it. Never throws: approval proceeds without a tier.
const approvalShortlistTierData = async (
  pitch: {
    userId: string;
    selectedPlatform: SocialPlatform | null;
    followerCount: string | null;
    campaign: { isCreditTier: boolean };
  },
  existingShortlist: { creditTierId: string | null; selectedPlatform?: SocialPlatform | null } | null,
) => {
  const platform =
    pitch.selectedPlatform ??
    existingShortlist?.selectedPlatform ??
    (await inferCreatorPlatform(pitch.userId).catch(() => null));
  const keepPlatform = platform ? { selectedPlatform: platform } : {};
  if (!pitch.campaign.isCreditTier || existingShortlist?.creditTierId) return keepPlatform;

  try {
    const { followerCount, tier } = await resolveLiveRowTier(pitch.userId, {
      ...pitch,
      selectedPlatform: platform,
    });
    return {
      ...keepPlatform,
      ...(followerCount > 0 && { followerCount }),
      ...(tier && { creditTierId: tier.id, creditPerVideo: tier.creditsPerVideo }),
    };
  } catch (error) {
    console.log(`Could not calculate tier for creator ${pitch.userId}:`, error);
    return keepPlatform;
  }
};

// Utility function to map submission types to entities
const getEntityFromSubmissionType = (submissionType: string, userRole?: 'admin' | 'client' | 'creator') => {
  const baseEntity = (() => {
    switch (submissionType) {
      case 'AGREEMENT_FORM':
        return 'AgreementForm';
      case 'FIRST_DRAFT':
        return 'FirstDraft';
      case 'FINAL_DRAFT':
        return 'FinalDraft';
      case 'POSTING':
        return 'Posting';
      default:
        return 'Draft';
    }
  })();

  // If user role is specified, use role-specific entities
  if (userRole) {
    switch (userRole) {
      case 'admin':
        return `Admin${baseEntity}`;
      case 'client':
        return `Client${baseEntity}`;
      default:
        return baseEntity; // For creators, use generic entities
    }
  }

  return baseEntity; // Fallback to generic entities
};

export const normalizePitchStatusForV4 = (pitch: any): string | null => {
  const originalStatus: string | null = pitch?.status ?? null;
  const submissionVersion: string | undefined = pitch?.campaign?.submissionVersion;

  if (!originalStatus || submissionVersion !== 'v4') {
    return originalStatus;
  }

  const legacyStatusMap: Record<string, string> = {
    undecided: 'PENDING_REVIEW',
    pending: 'PENDING_REVIEW',
    approved: 'APPROVED',
    rejected: 'REJECTED',
    filtered: 'REJECTED',
    draft: 'DRAFT',
  };

  return legacyStatusMap[originalStatus] || originalStatus;
};

const CLIENT_DECISION_DENIED = "Only superadmins and CS leads can decide on the client's behalf.";

const canDecideForClient = async (userId: string | undefined) => {
  if (!userId) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, admin: { select: { mode: true, role: { select: { name: true } } } } },
  });
  return isSuperadminUser(user) || isCSLUser(user);
};

export const approvePitchByAdmin = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { adminComments, action, selectedPlatform } = req.body;
  const adminId = req.userId;

  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  if (
    selectedPlatform !== undefined &&
    selectedPlatform !== 'instagram' &&
    selectedPlatform !== 'tiktok' &&
    selectedPlatform !== 'threads'
  ) {
    return res.status(400).json({ message: 'selectedPlatform must be instagram, tiktok or threads' });
  }
  const chosenPlatform: SocialPlatform | undefined = selectedPlatform;

  try {
    console.log(`Admin ${adminId} approving pitch ${pitchId} with comments: ${adminComments}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
            shortlisted: true,
          },
        },
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    const isClientReview = pitch.status === 'SENT_TO_CLIENT';
    const approvable = pitch.status === 'PENDING_REVIEW' || pitch.status === 'MAYBE' || pitch.status === 'INVITED';
    if (!approvable && !(isClientReview && action === 'approve')) {
      return res.status(400).json({ message: 'Pitch is not in correct status for admin approval' });
    }
    if (isClientReview && !(await canDecideForClient(req.userId))) {
      return res.status(403).json({ message: CLIENT_DECISION_DENIED });
    }

    const isV4Campaign = pitch.campaign.submissionVersion === 'v4';
    const isMaybeApproval = pitch.status === 'MAYBE';
    const hasClient = campaignHasClient(pitch.campaign);

    // Explicit action from the hybrid pitch UX:
    // - 'approve': admin approval is final
    // - 'send_to_client': forward to client review (requires a client on the campaign)
    // Absent action keeps legacy behavior (v4 -> client review) for older frontends.
    if (action && !['approve', 'send_to_client'].includes(action)) {
      return res.status(400).json({ message: 'action must be approve or send_to_client' });
    }

    if (action === 'send_to_client' && !hasClient) {
      return res.status(400).json({ message: 'Cannot send to client: campaign has no client attached' });
    }

    let sendToClient: boolean;
    if (isMaybeApproval) {
      // MAYBE pitches already went through client review — approval is always final
      sendToClient = false;
    } else if (action) {
      sendToClient = action === 'send_to_client';
    } else {
      // Legacy (no action param): v4 campaigns forward to client review, but only when a
      // client actually exists — otherwise the pitch would wait on a review nobody can do
      sendToClient = isV4Campaign && hasClient;
    }

    const newStatus = sendToClient ? 'SENT_TO_CLIENT' : 'APPROVED';
    const skipClientReview = !sendToClient;

    const updateData: {
      status: 'SENT_TO_CLIENT' | 'APPROVED';
      selectedPlatform?: SocialPlatform;
      approvedByAdminId: string;
      adminComments?: string;
      adminCommentedBy?: string;
      completedAt?: string;
    } = {
      status: newStatus,
      approvedByAdminId: adminId,
      ...(chosenPlatform && { selectedPlatform: chosenPlatform }),
    };

    if (skipClientReview) {
      updateData.completedAt = new Date().toISOString();
    }

    if (adminComments && typeof adminComments === 'string' && adminComments.trim().length > 0) {
      updateData.adminComments = adminComments.trim();
      updateData.adminCommentedBy = adminId;
    }

    // Update pitch status
    const updatedPitch = await prisma.pitch.update({
      where: { id: pitchId },
      data: updateData,
      include: {
        campaign: true,
        user: true,
        admin: {
          include: {
            user: true,
          },
        },
      },
    });

    // For non-v4 campaigns OR MAYBE pitches: Handle full approval flow (shortlist, credits, submissions)
    if (skipClientReview) {
      // Create or update ShortListedCreator
      const existingShortlist = await prisma.shortListedCreator.findUnique({
        where: {
          userId_campaignId: {
            userId: pitch.userId,
            campaignId: pitch.campaignId,
          },
        },
      });

      // No client review: the tier is saved now, from the live data the row showed
      const tierData = await approvalShortlistTierData(
        { ...pitch, selectedPlatform: chosenPlatform ?? pitch.selectedPlatform },
        existingShortlist,
      );

      if (existingShortlist) {
        await prisma.shortListedCreator.update({
          where: {
            userId_campaignId: {
              userId: pitch.userId,
              campaignId: pitch.campaignId,
            },
          },
          data: {
            isAgreementReady: false,
            ...tierData,
          },
        });
      } else {
        await prisma.shortListedCreator.create({
          data: {
            userId: pitch.userId,
            campaignId: pitch.campaignId,
            isAgreementReady: false,
            currency: 'MYR',
            ...tierData,
          },
        });
      }

      onShortlisted(pitch.userId, pitch.campaignId);

      // Create creatorAgreement for non-v4 campaigns (if it doesn't exist)
      const existingAgreement = await prisma.creatorAgreement.findFirst({
        where: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
        },
      });

      if (!existingAgreement) {
        console.log(`Creating creatorAgreement for non-v4 pitch approval - ${pitch.userId}`);
        await prisma.creatorAgreement.create({
          data: {
            userId: pitch.userId,
            campaignId: pitch.campaignId,
            round: 1,
            agreementUrl: '',
          },
        });
      }

      // Note: Credits are now only utilized when agreement is sent (in sendAgreement function)
      // ugcVideos is still assigned to shortlistedCreator for submission creation

      // Create submission records for approved pitches
      const existingSubmissions = await prisma.submission.findMany({
        where: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
        },
        include: { submissionType: true },
      });

      const timelines = await prisma.campaignTimeline.findMany({
        where: {
          campaignId: pitch.campaignId,
          for: 'creator',
          name: { not: 'Open For Pitch' },
        },
        include: { submissionType: true },
        orderBy: { order: 'asc' },
      });

      // Get creator's board
      const board = await prisma.board.findUnique({
        where: { userId: pitch.userId },
        include: { columns: true },
      });

      if (board) {
        const columnToDo = board.columns.find((c) => c.name.includes('To Do'));
        const columnInProgress = board.columns.find((c) => c.name.includes('In Progress'));

        if (columnToDo && columnInProgress) {
          const v2SubmissionTypes = ['FIRST_DRAFT', 'FINAL_DRAFT', 'POSTING'];

          const timelinesFiltered = isV4Campaign
            ? timelines.filter((t) => !v2SubmissionTypes.includes(t.submissionType?.type || ''))
            : timelines;

          const existingSubmissionTypes = new Set<string | undefined>(
            existingSubmissions.map((s) => s.submissionType?.type),
          );

          const timelinesWithoutExisting = timelinesFiltered.filter(
            (t) => t.submissionType?.type && !existingSubmissionTypes.has(t.submissionType.type),
          );

          console.log(
            `Creating submissions for ${isV4Campaign ? 'v4' : 'non-v4'} campaign - ${timelinesWithoutExisting.length} timeline(s) (${existingSubmissions.length} already exist)`,
          );

          if (timelinesWithoutExisting.length > 0) {
            const submissions = await Promise.all(
              timelinesWithoutExisting.map(async (timeline, index) => {
                return await prisma.submission.create({
                  data: {
                    dueDate: timeline.endDate,
                    campaignId: timeline.campaignId,
                    userId: pitch.userId,
                    status: timeline.submissionType?.type === 'AGREEMENT_FORM' ? 'IN_PROGRESS' : 'NOT_STARTED',
                    submissionTypeId: timeline.submissionTypeId as string,
                    submissionVersion: isV4Campaign ? 'v4' : undefined,
                    task: {
                      create: {
                        name: timeline.name,
                        position: index,
                        columnId: timeline.submissionType?.type ? columnInProgress.id : columnToDo.id,
                        priority: '',
                        status: timeline.submissionType?.type ? 'In Progress' : 'To Do',
                      },
                    },
                  },
                  include: {
                    submissionType: true,
                  },
                });
              }),
            );

            if (!isV4Campaign) {
              // Create dependencies between submissions for non-v4 campaigns
              const agreement = submissions.find((s) => s.submissionType?.type === 'AGREEMENT_FORM');
              const draft = submissions.find((s) => s.submissionType?.type === 'FIRST_DRAFT');
              const finalDraft = submissions.find((s) => s.submissionType?.type === 'FINAL_DRAFT');
              const posting = submissions.find((s) => s.submissionType?.type === 'POSTING');

              const dependencies = [
                { submissionId: draft?.id, dependentSubmissionId: agreement?.id },
                { submissionId: finalDraft?.id, dependentSubmissionId: draft?.id },
                { submissionId: posting?.id, dependentSubmissionId: finalDraft?.id },
              ].filter((dep) => dep.submissionId && dep.dependentSubmissionId);

              if (dependencies.length > 0) {
                await prisma.submissionDependency.createMany({ data: dependencies });
              }
            }

            console.log(`Created ${submissions.length} submissions for admin pitch approval`);
          }
        }
      }

      // Admin shortlisting synthesizes a type:'shortlisted' pitch so the creator
      // shows up in the pitches list. Nobody wrote it, so approving it is not a
      // pitch approval — the shortlist itself already awards through onShortlisted.
      if (pitch.type !== 'shortlisted') {
        void awardXp({
          userId: pitch.userId,
          actionCode: 'pitch_approved',
          sourceId: pitch.campaignId,
          metadata: { pitchId, campaignId: pitch.campaignId },
        });
        void progressAchievement({ userId: pitch.userId, code: 'in-demand', sourceId: pitch.campaignId });
      }
    }

    if (sendToClient) {
      // Client-review flow: Notify client users for review
      const clientUsers = pitch.campaign.campaignAdmin.filter((ca) => ca.admin.user.role === 'client');

      for (const clientUser of clientUsers) {
        const { title, message } = notificationPitchForClientReview(pitch.campaign.name);

        const notification = await saveNotification({
          userId: clientUser.admin.userId,
          title: title,
          message: message,
          entity: 'Pitch',
          entityId: pitch.campaignId,
        });

        if (clientUser.admin.userId) {
          getIo().to(clientUser.admin.userId).emit('notification', notification);
        }
      }

      // Log campaign activity for admin pitch approval (v4 - sent to client)
      await prisma.campaignLog.create({
        data: {
          message: `${pitch.user.name || 'Creator'}'s pitch has been approved`,
          adminId: adminId,
          campaignId: pitch.campaignId,
        },
      });

      console.log(`Pitch ${pitchId} approved by admin, status updated to SENT_TO_CLIENT (v4 flow)`);
      console.log(adminComments ? `Comments: ${adminComments}` : 'No comments provided');

      // Emit to campaign room for real-time updates
      getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
        pitchId,
        campaignId: pitch.campaignId,
        newStatus: 'SENT_TO_CLIENT',
        action: 'approve',
        updatedBy: adminId,
        updatedAt: new Date().toISOString(),
      });

      return res.status(200).json({
        message: 'Pitch approved and sent to client for review',
        pitch: updatedPitch,
      });
    } else {
      // Non-v4 flow: Admin approval is final, notify creator
      const creatorNotification = await saveNotification({
        userId: pitch.userId,
        title: 'Pitch Approved! 🎉',
        message: `Your pitch for campaign "${pitch.campaign.name}" has been approved. Check your agreements to get started.`,
        entity: 'Pitch',
        entityId: pitch.campaignId,
      });

      if (pitch.userId) {
        getIo().to(pitch.userId).emit('notification', creatorNotification);
        getIo().to(pitch.userId).emit('pitchUpdate');
      }

      // Log campaign activity for admin pitch approval
      await prisma.campaignLog.create({
        data: {
          message: `${pitch.user.name || 'Creator'}'s pitch has been approved${isClientReview ? " on the client's behalf" : ''}`,
          adminId: adminId,
          campaignId: pitch.campaignId,
        },
      });

      console.log(
        `Pitch ${pitchId} approved by admin, status updated to APPROVED (${isMaybeApproval ? 'MAYBE direct approval' : 'direct final approval'})`,
      );
      console.log(adminComments ? `Comments: ${adminComments}` : 'No comments provided');

      // Emit to campaign room for real-time updates
      getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
        pitchId,
        campaignId: pitch.campaignId,
        newStatus: 'APPROVED',
        action: 'approve',
        updatedBy: adminId,
        updatedAt: new Date().toISOString(),
      });

      return res.status(200).json({
        message: 'Pitch approved successfully',
        pitch: updatedPitch,
      });
    }
  } catch (error) {
    console.error('Error approving pitch by admin:', error);
    return res.status(500).json({ message: 'Failed to approve pitch' });
  }
};

// New Flow: Admin rejects pitch
export const rejectPitchByAdmin = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { rejectionReason } = req.body;
  const adminId = req.userId;

  try {
    console.log(`Admin ${adminId} rejecting pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: true,
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    if (pitch.status !== 'PENDING_REVIEW' && pitch.status !== 'MAYBE' && pitch.status !== 'SENT_TO_CLIENT') {
      return res.status(400).json({ message: 'Pitch is not in correct status for admin rejection' });
    }
    if (pitch.status === 'SENT_TO_CLIENT' && !(await canDecideForClient(adminId))) {
      return res.status(403).json({ message: CLIENT_DECISION_DENIED });
    }

    // Update pitch status to rejected
    await prisma.pitch.update({
      where: { id: pitchId },
      data: {
        status: 'REJECTED',
        rejectedByAdminId: adminId,
        rejectionReason: rejectionReason || 'Rejected by admin',
        completedAt: new Date().toISOString(),
      },
    });

    // Remove creator from campaign
    await prisma.shortListedCreator.deleteMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    // Create notification for creator
    // await prisma.notification.create({
    //   data: {
    //     title: 'Pitch Rejected',
    //     message: `Your pitch for campaign "${pitch.campaign.name}" has been rejected by admin.`,
    //     entity: 'Pitch',
    //     campaignId: pitch.campaignId,
    //     pitchId: pitchId,
    //     userId: pitch.userId,
    //   },
    // });
    const notification = await saveNotification({
      userId: pitch.userId,
      title: 'Pitch Rejected',
      message: `Your pitch for campaign "${pitch.campaign.name}" has been rejected by admin.`,
      entity: 'Pitch',
      entityId: pitch.campaignId,
    });

    if (pitch.userId) {
      getIo().to(pitch.userId).emit('notification', notification);
      getIo().to(pitch.userId).emit('pitchUpdate');
    }

    // Fetch the updated pitch to return in response
    const updatedPitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: true,
        user: true,
      },
    });

    // Create campaign log for admin rejection
    await prisma.campaignLog.create({
      data: {
        message: `${pitch.user.name || 'Creator'}'s pitch has been rejected`,
        adminId: adminId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Pitch ${pitchId} rejected by admin, creator removed from campaign`);

    // Emit to campaign room for real-time updates
    getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
      pitchId,
      campaignId: pitch.campaignId,
      newStatus: 'REJECTED',
      action: 'reject',
      updatedBy: adminId,
      updatedAt: new Date().toISOString(),
    });

    return res.status(200).json({
      message: 'Pitch rejected and creator removed from campaign',
      pitch: updatedPitch,
    });
  } catch (error) {
    console.error('Error rejecting pitch by admin:', error);
    return res.status(500).json({ message: 'Failed to reject pitch' });
  }
};

// New Flow: Client approves pitch
// Statuses a client can still decide on. The writes below check them in the same statement,
// so a client deciding in the platform and an approver deciding on the sheet link at the same
// moment can't both win (the second gets 409).
const CLIENT_DECIDABLE: PitchStatus[] = ['SENT_TO_CLIENT', 'INVITED', 'AWAITING_APPROVAL'];
const ALREADY_DECIDED = 'This creator was just decided by someone else. Refresh to see the latest.';

export const approvePitchByClient = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const clientId = req.userId;

  try {
    console.log(`Client ${clientId} approving pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    console.log(
      `Client approval attempt - Pitch ID: ${pitchId}, Current status: ${pitch.status}, Client ID: ${clientId}`,
    );

    // Check if this is a client-created campaign OR admin-created v4 campaign
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if pitch was already approved by this client
    if (pitch.approvedByClientId === clientId) {
      return res.status(400).json({ message: 'Pitch already approved by this client' });
    }

    // Check if pitch is in correct status (also allow AWAITING_APPROVAL for approver flow)
    if (pitch.status !== 'SENT_TO_CLIENT' && pitch.status !== 'INVITED' && pitch.status !== 'AWAITING_APPROVAL') {
      return res.status(400).json({
        message: `Pitch is not in correct status for client approval. Current status: ${pitch.status}, Expected: SENT_TO_CLIENT, INVITED, or AWAITING_APPROVAL`,
      });
    }

    // Verify client has access to this campaign
    const clientAccess = pitch.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );

    if (!clientAccess) {
      return res.status(403).json({ message: 'Client not authorized for this campaign' });
    }

    // Row-level permission for approver role: can only approve pitches assigned to them
    const campaignClient = await prisma.campaignClient.findFirst({
      where: { campaignId: pitch.campaignId, client: { userId: clientId as string } },
    });
    if (campaignClient?.role === 'approver') {
      const user = await prisma.user.findUnique({ where: { id: clientId as string } });
      const assignedCreator = await prisma.approvalRequestCreator.findFirst({
        where: {
          pitchId: pitchId,
          approvalRequest: { approverEmail: user?.email as string, campaignId: pitch.campaignId },
        },
      });
      if (!assignedCreator) {
        return res.status(403).json({ message: 'Approver can only approve/reject pitches assigned to them' });
      }
    }

    const claimed = await prisma.pitch.updateMany({
      where: { id: pitchId, status: { in: CLIENT_DECIDABLE } },
      data: {
        status: 'APPROVED',
        approvedByClientId: clientId,
        completedAt: new Date().toISOString(),
      },
    });
    if (claimed.count === 0) return res.status(409).json({ message: ALREADY_DECIDED });

    // See approvePitchByAdmin: a synthesized shortlist entry is not a pitch.
    if (pitch.type !== 'shortlisted') {
      void awardXp({
        userId: pitch.userId,
        actionCode: 'pitch_approved',
        sourceId: pitch.campaignId,
        metadata: { pitchId, campaignId: pitch.campaignId },
      });
      void progressAchievement({ userId: pitch.userId, code: 'in-demand', sourceId: pitch.campaignId });
    }

    if (pitch.isInvited) {
      const creatorNotification = await saveNotification({
        title: 'Campaign Invitation',
        message: `You have been approved and invited to campaign "${pitch.campaign.name}".`,
        entity: 'Pitch',
        entityId: pitch.campaignId,
        creatorId: pitch.userId,
        userId: pitch.userId,
      });

      if (pitch.userId) {
        getIo().to(pitch.userId).emit('notification', creatorNotification);
        getIo().to(pitch.userId).emit('pitchUpdate');
      }
    }

    const existingShortlist = await prisma.shortListedCreator.findUnique({
      where: {
        userId_campaignId: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
        },
      },
    });

    // Client approval saves the tier, from the live data the client was shown
    const tierData = await approvalShortlistTierData(pitch, existingShortlist);

    if (existingShortlist) {
      await prisma.shortListedCreator.update({
        where: {
          userId_campaignId: {
            userId: pitch.userId,
            campaignId: pitch.campaignId,
          },
        },
        data: {
          isAgreementReady: false,
          ...tierData,
        },
      });
    } else {
      await prisma.shortListedCreator.create({
        data: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
          isAgreementReady: false,
          currency: 'MYR',
          ...tierData,
        },
      });
    }

    onShortlisted(pitch.userId, pitch.campaignId);

    const existingAgreement = await prisma.creatorAgreement.findFirst({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    if (!existingAgreement) {
      console.log(`Creating creatorAgreement for v4 client approval - ${pitch.userId}`);
      await prisma.creatorAgreement.create({
        data: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
          round: 1,
          agreementUrl: '',
        },
      });
    }

    const existingSubmissions = await prisma.submission.findMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
      include: { submissionType: true },
    });

    const timelines = await prisma.campaignTimeline.findMany({
      where: {
        campaignId: pitch.campaignId,
        for: 'creator',
        name: { not: 'Open For Pitch' },
      },
      include: { submissionType: true },
      orderBy: { order: 'asc' },
    });

    const board = await prisma.board.findUnique({
      where: { userId: pitch.userId },
      include: { columns: true },
    });

    if (board) {
      const columnToDo = board.columns.find((c) => c.name.includes('To Do'));
      const columnInProgress = board.columns.find((c) => c.name.includes('In Progress'));

      if (columnToDo && columnInProgress) {
        const isV4Campaign = pitch.campaign.submissionVersion === 'v4';
        const v2SubmissionTypes = ['FIRST_DRAFT', 'FINAL_DRAFT', 'POSTING'];

        const timelinesFiltered = isV4Campaign
          ? timelines.filter((t) => !v2SubmissionTypes.includes(t.submissionType?.type || ''))
          : timelines;

        const existingSubmissionTypes = new Set<string | undefined>(
          existingSubmissions.map((s) => s.submissionType?.type),
        );

        const timelinesWithoutExisting = timelinesFiltered.filter(
          (t) => t.submissionType?.type && !existingSubmissionTypes.has(t.submissionType.type),
        );

        console.log(
          `Creating submissions for ${isV4Campaign ? 'v4' : 'v2'} campaign - ${timelinesWithoutExisting.length} timeline(s) (${existingSubmissions.length} already exist)`,
        );

        if (timelinesWithoutExisting.length > 0) {
          const submissions = await Promise.all(
            timelinesWithoutExisting.map(async (timeline, index) => {
              return await prisma.submission.create({
                data: {
                  dueDate: timeline.endDate,
                  campaignId: timeline.campaignId,
                  userId: pitch.userId,
                  status: timeline.submissionType?.type === 'AGREEMENT_FORM' ? 'IN_PROGRESS' : 'NOT_STARTED',
                  submissionTypeId: timeline.submissionTypeId as string,
                  submissionVersion: isV4Campaign ? 'v4' : undefined,
                  task: {
                    create: {
                      name: timeline.name,
                      position: index,
                      columnId: timeline.submissionType?.type ? columnInProgress.id : columnToDo.id,
                      priority: '',
                      status: timeline.submissionType?.type ? 'In Progress' : 'To Do',
                    },
                  },
                },
                include: {
                  submissionType: true,
                },
              });
            }),
          );

          if (!isV4Campaign) {
            const agreement = submissions.find((s) => s.submissionType?.type === 'AGREEMENT_FORM');
            const draft = submissions.find((s) => s.submissionType?.type === 'FIRST_DRAFT');
            const finalDraft = submissions.find((s) => s.submissionType?.type === 'FINAL_DRAFT');
            const posting = submissions.find((s) => s.submissionType?.type === 'POSTING');

            const dependencies = [
              { submissionId: draft?.id, dependentSubmissionId: agreement?.id },
              { submissionId: finalDraft?.id, dependentSubmissionId: draft?.id },
              { submissionId: posting?.id, dependentSubmissionId: finalDraft?.id },
            ].filter((dep) => dep.submissionId && dep.dependentSubmissionId);

            if (dependencies.length > 0) {
              await prisma.submissionDependency.createMany({ data: dependencies });
            }
          }

          console.log(`Created ${submissions.length} submissions for V3 pitch approval`);
        } else {
          console.log(
            `No new submissions to create - ${existingSubmissions.length} already exist for this user/campaign`,
          );
        }
      }
    }

    if (pitch.campaign.submissionVersion !== 'v4') {
      console.log(
        `ℹ️  Campaign ${pitch.campaignId} is not V4 (version: ${pitch.campaign.submissionVersion}) - skipping V4 content submission creation`,
      );
    }

    // Find admin users for this campaign
    const adminUsers = pitch.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin', // should superadmin get this notif?
    );

    for (const adminUser of adminUsers) {
      // use saveNotification helper to store notifications
      const notification = await saveNotification({
        title: `📝 Agreements needed`,
        message: `Finalise your shortlisted creators to keep ${pitch.campaign.name} moving.`,
        entity: 'Creator',
        entityId: pitch.campaign.id,
        pitchId: pitchId,
        userId: adminUser.admin.userId,
      });

      if (adminUser.admin.userId) {
        getIo().to(adminUser.admin.userId).emit('notification', notification);
      }
    }

    // Create campaign log for client approval
    // Log campaign activity for client pitch approval
    await prisma.campaignLog.create({
      data: {
        message: `${pitch.user.name || 'Creator'}'s profile has been approved`,
        adminId: clientId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Pitch ${pitchId} approved by client, status updated to APPROVED`);

    // Afiq added this for realtime banner pop up in the mobile apps

    // Emit to campaign room for real-time updates
    getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
      pitchId,
      campaignId: pitch.campaignId,
      newStatus: 'APPROVED',
      action: 'approve',
      updatedBy: clientId,
      updatedAt: new Date().toISOString(),
    });

    return res.status(200).json({ message: 'Pitch approved by client' });
  } catch (error) {
    console.error('Error approving pitch by client:', error);
    return res.status(500).json({ message: 'Failed to approve pitch' });
  }
};

// V3 Flow: Client rejects pitch for client-created campaign
export const rejectPitchByClient = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { rejectionReason, customRejectionText } = req.body;
  const clientId = req.userId;

  try {
    console.log(`Client ${clientId} rejecting pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Check if this is a client-created campaign OR admin-created v4 campaign
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if pitch is in correct status (also allow AWAITING_APPROVAL for approver flow)
    if (pitch.status !== 'SENT_TO_CLIENT' && pitch.status !== 'INVITED' && pitch.status !== 'AWAITING_APPROVAL') {
      return res.status(400).json({ message: 'Pitch is not in correct status for client rejection' });
    }

    // Verify client has access to this campaign
    const clientAccess = pitch.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );

    if (!clientAccess) {
      return res.status(403).json({ message: 'Client not authorized for this campaign' });
    }

    // Row-level permission for approver role: can only reject pitches assigned to them
    const campaignClientReject = await prisma.campaignClient.findFirst({
      where: { campaignId: pitch.campaignId, client: { userId: clientId as string } },
    });
    if (campaignClientReject?.role === 'approver') {
      const userReject = await prisma.user.findUnique({ where: { id: clientId as string } });
      const assignedCreatorReject = await prisma.approvalRequestCreator.findFirst({
        where: {
          pitchId: pitchId,
          approvalRequest: { approverEmail: userReject?.email as string, campaignId: pitch.campaignId },
        },
      });
      if (!assignedCreatorReject) {
        return res.status(403).json({ message: 'Approver can only approve/reject pitches assigned to them' });
      }
    }

    // Update pitch status to rejected
    const claimed = await prisma.pitch.updateMany({
      where: { id: pitchId, status: { in: CLIENT_DECIDABLE } },
      data: {
        status: 'REJECTED',
        rejectedByClientId: clientId,
        rejectionReason: rejectionReason || 'Rejected by client',
        customRejectionText: customRejectionText,
        completedAt: new Date().toISOString(),
      },
    });
    if (claimed.count === 0) return res.status(409).json({ message: ALREADY_DECIDED });

    // Remove creator from campaign
    await prisma.shortListedCreator.deleteMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    // Create notification for creator
    const creatorNotification = await saveNotification({
      title: 'Pitch Rejected',
      message: `Your pitch for campaign "${pitch.campaign.name}" has been rejected by client.`,
      entity: 'Pitch',
      campaignId: pitch.campaignId,
      pitchId: pitchId,
      userId: pitch.userId,
    });

    if (pitch.userId) {
      getIo().to(pitch.userId).emit('notification', creatorNotification);
    }

    // Create notification for admin
    const adminUsers = pitch.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    for (const adminUser of adminUsers) {
      const adminNotification = await saveNotification({
        title: 'Pitch Rejected by Client',
        message: `A pitch for campaign "${pitch.campaign.name}" has been rejected by client.`,
        entity: 'Pitch',
        campaignId: pitch.campaignId,
        pitchId: pitchId,
        userId: adminUser.admin.userId,
      });

      if (adminUser.admin.userId) {
        getIo().to(adminUser.admin.userId).emit('notification', adminNotification);
      }
    }

    // Create campaign log for client rejection
    // Log campaign activity for client pitch rejection
    await prisma.campaignLog.create({
      data: {
        message: `${pitch.user.name || 'Creator'}'s profile has been rejected`,
        adminId: clientId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Pitch ${pitchId} rejected by client, creator removed from campaign`);

    // Emit to campaign room for real-time updates
    getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
      pitchId,
      campaignId: pitch.campaignId,
      newStatus: 'REJECTED',
      action: 'reject',
      updatedBy: clientId,
      updatedAt: new Date().toISOString(),
    });

    return res.status(200).json({ message: 'Pitch rejected and creator removed from campaign' });
  } catch (error) {
    console.error('Error rejecting pitch by client:', error);
    return res.status(500).json({ message: 'Failed to reject pitch' });
  }
};

// Withdraw an approved creator from the campaign
export const withdrawCreatorFromCampaign = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { reason } = req.body;
  const adminId = req.userId;

  try {
    console.log(`Admin ${adminId} withdrawing creator from pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: true,
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Only allow withdrawal for approved pitches (APPROVED, AGREEMENT_PENDING, AGREEMENT_SUBMITTED)
    const withdrawableStatuses = ['APPROVED', 'AGREEMENT_PENDING', 'AGREEMENT_SUBMITTED', 'approved'];
    if (!withdrawableStatuses.includes(pitch.status || '')) {
      return res.status(400).json({
        message: 'Creator can only be withdrawn after being approved. Use reject for non-approved pitches.',
      });
    }

    // Update pitch status to WITHDRAWN
    const updatedPitch = await prisma.pitch.update({
      where: { id: pitchId },
      data: {
        status: 'WITHDRAWN',
        rejectionReason: reason || 'Withdrawn by admin',
        rejectedByAdminId: adminId,
      },
      include: {
        campaign: true,
        user: true,
      },
    });

    await prisma.shortListedCreator.deleteMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    // Withdraw any reimbursement receipts (before their agreements go); files are removed below
    const receiptFileUrls = await deleteCreatorReceipts(pitch.campaignId, pitch.userId);

    // Delete any existing creator agreement for this campaign
    await prisma.creatorAgreement.deleteMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    // Delete any submissions for this creator in this campaign
    await prisma.submission.deleteMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    await prisma.logistic.deleteMany({
      where: {
        creatorId: pitch.userId,
        campaignId: pitch.campaignId,
      },
    });

    // The withdrawn creator's sent agreements no longer use credits
    await syncCampaignCreditCounters(pitch.campaignId);

    // All DB deletes done — now drop the receipt files from storage
    await deleteReceiptFiles(receiptFileUrls, pitch.campaignId, pitch.userId);

    // Create notification for creator
    const notification = await saveNotification({
      userId: pitch.userId,
      title: 'Withdrawn from Campaign',
      message: `You have been withdrawn from campaign "${pitch.campaign.name}".`,
      entity: 'Pitch',
      entityId: pitch.campaignId,
    });

    if (pitch.userId) {
      getIo().to(pitch.userId).emit('notification', notification);
      getIo().to(pitch.userId).emit('pitchUpdate');
    }

    // Create campaign log
    // Log campaign activity for admin withdrawal
    await prisma.campaignLog.create({
      data: {
        message: `${pitch.user.name || 'Creator'} has been withdrawn from the campaign`,
        adminId: adminId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Creator ${pitch.userId} withdrawn from campaign ${pitch.campaignId}`);

    // Emit to campaign room for real-time updates
    getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
      pitchId,
      campaignId: pitch.campaignId,
      newStatus: 'WITHDRAWN',
      action: 'withdraw',
      updatedBy: adminId,
      updatedAt: new Date().toISOString(),
    });
    emitCreatorCampaignMembershipUpdated({
      userId: pitch.userId,
      campaignId: pitch.campaignId,
      pitchId,
      action: 'withdraw',
    });

    return res.status(200).json({
      message: 'Creator successfully withdrawn from campaign',
      pitch: updatedPitch,
    });
  } catch (error) {
    console.error('Error withdrawing creator from campaign:', error);
    return res.status(500).json({ message: 'Failed to withdraw creator from campaign' });
  }
};

// V3.1 Flow: Client maybe option
export const maybePitchByClient = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { rejectionReason, customRejectionText } = req.body;
  const clientId = req.userId;

  try {
    console.log(`Client ${clientId} setting pitch ${pitchId} to maybe`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Check if this is a client-created campaign OR admin-created v4 campaign
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if pitch is in correct status (also allow AWAITING_APPROVAL for fallback/client-approver flows)
    if (pitch.status !== 'SENT_TO_CLIENT' && pitch.status !== 'INVITED' && pitch.status !== 'AWAITING_APPROVAL') {
      return res.status(400).json({ message: 'Pitch is not in correct status for client action' });
    }

    // Verify client has access to this campaign
    const clientAccess = pitch.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );

    if (!clientAccess) {
      return res.status(403).json({ message: 'Client not authorized for this campaign' });
    }

    // Row-level permission for approver role: can only maybe pitches assigned to them
    const campaignClientMaybe = await prisma.campaignClient.findFirst({
      where: { campaignId: pitch.campaignId, client: { userId: clientId as string } },
    });
    if (campaignClientMaybe?.role === 'approver') {
      const userMaybe = await prisma.user.findUnique({ where: { id: clientId as string } });
      const assignedCreatorMaybe = await prisma.approvalRequestCreator.findFirst({
        where: {
          pitchId: pitchId,
          approvalRequest: { approverEmail: userMaybe?.email as string, campaignId: pitch.campaignId },
        },
      });
      if (!assignedCreatorMaybe) {
        return res.status(403).json({ message: 'Approver can only action pitches assigned to them' });
      }
    }

    const claimed = await prisma.pitch.updateMany({
      where: { id: pitchId, status: { in: CLIENT_DECIDABLE } },
      data: {
        status: 'MAYBE',
        maybeByClientId: clientId,
        rejectionReason: rejectionReason,
        customRejectionText: customRejectionText,
        completedAt: new Date().toISOString(),
      },
    });
    if (claimed.count === 0) return res.status(409).json({ message: ALREADY_DECIDED });

    // Create notification for creator
    await prisma.notification.create({
      data: {
        title: 'Pitch Under Consideration',
        message: `Your pitch for campaign "${pitch.campaign.name}" is under consideration by the client.`,
        entity: 'Pitch',
        campaignId: pitch.campaignId,
        pitchId: pitchId,
        userId: pitch.userId,
      },
    });

    // Create notification for admin
    const adminUsers = pitch.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    for (const adminUser of adminUsers) {
      await prisma.notification.create({
        data: {
          title: 'Pitch Set to Maybe by Client',
          message: `A pitch for campaign "${pitch.campaign.name}" has been set to maybe by client.`,
          entity: 'Pitch',
          campaignId: pitch.campaignId,
          pitchId: pitchId,
          userId: adminUser.admin.userId,
        },
      });
    }

    // Create campaign log for client maybe
    // Log campaign activity for client setting pitch to maybe
    await prisma.campaignLog.create({
      data: {
        message: `Chose maybe for ${pitch.user.name || 'Creator'}`,
        adminId: clientId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Pitch ${pitchId} set to maybe by client`);

    // Emit to campaign room for real-time updates
    getIo().to(pitch.campaignId).emit('v3:pitch:status-updated', {
      pitchId,
      campaignId: pitch.campaignId,
      newStatus: 'MAYBE',
      action: 'maybe',
      updatedBy: clientId,
      updatedAt: new Date().toISOString(),
    });

    return res.status(200).json({ message: 'Pitch status updated to maybe' });
  } catch (error) {
    console.error('Error setting pitch to maybe by client:', error);
    return res.status(500).json({ message: 'Failed to update pitch status' });
  }
};

// V3 Flow: Admin sets agreement details
export const setPitchAgreement = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { amount, agreementTemplateId } = req.body;
  const adminId = req.userId;

  try {
    console.log(`Admin ${adminId} setting agreement for pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: true,
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Check if this is a client-created campaign OR v4 campaign (admin-created with client managers)
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if pitch is in correct status
    if (pitch.status !== 'APPROVED') {
      return res.status(400).json({ message: 'Pitch is not in correct status for agreement setup' });
    }

    // Agreements use a fixed company signatory, so a template is optional (kept for older campaigns).
    const resolvedTemplateId =
      (agreementTemplateId as string | undefined) || pitch.campaign.agreementTemplateId || null;

    // Update pitch status and set agreement details
    const updatedPitchAgreement = await prisma.pitch.update({
      where: { id: pitchId },
      data: {
        status: 'AGREEMENT_PENDING',
        amount: amount ? (typeof amount === 'string' ? parseInt(amount) : amount) : null,
        agreementTemplateId: resolvedTemplateId,
        outreachStatus: 'CONFIRMED',
        outreachUpdatedAt: new Date(),
        outreachUpdatedBy: adminId,
      },
      select: {
        id: true,
        outreachStatus: true,
        outreachUpdatedAt: true,
        outreachUpdatedBy: true,
      },
    });

    if (getIo()) {
      getIo().to(pitch.campaignId).emit('v3:pitch:outreach-updated', {
        pitchId: updatedPitchAgreement.id,
        campaignId: pitch.campaignId,
        outreachStatus: updatedPitchAgreement.outreachStatus,
        outreachUpdatedAt: updatedPitchAgreement.outreachUpdatedAt,
        outreachUpdatedBy: updatedPitchAgreement.outreachUpdatedBy,
        updatedAt: new Date().toISOString(),
      });
    }

    // Create notification for creator
    await prisma.notification.create({
      data: {
        title: 'Agreement Ready',
        message: `An agreement has been prepared for your pitch on campaign "${pitch.campaign.name}". Please review and submit.`,
        entity: 'Pitch',
        campaignId: pitch.campaignId,
        pitchId: pitchId,
        userId: pitch.userId,
      },
    });

    console.log(`Agreement set for pitch ${pitchId}, status updated to PENDING_CREATOR_AGREEMENT`);
    return res.status(200).json({ message: 'Agreement set and sent to creator for review' });
  } catch (error) {
    console.error('Error setting pitch agreement:', error);
    return res.status(500).json({ message: 'Failed to set agreement' });
  }
};

// V3 Flow: Creator submits agreement
export const submitAgreement = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const creatorId = req.userId;

  try {
    console.log(`Creator ${creatorId} submitting agreement for pitch ${pitchId}`);

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
        user: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Verify creator owns this pitch
    if (pitch.userId !== creatorId) {
      return res.status(403).json({ message: 'You can only submit agreements for your own pitches' });
    }

    // Check if this is a client-created campaign OR v4 campaign (admin-created with client managers)
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if pitch is in correct status for agreement submission
    // Allow AGREEMENT_PENDING (initial submission) and AGREEMENT_SUBMITTED (when resubmitting after changes requested)
    if (pitch.status !== 'AGREEMENT_PENDING' && pitch.status !== 'AGREEMENT_SUBMITTED') {
      return res.status(400).json({
        message: `Pitch is not in correct status for agreement submission. Current status: ${pitch.status}`,
      });
    }

    // If pitch is already AGREEMENT_SUBMITTED, check if the agreement submission needs changes
    if (pitch.status === 'AGREEMENT_SUBMITTED') {
      const agreementSubmission = await prisma.submission.findFirst({
        where: {
          userId: pitch.userId,
          campaignId: pitch.campaignId,
          submissionType: {
            type: 'AGREEMENT_FORM',
          },
        },
      });

      // Only allow resubmission if agreement submission is in CHANGES_REQUIRED status
      if (!agreementSubmission || agreementSubmission.status !== 'CHANGES_REQUIRED') {
        return res.status(400).json({
          message: 'Agreement has already been submitted and is not pending changes',
        });
      }
    }

    // Update pitch status to completed
    await prisma.pitch.update({
      where: { id: pitchId },
      data: {
        status: 'AGREEMENT_SUBMITTED',
        completedAt: new Date(),
      },
    });

    // Update submission status from IN_PROGRESS to PENDING_REVIEW
    await prisma.submission.updateMany({
      where: {
        userId: pitch.userId,
        campaignId: pitch.campaignId,
        submissionType: {
          type: 'AGREEMENT_FORM',
        },
      },
      data: {
        status: 'PENDING_REVIEW',
      },
    });

    // Note: Creator agreement record creation skipped due to schema mismatch
    // TODO: Update CreatorAgreement model to match V3 flow requirements

    // Create notification for admin and client
    const adminAndClientUsers = pitch.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin' || ca.admin.user.role === 'client',
    );

    for (const user of adminAndClientUsers) {
      await prisma.notification.create({
        data: {
          title: 'Agreement Submitted',
          message: `Creator has submitted agreement for campaign "${pitch.campaign.name}".`,
          entity: 'Pitch',
          campaignId: pitch.campaignId,
          pitchId: pitchId,
          userId: user.admin.userId,
        },
      });
    }

    // Log campaign activity for agreement submission
    await prisma.campaignLog.create({
      data: {
        message: `${pitch.user.name || 'Creator'} submitted agreement`,
        adminId: creatorId,
        campaignId: pitch.campaignId,
      },
    });

    console.log(`Agreement submitted for pitch ${pitchId}, status updated to AGREEMENT_SUBMITTED`);
    return res.status(200).json({ message: 'Agreement submitted successfully' });
  } catch (error) {
    console.error('Error submitting agreement:', error);
    return res.status(500).json({ message: 'Failed to submit agreement' });
  }
};

// Get pitches for v3 flow with role-based status display
export const getPitchesV3 = async (req: Request, res: Response) => {
  const { campaignId, status } = req.query;
  const userId = req.userId;

  try {
    // Get user role
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });

    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }

    const whereClause: any = {};

    if (campaignId) {
      whereClause.campaignId = campaignId as string;
    }

    if (status) {
      whereClause.status = status as string;
    }

    const pitchInclude = {
      campaign: true,
      ...LATEST_SCRAPE_EVIDENCE,
      user: {
        include: {
          creator: {
            include: {
              instagramUser: true,
              tiktokUser: true,
              mediaKit: true,
              // The pitch modal shows interest chips; without this they would
              // only arrive on the secondary creator fetch and pop in late.
              interests: {
                select: {
                  id: true,
                  name: true,
                  rank: true,
                },
              },
              creditTier: {
                select: {
                  id: true,
                  name: true,
                  creditsPerVideo: true,
                },
              },
            },
          },
        },
      },
      admin: {
        include: {
          user: true,
        },
      },
      client: true,
      rejectedByAdmin: {
        include: {
          user: true,
        },
      },
      rejectedByClient: true,
    };

    const loadPitches = () =>
      prisma.pitch.findMany({
        where: {
          ...whereClause,
        },
        include: pitchInclude,
        orderBy: {
          createdAt: 'desc',
        },
      });

    let pitches = await loadPitches();

    const pendingExtractionIds = [
      ...new Set(
        pitches
          .map((pitch) => pitch.pendingExtractionId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
    let appliedPendingMetrics = false;
    for (const extractionId of pendingExtractionIds) {
      try {
        // eslint-disable-next-line no-await-in-loop
        appliedPendingMetrics =
          (await applyExtractionToPendingPitchesSafe(extractionId, prisma as never)) || appliedPendingMetrics;
      } catch (error) {
        console.error('pending pitch apply failed', {
          extractionId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (appliedPendingMetrics) {
      pitches = await loadPitches();
    }

    const transformedPitches = pitches
      .filter((pitch) => {
        const normalizedStatus = normalizePitchStatusForV4(pitch);

        // Exclude drafts from admin/client views - drafts are only visible to the creator who owns them
        if (normalizedStatus === 'DRAFT' || normalizedStatus === 'draft') {
          return false;
        }

        if (user.role === 'client') {
          return (
            normalizedStatus === 'SENT_TO_CLIENT' ||
            normalizedStatus === 'INVITED' ||
            normalizedStatus === 'APPROVED' ||
            normalizedStatus === 'REJECTED' ||
            normalizedStatus === 'MAYBE' ||
            normalizedStatus === 'AGREEMENT_PENDING' ||
            normalizedStatus === 'AGREEMENT_SUBMITTED' ||
            normalizedStatus === 'AWAITING_APPROVAL'
          );
        }
        return true;
      })
      .map((pitch) => {
        const normalizedStatus = normalizePitchStatusForV4(pitch);
        let displayStatus: string | null = normalizedStatus;

        if (user.role === 'admin' || user.role === 'superadmin') {
          if (normalizedStatus === 'SENT_TO_CLIENT' && pitch.adminComments) {
            displayStatus = 'SENT_TO_CLIENT_WITH_COMMENTS';
          } else if (normalizedStatus === 'INVITED') {
            displayStatus = 'SENT_TO_CLIENT';
          } else {
            displayStatus = normalizedStatus;
          }
        } else if (user.role === 'client') {
          if (normalizedStatus === 'SENT_TO_CLIENT' || normalizedStatus === 'INVITED') {
            displayStatus = 'PENDING_REVIEW';
          } else if (normalizedStatus === 'AGREEMENT_PENDING' || normalizedStatus === 'AGREEMENT_SUBMITTED') {
            displayStatus = 'APPROVED';
          }
        } else if (user.role === 'creator') {
          if (normalizedStatus === 'SENT_TO_CLIENT' || normalizedStatus === 'INVITED') {
            displayStatus = 'PENDING_REVIEW';
          } else if (normalizedStatus === 'AGREEMENT_PENDING' || normalizedStatus === 'AGREEMENT_SUBMITTED') {
            displayStatus = 'APPROVED';
          }
        }

        let sanitizedUser = undefined;
        if (pitch.user) {
          const { password, xeroRefreshToken, ...restUser } = pitch.user;
          sanitizedUser = { ...restUser };
        }

        return withScrapedEvidence({
          ...pitch,
          status: normalizedStatus,
          user: sanitizedUser,
          displayStatus, // Add display status for frontend
        });
      });

    return res.status(200).json(transformedPitches);
  } catch (error) {
    console.error('Error getting v3 pitches:', error);
    return res.status(500).json({ message: 'Failed to get pitches' });
  }
};

// Get single pitch with role-based status display
export const getPitchByIdV3 = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const userId = req.userId;

  try {
    // Get user role
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });

    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }

    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        campaign: true,
        ...LATEST_SCRAPE_EVIDENCE,
        user: {
          include: {
            creator: {
              include: {
                instagramUser: true,
                tiktokUser: true,
                mediaKit: true,
                // Same shape as getPitchesV3, so either endpoint can feed the modal.
                interests: {
                  select: {
                    id: true,
                    name: true,
                    rank: true,
                  },
                },
                creditTier: {
                  select: {
                    id: true,
                    name: true,
                    creditsPerVideo: true,
                  },
                },
              },
            },
          },
        },
        admin: {
          include: {
            user: true,
          },
        },
        client: true,
        rejectedByAdmin: {
          include: {
            user: true,
          },
        },
        rejectedByClient: true,
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Check if this is a client-created campaign OR v4 campaign (admin-created with client managers)
    if (pitch.campaign.origin !== 'CLIENT' && pitch.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // For clients: only allow access to pitches that are SENT_TO_CLIENT or APPROVED
    // Hide pitches with PENDING_REVIEW status (admin review stage)
    if (user.role === 'client' && pitch.status === 'PENDING_REVIEW') {
      return res.status(403).json({ message: 'Access denied. This pitch is still under admin review.' });
    }

    // Set status based on adminComments

    // Transform pitch to show role-based status
    let displayStatus: string | null = pitch.status;

    // Role-based status display logic
    if (user.role === 'admin' || user.role === 'superadmin') {
      // Admin sees: PENDING_REVIEW -> PENDING_REVIEW, SENT_TO_CLIENT -> SENT_TO_CLIENT, APPROVED -> APPROVED
      if (pitch.status === 'SENT_TO_CLIENT' && pitch.adminComments) {
        displayStatus = 'SENT_TO_CLIENT_WITH_COMMENTS';
      } else if (pitch.status === 'INVITED') {
        displayStatus = 'SENT_TO_CLIENT';
      }
    } else if (user.role === 'client') {
      // Client sees: SENT_TO_CLIENT -> PENDING_REVIEW, APPROVED -> APPROVED
      if (pitch.status === 'SENT_TO_CLIENT' || pitch.status === 'INVITED') {
        displayStatus = 'PENDING_REVIEW';
      }
    } else if (user.role === 'creator') {
      // Creator sees: PENDING_REVIEW -> PENDING_REVIEW, SENT_TO_CLIENT -> PENDING_REVIEW, APPROVED -> APPROVED
      if (pitch.status === 'SENT_TO_CLIENT' || pitch.status === 'INVITED') {
        displayStatus = 'PENDING_REVIEW';
      }
    }

    const transformedPitch = withScrapedEvidence({
      ...pitch,
      displayStatus, // Add display status for frontend
    });

    return res.status(200).json(transformedPitch);
  } catch (error) {
    console.error('Error getting pitch by ID:', error);
    return res.status(500).json({ message: 'Failed to get pitch' });
  }
};

// V3 Draft Submission Flow Functions

// V3: Creator submits draft (First Draft or Final Draft)
export const submitDraftV3 = async (req: Request, res: Response) => {
  const { submissionId, caption, photosDriveLink, rawFootagesDriveLink } = JSON.parse(req.body.data);
  const files = req.files as any;
  const creatorId = req.userId;

  try {
    console.log(`Creator ${creatorId} submitting draft V3 for submission ${submissionId}`);

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Verify creator owns this submission
    if (submission.userId !== creatorId) {
      return res.status(403).json({ message: 'You can only submit drafts for your own submissions' });
    }

    // Check if this is a client-created campaign OR v4 campaign (admin-created with client managers)
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'IN_PROGRESS' && submission.status !== 'CHANGES_REQUIRED') {
      return res.status(400).json({
        message: `Submission is not in correct status for draft submission. Current status: ${submission.status}`,
      });
    }

    // Handle file uploads (simplified for now - you can add the full file processing logic here)
    // This is a placeholder - you'll need to implement the actual file upload logic

    // Update submission status to PENDING_REVIEW (admin review)
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: 'PENDING_REVIEW',
        submissionDate: new Date(),
        content: caption || null,
        photosDriveLink: photosDriveLink || null,
        rawFootagesDriveLink: rawFootagesDriveLink || null,
      },
    });

    // Create notification for admin users
    const adminUsers = submission.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    for (const adminUser of adminUsers) {
      await prisma.notification.create({
        data: {
          title: 'Draft Submitted for Review',
          message: `A ${submission.submissionType.type.toLowerCase().replace('_', ' ')} has been submitted for campaign "${submission.campaign.name}".`,
          entity: 'Draft',
          campaignId: submission.campaignId,
          userId: adminUser.admin.userId,
        },
      });
    }

    console.log(`Draft submitted for submission ${submissionId}, status updated to PENDING_REVIEW`);
    return res.status(200).json({ message: 'Draft submitted successfully for admin review' });
  } catch (error) {
    console.error('Error submitting draft V3:', error);
    return res.status(500).json({ message: 'Failed to submit draft' });
  }
};

// V3: Admin approves draft and sends to client
export const approveDraftByAdminV3 = async (req: Request, res: Response) => {
  const { submissionId, feedback } = req.body;
  const adminId = req.userId;

  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    console.log(`Admin ${adminId} approving draft V3 for submission ${submissionId}`);

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Check if this is a client-created campaign
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'PENDING_REVIEW') {
      return res.status(400).json({
        message: `Submission is not in correct status for admin approval. Current status: ${submission.status}`,
      });
    }

    // Update submission status to SENT_TO_CLIENT
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: 'SENT_TO_CLIENT',
        approvedByAdminId: adminId,
        completedAt: new Date(),
      },
    });

    // Add feedback if provided
    if (feedback) {
      await prisma.feedback.create({
        data: {
          content: feedback,
          type: 'COMMENT',
          adminId: adminId,
          submissionId: submissionId,
        },
      });
    }

    // Create notification for client users
    const clientUsers = submission.campaign.campaignAdmin.filter((ca) => ca.admin.user.role === 'client');

    for (const clientUser of clientUsers) {
      await prisma.notification.create({
        data: {
          title: 'Draft Sent to Client',
          message: `A ${submission.submissionType.type.toLowerCase().replace('_', ' ')} has been approved by admin and sent to you for review.`,
          entity: 'Draft',
          campaignId: submission.campaignId,
          userId: clientUser.admin.userId,
        },
      });
    }

    console.log(`Draft ${submissionId} approved by admin, status updated to SENT_TO_CLIENT`);
    return res.status(200).json({ message: 'Draft approved and sent to client for review' });
  } catch (error) {
    console.error('Error approving draft by admin V3:', error);
    return res.status(500).json({ message: 'Failed to approve draft' });
  }
};

// V3: Admin requests changes for draft
export const requestChangesByAdminV3 = async (req: Request, res: Response) => {
  const { submissionId, feedback, reasons } = req.body;
  const adminId = req.userId;

  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    console.log(`Admin ${adminId} requesting changes for draft V3 submission ${submissionId}`);

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Check if this is a client-created campaign
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'PENDING_REVIEW') {
      return res.status(400).json({
        message: `Submission is not in correct status for changes request. Current status: ${submission.status}`,
      });
    }

    // Update submission status to CHANGES_REQUIRED
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: 'CHANGES_REQUIRED',
        approvedByAdminId: adminId,
        completedAt: new Date(),
      },
    });

    // Add feedback
    await prisma.feedback.create({
      data: {
        content: feedback,
        type: 'REASON',
        reasons: reasons,
        adminId: adminId,
        submissionId: submissionId,
      },
    });

    // Create notification for creator
    await prisma.notification.create({
      data: {
        title: 'Changes Requested',
        message: `Changes have been requested for your ${submission.submissionType.type.toLowerCase().replace('_', ' ')} in campaign "${submission.campaign.name}".`,
        entity: 'Draft',
        campaignId: submission.campaignId,
        userId: submission.userId,
      },
    });

    console.log(`Changes requested for draft ${submissionId}, status updated to CHANGES_REQUIRED`);
    return res.status(200).json({ message: 'Changes requested successfully' });
  } catch (error) {
    console.error('Error requesting changes by admin V3:', error);
    return res.status(500).json({ message: 'Failed to request changes' });
  }
};

// V3: Client approves draft
export const approveDraftByClientV3 = async (req: Request, res: Response) => {
  const { submissionId, feedback } = req.body;
  const clientId = req.userId;

  if (!clientId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    console.log(`Client ${clientId} approving draft V3 for submission ${submissionId}`);

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Check if this is a client-created campaign
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'SENT_TO_CLIENT') {
      return res.status(400).json({
        message: `Submission is not in correct status for client approval. Current status: ${submission.status}`,
      });
    }

    // Verify client has access to this campaign
    const clientAccess = submission.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );

    if (!clientAccess) {
      return res.status(403).json({ message: 'Client not authorized for this campaign' });
    }

    // Update submission status to CLIENT_APPROVED
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: 'CLIENT_APPROVED',
        completedAt: new Date(),
      },
    });

    // Add feedback if provided
    if (feedback) {
      await prisma.feedback.create({
        data: {
          content: feedback,
          type: 'COMMENT',
          adminId: clientId,
          submissionId: submissionId,
        },
      });
    }

    // Check if this is the final step (posting submission)
    if (submission.submissionType.type === 'POSTING') {
      // Generate invoice or mark campaign as completed
      console.log(`Posting approved by client - campaign ${submission.campaignId} completed`);
      // TODO: Add invoice generation logic here
    } else {
      // Activate next submission in the workflow
      const nextSubmission = await prisma.submission.findFirst({
        where: {
          userId: submission.userId,
          campaignId: submission.campaignId,
          submissionType: {
            type: submission.submissionType.type === 'FIRST_DRAFT' ? 'FINAL_DRAFT' : 'POSTING',
          },
        },
      });

      if (nextSubmission) {
        await prisma.submission.update({
          where: { id: nextSubmission.id },
          data: {
            status: 'IN_PROGRESS',
            nextsubmissionDate: new Date(),
          },
        });
      }
    }

    // Create notification for admin and creator
    const adminUsers = submission.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    // Determine entity based on submission type - this is a client action
    const clientEntity = getEntityFromSubmissionType(submission.submissionType.type, 'client');

    for (const adminUser of adminUsers) {
      await prisma.notification.create({
        data: {
          title: 'Draft Approved by Client',
          message: `A ${submission.submissionType.type.toLowerCase().replace('_', ' ')} has been approved by client for campaign "${submission.campaign.name}".`,
          entity: clientEntity as any,
          campaignId: submission.campaignId,
          userId: adminUser.admin.userId,
        },
      });
    }

    // Notify creator - use generic entity for creator notifications
    const creatorEntity = getEntityFromSubmissionType(submission.submissionType.type);

    await prisma.notification.create({
      data: {
        title: 'Draft Approved',
        message: `Your ${submission.submissionType.type.toLowerCase().replace('_', ' ')} has been approved by client for campaign "${submission.campaign.name}".`,
        entity: creatorEntity as any,
        campaignId: submission.campaignId,
        userId: submission.userId,
      },
    });

    console.log(`Draft ${submissionId} approved by client, status updated to CLIENT_APPROVED`);
    return res.status(200).json({ message: 'Draft approved by client' });
  } catch (error) {
    console.error('Error approving draft by client V3:', error);
    return res.status(500).json({ message: 'Failed to approve draft' });
  }
};

// V3: Client requests changes for draft
export const requestChangesByClientV3 = async (req: Request, res: Response) => {
  const { submissionId, feedback, reasons } = req.body;
  const clientId = req.userId;

  if (!clientId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    console.log(`Client ${clientId} requesting changes for draft V3 submission ${submissionId}`);

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Check if this is a client-created campaign
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'SENT_TO_CLIENT') {
      return res.status(400).json({
        message: `Submission is not in correct status for changes request. Current status: ${submission.status}`,
      });
    }

    // Verify client has access to this campaign
    const clientAccess = submission.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );

    if (!clientAccess) {
      return res.status(403).json({ message: 'Client not authorized for this campaign' });
    }

    // Update submission status to SENT_TO_ADMIN
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: 'SENT_TO_ADMIN',
        completedAt: new Date(),
      },
    });

    // Add feedback
    await prisma.feedback.create({
      data: {
        content: feedback,
        type: 'REASON',
        reasons: reasons,
        adminId: clientId,
        submissionId: submissionId,
      },
    });

    // Create notification for admin
    const adminUsers = submission.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    // Determine entity based on submission type
    const entity = getEntityFromSubmissionType(submission.submissionType.type, 'client');

    for (const adminUser of adminUsers) {
      await prisma.notification.create({
        data: {
          title: 'Client Requested Changes',
          message: `Client has requested changes for ${submission.submissionType.type.toLowerCase().replace('_', ' ')} in campaign "${submission.campaign.name}".`,
          entity: entity as any,
          campaignId: submission.campaignId,
          userId: adminUser.admin.userId,
        },
      });
    }

    console.log(`Changes requested by client for draft ${submissionId}, status updated to SENT_TO_ADMIN`);
    return res.status(200).json({ message: 'Changes requested by client' });
  } catch (error) {
    console.error('Error requesting changes by client V3:', error);
    return res.status(500).json({ message: 'Failed to request changes' });
  }
};

// V3: Admin reviews client feedback and forwards to creator
export const forwardClientFeedbackV3 = async (req: Request, res: Response) => {
  const { submissionId, adminFeedback } = req.body;
  const adminId = req.userId;

  if (!adminId) return res.status(401).json({ message: 'Unauthorized' });

  try {
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: true,
        campaign: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    // Check if this is a client-created campaign
    if (submission.campaign.origin !== 'CLIENT' && submission.campaign.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'This endpoint is only for client-created campaigns or v4 campaigns' });
    }

    // Check if submission is in correct status
    if (submission.status !== 'SENT_TO_ADMIN') {
      return res.status(400).json({
        message: `Submission is not in correct status for forwarding feedback. Current status: ${submission.status}`,
      });
    }

    // Only update status if it's currently SENT_TO_ADMIN, otherwise keep it as CHANGES_REQUIRED
    if (submission.status === 'SENT_TO_ADMIN') {
      await prisma.submission.update({
        where: { id: submissionId },
        data: {
          status: 'CHANGES_REQUIRED',
        },
      });
    }

    // Add admin's review of client feedback
    if (adminFeedback) {
      await prisma.feedback.create({
        data: {
          content: adminFeedback,
          type: 'COMMENT',
          adminId: adminId,
          submissionId: submissionId,
        },
      });
    }

    // Create notification for creator - this is an admin action
    const adminEntity = getEntityFromSubmissionType(submission.submissionType.type, 'admin');

    await prisma.notification.create({
      data: {
        title: 'Changes Required',
        message: `Changes have been requested for your ${submission.submissionType.type.toLowerCase().replace('_', ' ')} in campaign "${submission.campaign.name}". Please review the feedback and resubmit.`,
        entity: adminEntity as any,
        campaignId: submission.campaignId,
        userId: submission.userId,
      },
    });

    console.log(`Client feedback forwarded for submission ${submissionId}, status updated to CHANGES_REQUIRED`);
    return res.status(200).json({ message: 'Client feedback forwarded to creator' });
  } catch (error) {
    console.error('Error forwarding client feedback V3:', error);
    return res.status(500).json({ message: 'Failed to forward feedback' });
  }
};

// Update guest creator information
export const updateGuestCreatorInfo = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { name, followerCount, engagementRate, profileLink, adminComments } = req.body;
  const userId = req.userId;

  try {
    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: { user: { include: { creator: true } } },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Exact campaign authorization. The old `isAdminOrClient` middleware let
    // any client edit any guest creator's metrics.
    const policy = await canManageCampaignCreators(userId, pitch.campaignId, prisma as never);
    if (!policy.allowed) {
      return res
        .status(policy.code === 'CAMPAIGN_NOT_FOUND' ? 404 : 403)
        .json({ message: policy.message, code: policy.code });
    }

    const isGuest =
      pitch.user?.email?.includes('@tempmail.com') ||
      pitch.user?.email?.startsWith('guest_') ||
      pitch.user?.creator?.isGuest === true;

    if (!isGuest) {
      return res.status(400).json({ message: 'This endpoint is only for guest creators' });
    }

    if (!name?.trim() || !profileLink?.trim()) {
      return res.status(400).json({ message: 'Creator name and profile link are required' });
    }

    // Canonicalize a supported link so identity stays consistent. A link this
    // backend cannot canonicalize keeps its raw form, as it does today.
    const trimmedLink = profileLink.trim();
    const normalized = normalizeProfileUrl(trimmedLink);
    if (!normalized.ok && /instagram\.com|tiktok\.com|threads\.(?:com|net)/i.test(trimmedLink)) {
      return res.status(400).json({ message: normalized.message, code: normalized.code });
    }
    const canonicalKey = normalized.ok ? normalized.profile.canonicalKey : null;
    const storedLink = normalized.ok ? normalized.profile.canonicalUrl : trimmedLink;
    const platform = normalized.ok ? normalized.profile.platform : (pitch.selectedPlatform ?? null);

    // Numeric validation. A count must be a whole number above zero. The
    // metric slot is a percentage, or Recent Views digits on Threads.
    const parsedFollowerCount = parseFollowerCount(followerCount);
    if (parsedFollowerCount === 'invalid') {
      return res.status(400).json({ message: 'Follower count must be a whole number above zero.' });
    }
    const parsedEngagementRate = parsePrimaryMetric(platform, engagementRate);
    if (parsedEngagementRate === 'invalid') {
      return res.status(400).json({ message: primaryMetricInvalidMessage(platform) });
    }

    if (canonicalKey) {
      const conflict = await prisma.guestProfileIdentityConflict.findUnique({
        where: { canonicalProfileKey: canonicalKey },
      });
      if (conflict && conflict.status === 'UNRESOLVED') {
        return res.status(409).json({
          message: `${canonicalKey} matches more than one existing guest creator. Resolve the conflict first.`,
          code: 'GUEST_IDENTITY_CONFLICT',
        });
      }

      const owner = await prisma.creator.findFirst({
        where: { guestProfileKey: canonicalKey },
        select: { userId: true },
      });
      if (owner && owner.userId !== pitch.userId) {
        return res.status(409).json({
          message: 'Another creator already uses this profile link.',
          code: 'PROFILE_LINK_TAKEN',
        });
      }
    }

    const finalName = name.trim();
    const finalComments = adminComments?.trim() || null;

    // One transaction. The old code did three separate writes, so a failure
    // between them left the name, the creator, and the pitch inconsistent.
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: pitch.userId }, data: { name: finalName } });

      if (pitch.user?.creator) {
        const creatorUpdateData: any = { profileLink: storedLink };
        if (canonicalKey) creatorUpdateData.guestProfileKey = canonicalKey;

        if (followerCount !== undefined) {
          if (parsedFollowerCount === null) {
            creatorUpdateData.manualFollowerCount = null;
            creatorUpdateData.creditTierId = null;
            creatorUpdateData.tierUpdatedAt = new Date();
          } else {
            const tier = await tx.creditTier.findFirst({
              where: {
                isActive: true,
                minFollowers: { lte: parsedFollowerCount },
                OR: [{ maxFollowers: { gte: parsedFollowerCount } }, { maxFollowers: null }],
              },
              orderBy: [{ minFollowers: 'desc' }],
            });

            // `manualFollowerCount` is the column the UI reads. Both write
            // paths keep it in step; see risk R2.
            creatorUpdateData.manualFollowerCount = parsedFollowerCount;
            if (platform === 'tiktok') {
              creatorUpdateData.manualTiktokFollowerCount = parsedFollowerCount;
            } else if (platform === 'instagram') {
              creatorUpdateData.manualInstagramFollowerCount = parsedFollowerCount;
            }
            if (tier) {
              creatorUpdateData.creditTierId = tier.id;
              creatorUpdateData.tierUpdatedAt = new Date();
            }
          }
        }

        await tx.creator.update({ where: { userId: pitch.userId }, data: creatorUpdateData });
      }

      const pitchUpdateData: any = {};
      if (followerCount !== undefined) {
        pitchUpdateData.followerCount = parsedFollowerCount === null ? null : String(parsedFollowerCount);
      }
      if (engagementRate !== undefined) pitchUpdateData.engagementRate = parsedEngagementRate;
      if (adminComments !== undefined) pitchUpdateData.adminComments = finalComments;
      if (platform) pitchUpdateData.selectedPlatform = platform;

      if (Object.keys(pitchUpdateData).length > 0) {
        await tx.pitch.update({ where: { id: pitchId }, data: pitchUpdateData });
      }

      // Agreements read the shortlist snapshot first, so keep it in step with
      // the pitch, as the metrics endpoint and a finished fetch do.
      const shortlistUpdateData = {
        ...(followerCount !== undefined ? { followerCount: parsedFollowerCount } : {}),
        ...(platform ? { selectedPlatform: platform } : {}),
      };
      if (Object.keys(shortlistUpdateData).length > 0) {
        await tx.shortListedCreator.updateMany({
          where: { userId: pitch.userId, campaignId: pitch.campaignId },
          data: shortlistUpdateData,
        });
      }

      // No metrics sent (a scrape still owns them): no metric change to audit.
      if (followerCount === undefined && engagementRate === undefined) return;

      // An update has no receipt, so its provenance is manual or unavailable.
      const provenance = classifyMetricProvenance({
        receiptVerified: false,
        platform,
        original: {
          name: pitch.user?.name ?? null,
          followerCount: pitch.followerCount ? Number(pitch.followerCount) : null,
          engagementRate: pitch.engagementRate ?? null,
        },
        final: {
          name: finalName,
          followerCount: parsedFollowerCount === null ? null : parsedFollowerCount,
          engagementRate: parsedEngagementRate,
        },
      });

      await createDiscoveryMetricAudit(tx, {
        data: {
          pitchId,
          guestUserId: pitch.userId,
          canonicalProfileKey: canonicalKey,
          platform,
          originalName: provenance.original.name,
          originalFollowerCount: provenance.original.followerCount,
          originalEngagementRate: provenance.original.engagementRate,
          finalName: provenance.final.name,
          finalFollowerCount: provenance.final.followerCount,
          finalEngagementRate: provenance.final.engagementRate,
          source: provenance.source,
          overrideReason: provenance.overrideReason ?? 'Edited by hand on the pitch row.',
          performedByUserId: userId as string,
          reviewerUserId: userId as string,
        },
      });
    });

    return res.status(200).json({
      message: 'Guest creator information updated successfully!',
      data: {
        name: finalName,
        followerCount: parsedFollowerCount === null ? null : String(parsedFollowerCount),
        engagementRate: parsedEngagementRate,
        profileLink: storedLink,
        adminComments: finalComments,
      },
    });
  } catch (error) {
    console.error('Error updating guest creator info:', error);
    return res.status(500).json({ message: 'Failed to update guest creator information' });
  }
};

/**
 * Hand-entered Followers and ER for a platform creator whose scrape failed.
 *
 * Open only while `metricsFailureCode` is set, and only for a creator with no
 * connected account on the pitch platform. A connected account supplies live
 * numbers, and a successful scrape supplies verified ones; neither is edited
 * here. Guest creators use `updateGuestCreatorInfo`.
 */
export const updatePlatformCreatorMetrics = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { followerCount, engagementRate } = req.body;
  const userId = req.userId;

  try {
    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: { user: { include: { creator: { include: { instagramUser: true, tiktokUser: true } } } } },
    });
    if (!pitch) return res.status(404).json({ message: 'Pitch not found' });

    const policy = await canManageCampaignCreators(userId, pitch.campaignId, prisma as never);
    if (!policy.allowed) {
      return res
        .status(policy.code === 'CAMPAIGN_NOT_FOUND' ? 404 : 403)
        .json({ message: policy.message, code: policy.code });
    }

    const creator = pitch.user?.creator;
    const isGuest =
      pitch.user?.email?.includes('@tempmail.com') ||
      pitch.user?.email?.startsWith('guest_') ||
      creator?.isGuest === true;
    if (!creator || isGuest) {
      return res
        .status(400)
        .json({ message: 'Use the guest creator form for this creator.', code: 'NOT_PLATFORM_CREATOR' });
    }

    if (pitch.pendingExtractionId) {
      return res.status(409).json({ message: 'The fetch for this creator is still running.', code: 'METRICS_PENDING' });
    }

    const platform = pitch.selectedPlatform;
    // Threads Recent Views is never fetched, so it is always typed by hand.
    // Followers on Threads still open only after a failed fetch.
    const isThreads = platform === 'threads';
    const fetchFailed = Boolean(pitch.metricsFailureCode);
    if (!fetchFailed && !isThreads) {
      return res.status(409).json({
        message: 'These numbers can only be entered by hand when the fetch failed.',
        code: 'METRICS_NOT_EDITABLE',
      });
    }

    const instagramConnected = creator.isFacebookConnected || Boolean(creator.instagramUser);
    const tiktokConnected = creator.isTiktokConnected || Boolean(creator.tiktokUser);
    // Threads creators never have a connected account.
    const connected = isThreads
      ? false
      : platform === 'instagram'
        ? instagramConnected
        : platform === 'tiktok'
          ? tiktokConnected
          : instagramConnected || tiktokConnected;
    if (connected) {
      return res.status(409).json({
        message: 'This creator has a connected account. Its numbers come from that account.',
        code: 'ACCOUNT_CONNECTED',
      });
    }

    // A Threads follower count from a successful fetch is not edited here, so
    // a sent count is refused openly instead of being dropped.
    const followersLocked = isThreads && !fetchFailed;
    const followerSent = followerCount !== undefined && followerCount !== null && String(followerCount).trim() !== '';
    if (followersLocked && followerSent) {
      return res.status(400).json({
        message: 'The follower count comes from the Threads profile. Enter recent views only.',
        code: 'FOLLOWERS_NOT_EDITABLE',
      });
    }
    const parsedFollowerCount = followersLocked ? null : parseFollowerCount(followerCount);
    if (parsedFollowerCount === 'invalid') {
      return res.status(400).json({ message: 'Follower count must be a whole number above zero.' });
    }
    const parsedEngagementRate = parsePrimaryMetric(platform, engagementRate);
    if (parsedEngagementRate === 'invalid') {
      return res.status(400).json({
        message: isThreads ? RECENT_VIEWS_INVALID_MESSAGE : 'Engagement rate must be a percentage between 0 and 1,000.',
      });
    }
    if (parsedFollowerCount === null && parsedEngagementRate === null) {
      return res.status(400).json({
        message: isThreads
          ? fetchFailed
            ? 'Enter a follower count or recent views.'
            : 'Enter recent views.'
          : 'Enter a follower count or an engagement rate.',
      });
    }

    // An empty or missing field means "leave it as is", never "erase it". The
    // dialog may open without a value the row showed from another source.
    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.pitch.update({
        where: { id: pitchId },
        data: {
          ...(parsedFollowerCount !== null ? { followerCount: String(parsedFollowerCount) } : {}),
          ...(parsedEngagementRate !== null ? { engagementRate: parsedEngagementRate } : {}),
        },
      });

      if (parsedFollowerCount !== null) {
        await assignCreditTier(tx as never, pitch.userId, parsedFollowerCount, platform);
        await tx.shortListedCreator.updateMany({
          where: { userId: pitch.userId, campaignId: pitch.campaignId },
          data: { followerCount: parsedFollowerCount },
        });
      }

      // Carries the rate into the creator's other campaigns, as a scrape does.
      // Only a typed rate is written; a blank one must not erase a rate that
      // another campaign saved. Threads Recent Views stays on the pitch only.
      if (parsedEngagementRate !== null && !isThreads) {
        const rate = Number(parsedEngagementRate);
        if (platform === 'tiktok') {
          await tx.creator.update({ where: { userId: pitch.userId }, data: { manualTiktokEngagementRate: rate } });
        } else if (platform === 'instagram') {
          await tx.creator.update({ where: { userId: pitch.userId }, data: { manualInstagramEngagementRate: rate } });
        }
      }

      const provenance = classifyMetricProvenance({
        receiptVerified: false,
        platform,
        original: {
          name: pitch.user?.name ?? null,
          followerCount: pitch.followerCount ? Number(pitch.followerCount) : null,
          engagementRate: pitch.engagementRate ?? null,
        },
        final: {
          name: pitch.user?.name ?? null,
          followerCount: next.followerCount ? Number(next.followerCount) : null,
          engagementRate: next.engagementRate ?? null,
        },
      });

      await tx.guestCreatorMetricAudit.create({
        data: {
          pitchId,
          guestUserId: pitch.userId,
          platform,
          originalName: provenance.original.name,
          originalFollowerCount: provenance.original.followerCount,
          originalEngagementRate: provenance.original.engagementRate,
          finalName: provenance.final.name,
          finalFollowerCount: provenance.final.followerCount,
          finalEngagementRate: provenance.final.engagementRate,
          source: provenance.source,
          overrideReason: fetchFailed
            ? `Entered by hand after the fetch failed: ${pitch.metricsFailureCode}.`
            : 'Threads recent views entered by hand.',
          performedByUserId: userId as string,
          reviewerUserId: userId as string,
        },
      });

      return next;
    });

    return res.status(200).json({ message: 'Creator numbers updated.', pitch: updated });
  } catch (error) {
    console.error('Error updating platform creator metrics:', error);
    return res.status(500).json({ message: 'Failed to update creator numbers' });
  }
};

// Valid outreach status values
const VALID_OUTREACH_STATUSES = [
  'OUTREACHED',
  'DISCUSSING',
  'CONFIRMED',
  'REJECTED',
  'INTERESTED',
  'FOLLOWED_UP',
  'UNRESPONSIVE',
] as const;

type OutreachStatusType = (typeof VALID_OUTREACH_STATUSES)[number];

// Update outreach status for a pitch (admin internal tracking)
// PATCH /api/pitch/v3/:pitchId/outreach-status
export const updateOutreachStatus = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const { outreachStatus } = req.body;
  const adminId = req.userId;

  try {
    // Validate required fields
    if (!pitchId) {
      return res.status(400).json({ message: 'pitchId is required' });
    }

    if (!outreachStatus) {
      return res.status(400).json({ message: 'outreachStatus is required' });
    }

    // Validate outreach status is a valid enum value
    if (!VALID_OUTREACH_STATUSES.includes(outreachStatus as OutreachStatusType)) {
      return res.status(400).json({
        message: `Invalid outreach status. Valid values: ${VALID_OUTREACH_STATUSES.join(', ')}`,
      });
    }

    // Verify the user is an admin (not a client)
    const adminUser = await prisma.user.findUnique({
      where: { id: adminId },
      select: { role: true, name: true },
    });

    if (!adminUser || (adminUser.role !== 'admin' && adminUser.role !== 'superadmin')) {
      return res.status(403).json({ message: 'Only admins can update outreach status' });
    }

    // Find the pitch
    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
      include: {
        user: { select: { name: true } },
        campaign: { select: { id: true, name: true } },
      },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    // Update pitch outreach status with audit trail
    const updatedPitch = await prisma.$transaction(async (tx) => {
      const updated = await tx.pitch.update({
        where: { id: pitchId },
        data: {
          outreachStatus: outreachStatus as OutreachStatusType,
          outreachUpdatedAt: new Date(),
          outreachUpdatedBy: adminId,
        },
        include: {
          user: { select: { id: true, name: true } },
        },
      });

      // Log to campaign activity
      await tx.campaignLog.create({
        data: {
          campaignId: pitch.campaign.id,
          message: `Outreach status for ${pitch.user.name} updated to ${outreachStatus} by ${adminUser.name}`,
          adminId,
        },
      });

      return updated;
    });

    console.log(`Outreach status updated: Pitch ${pitchId} -> ${outreachStatus} by admin ${adminId}`);

    // Emit socket event for real-time updates

    if (getIo()) {
      getIo().to(pitch.campaign.id).emit('v3:pitch:outreach-updated', {
        pitchId: updatedPitch.id,
        campaignId: pitch.campaign.id,
        outreachStatus: updatedPitch.outreachStatus,
        outreachUpdatedAt: updatedPitch.outreachUpdatedAt,
        outreachUpdatedBy: updatedPitch.outreachUpdatedBy,
        updatedAt: new Date().toISOString(),
      });
    }

    return res.status(200).json({
      message: 'Outreach status updated successfully',
      data: {
        pitchId: updatedPitch.id,
        outreachStatus: updatedPitch.outreachStatus,
        outreachUpdatedAt: updatedPitch.outreachUpdatedAt,
        outreachUpdatedBy: updatedPitch.outreachUpdatedBy,
      },
    });
  } catch (error) {
    console.error('Error updating outreach status:', error);
    return res.status(500).json({ message: 'Failed to update outreach status' });
  }
};

// Creator accepts an invited campaign – tracks acceptor and sets isInvited to false
export const acceptInviteByCreator = async (req: Request, res: Response) => {
  const { pitchId } = req.params;
  const userId = req.userId;

  try {
    const pitch = await prisma.pitch.findUnique({
      where: { id: pitchId },
    });

    if (!pitch) {
      return res.status(404).json({ message: 'Pitch not found' });
    }

    if (pitch.userId !== userId) {
      return res.status(403).json({ message: 'Unauthorized' });
    }

    if (!pitch.isInvited) {
      return res.status(400).json({ message: 'Pitch is not an invitation' });
    }

    const updatedPitch = await prisma.pitch.update({
      where: { id: pitchId },
      data: {
        isInvited: false,
        acceptedInviteByCreatorId: userId,
      },
    });

    return res.status(200).json({
      message: 'Invite accepted successfully',
      data: {
        pitchId: updatedPitch.id,
        isInvited: updatedPitch.isInvited,
        acceptedInviteByCreatorId: updatedPitch.acceptedInviteByCreatorId,
      },
    });
  } catch (error) {
    console.error('Error accepting invite by creator:', error);
    return res.status(500).json({ message: 'Failed to accept invite' });
  }
};

import { Request, Response } from 'express';
import { FeedbackStatus, PrismaClient, SubmissionStatus } from '@prisma/client';
import {
  createV4SubmissionsForCreator,
  getV4Submissions,
  getV4CampaignOverview,
  updatePostingLink,
  addPostingLinkToPostedSubmission,
  submitV4Content,
  V4_ACTIVE_VIDEO_VERSIONS_LIMIT,
} from '../service/submissionV4Service';
import {
  V4SubmissionCreateData,
  PostingLinkUpdate,
  PostingLinkAdd,
  V4ContentSubmission,
} from '../types/submissionV4Types';
import { PostingLinkError, normalizePostingLinks, joinPostingLinksToContent } from '../utils/postingLinkValidation';
import {
  getNextStatusAfterAdminAction,
  getNextStatusAfterClientAction,
  getStatusAfterForwardingClientFeedback,
} from '../utils/v4StatusUtils';
import { checkAndCompleteV4Campaign } from '../service/submissionV4CompletionService';
import { logChange } from '@services/campaignServices';
import { fetchCommentsForVideo, editCommentRecord, softDeleteCommentRecord } from '../service/submissionCommentService';

import { saveNotification } from './notificationController';
import { sendExpoPushToUser } from '../helper/expoPush';
import { notificationApproveDraft, notificationDraft } from '@helper/notification';
import { saveCaptionToHistory } from '../utils/captionHistoryUtils';
import { extractAndStoreSubmissionUrls } from '@services/submissionUrlService';
import { emitPostingLinkApproved } from '@utils/postingLinkEvents';
import { scheduleInitialInsightFetch } from '@services/insightFetchService';
import { checkShouldShowNPS } from '@services/npsFeedbackService';
import { queueMissingThumbnails } from '@services/submissionThumbnailService';
import { selectCurrentAgreementSubmission, selectAgreementSubmissions } from '@utils/submissionAgreement';
import { validateAnnotationPayload } from '@utils/annotationValidation';
import { getIo } from '../config/socket';
import { getEffectiveCampaignOrigin } from '@utils/campaignFlow';
import { awardXp, onAgreementApproved } from '@/src/modules/gamification';
import { prisma } from '@/src/prisma/prisma';

// Campaign relations required by getEffectiveCampaignOrigin (@utils/campaignFlow).
// Queries whose campaign object feeds that helper must load these, otherwise the
// helper silently falls back to the raw campaign origin.
const campaignFlowInclude = {
  campaignAdmin: {
    include: {
      admin: {
        include: {
          user: { select: { role: true } },
          role: true,
        },
      },
    },
  },
} as const;

/**
 * Extract URLs and schedule initial insight fetch for a submission (non-blocking background task)
 *
 * @param submissionId - Submission ID
 * @param content - Content that may contain URLs (e.g., posting link, caption)
 */
export function scheduleUrlExtractionAndFetch(submissionId: string, content: string | undefined): void {
  if (!content) {
    return; // No content to extract
  }

  // Run async without blocking the response
  setImmediate(async () => {
    try {
      const submission = await prisma.submission.findUnique({
        where: { id: submissionId },
        select: { campaignId: true },
      });

      if (!submission) {
        console.warn(`⚠️  Submission ${submissionId} not found for URL extraction`);
        return;
      }

      // Extract and store URLs
      console.log(`🔗 Extracting URLs for submission ${submissionId}...`);
      await extractAndStoreSubmissionUrls(submissionId, content);

      // Schedule initial insight fetch (2 hours delay)
      console.log(`⏰ Scheduling initial insight fetch for campaign ${submission.campaignId}...`);
      await scheduleInitialInsightFetch(submission.campaignId, submissionId);
    } catch (error: any) {
      console.error(`❌ Error extracting URLs/scheduling fetch for submission ${submissionId}:`, error.message);
      // Don't throw - this is background work
    }
  });
}

/**
 * Update submission status based on individual content statuses
 * For photo and raw footage submissions, if any content needs revision,
 * the submission should allow creator to re-upload
 */
const updateSubmissionStatusBasedOnContent = async (submissionId: string) => {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      submissionType: true,
      campaign: { include: campaignFlowInclude },
      photos: true,
      rawFootages: true,
      video: true,
    },
  });

  if (!submission) return;

  // Only update status for photo and raw footage submissions
  const isPhotoSubmission = submission.submissionType.type === 'PHOTO';
  const isRawFootageSubmission = submission.submissionType.type === 'RAW_FOOTAGE';

  if (!isPhotoSubmission && !isRawFootageSubmission) return;
  if (submission.status === 'APPROVE_LINK' || submission.status === 'POSTED') return;

  let hasRevisionRequested = false;
  let hasApproved = false;
  let hasClientFeedback = false;
  let hasSentToClient = false;
  let allProcessed = true;

  // Check photo statuses
  if (isPhotoSubmission && submission.photos?.length > 0) {
    submission.photos.forEach((photo) => {
      if (['REVISION_REQUESTED', 'REJECTED'].includes(photo.status)) {
        hasRevisionRequested = true;
      } else if (photo.status === 'APPROVED') {
        hasApproved = true;
      } else if (photo.status === 'SENT_TO_CLIENT') {
        hasSentToClient = true;
      } else if (photo.status === 'CLIENT_FEEDBACK') {
        hasClientFeedback = true;
      } else if (['PENDING', 'PENDING_REVIEW'].includes(photo.status)) {
        allProcessed = false;
      }
    });
  }

  // Check raw footage statuses
  if (isRawFootageSubmission && submission.rawFootages?.length > 0) {
    submission.rawFootages.forEach((rawFootage) => {
      if (['REVISION_REQUESTED', 'REJECTED'].includes(rawFootage.status)) {
        hasRevisionRequested = true;
      } else if (rawFootage.status === 'APPROVED') {
        hasApproved = true;
      } else if (rawFootage.status === 'SENT_TO_CLIENT') {
        hasSentToClient = true;
      } else if (rawFootage.status === 'CLIENT_FEEDBACK') {
        hasClientFeedback = true;
      } else if (['PENDING', 'PENDING_REVIEW'].includes(rawFootage.status)) {
        allProcessed = false;
      }
    });
  }

  // Determine new submission status
  let newSubmissionStatus = submission.status;

  if (hasRevisionRequested && !hasClientFeedback) {
    // If any content needs revision AND no content has client feedback, allow creator to re-upload
    newSubmissionStatus = 'CHANGES_REQUIRED';
  } else if (hasClientFeedback && allProcessed) {
    // If any content has client feedback, admin needs to forward it
    newSubmissionStatus = 'CLIENT_FEEDBACK';
  } else if ((hasApproved || hasSentToClient) && allProcessed) {
    // Check what the final status should be based on content statuses
    const isClientCampaign = getEffectiveCampaignOrigin(submission.campaign) === 'CLIENT';

    if (isClientCampaign) {
      // For client campaigns
      const allContentApproved = isPhotoSubmission
        ? submission.photos?.every((p) => p.status === 'APPROVED')
        : submission.rawFootages?.every((r) => r.status === 'APPROVED');

      const allContentSentToClient = isPhotoSubmission
        ? submission.photos?.every((p) => p.status === 'SENT_TO_CLIENT')
        : submission.rawFootages?.every((r) => r.status === 'SENT_TO_CLIENT');

      if (allContentApproved) {
        // All content is fully approved by client - final approval state
        newSubmissionStatus = 'CLIENT_APPROVED';
      } else if (allContentSentToClient) {
        // All content has been sent to client for review
        newSubmissionStatus = 'SENT_TO_CLIENT';
      } else {
        // Mixed statuses - check what the majority status should be
        const hasAnyApproved = isPhotoSubmission
          ? submission.photos?.some((p) => p.status === 'APPROVED')
          : submission.rawFootages?.some((r) => r.status === 'APPROVED');

        const hasAnySentToClient = isPhotoSubmission
          ? submission.photos?.some((p) => p.status === 'SENT_TO_CLIENT')
          : submission.rawFootages?.some((r) => r.status === 'SENT_TO_CLIENT');

        if (hasAnySentToClient && !hasAnyApproved) {
          // All content is either sent to client or in review - keep as sent to client
          newSubmissionStatus = 'SENT_TO_CLIENT';
        } else if (hasAnyApproved && !hasAnySentToClient) {
          // Some content approved by client but not all - this shouldn't happen but handle gracefully
          newSubmissionStatus = 'SENT_TO_CLIENT';
        } else {
          // Mixed approved and sent to client - still waiting for all to be approved
          newSubmissionStatus = 'SENT_TO_CLIENT';
        }
      }
    } else {
      // For regular campaigns, mark as approved when all content is approved
      const allContentApproved = isPhotoSubmission
        ? submission.photos?.every((p) => p.status === 'APPROVED')
        : submission.rawFootages?.every((r) => r.status === 'APPROVED');

      if (allContentApproved) {
        newSubmissionStatus = 'APPROVED';
      }
    }
  } else if (allProcessed && !hasRevisionRequested && !hasApproved && !hasSentToClient) {
    // If all processed but none approved or rejected, keep in review
    newSubmissionStatus = 'PENDING_REVIEW';
  }

  // Update submission status if it changed
  if (newSubmissionStatus !== submission.status) {
    const isFinalApproval = newSubmissionStatus === 'APPROVED' || newSubmissionStatus === 'CLIENT_APPROVED';
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: newSubmissionStatus as any,
        approvedAt: isFinalApproval ? new Date() : undefined,
      },
    });

    console.log(`📝 Updated submission ${submissionId} status from ${submission.status} to ${newSubmissionStatus}`);
  }
};

// const prisma = new PrismaClient();

/**
 * Create V4 submissions when creator is approved
 * POST /api/submissions/v4/create
 */
export const createV4Submissions = async (req: Request, res: Response) => {
  const { campaignId, userId, ugcVideos, rawFootage, photos } = req.body as V4SubmissionCreateData;

  try {
    // Validate required fields
    if (!campaignId || !userId || ugcVideos === undefined) {
      return res.status(400).json({
        message: 'Missing required fields: campaignId, userId, ugcVideos',
      });
    }

    // Verify this is a v4 campaign
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
    });

    if (!campaign) {
      return res.status(404).json({ message: 'Campaign not found' });
    }

    if (campaign.submissionVersion !== 'v4') {
      return res.status(400).json({
        message: 'This endpoint is only for v4 campaigns',
      });
    }

    // Check if submissions already exist for this creator
    const existingSubmissions = await prisma.submission.findFirst({
      where: {
        campaignId,
        userId,
        submissionVersion: 'v4',
      },
    });

    if (existingSubmissions) {
      return res.status(409).json({
        message: 'V4 submissions already exist for this creator',
      });
    }

    // Create the submissions
    const result = await createV4SubmissionsForCreator({
      campaignId,
      userId,
      ugcVideos: ugcVideos || 0,
      rawFootage: rawFootage || 0,
      photos: photos || false,
    });

    // Get the created submissions with full data
    const submissions = await getV4Submissions(campaignId, userId);

    // Emit socket event for real-time updates

    if (getIo()) {
      getIo().to(campaignId).emit('v4:submissions:created', {
        campaignId,
        userId,
        count: result.count,
        submissions,
        createdAt: new Date().toISOString(),
      });
    }

    console.log(`✅ Created ${result.count} v4 submissions for creator ${userId} in campaign ${campaignId}`);

    res.status(201).json({
      message: 'V4 submissions created successfully',
      count: result.count,
      submissions,
    });
  } catch (error) {
    console.error('Error creating v4 submissions:', error);
    res.status(500).json({
      message: 'Failed to create v4 submissions',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get V4 submissions for a campaign
 * GET /api/submissions/v4/submissions?campaignId=xxx&userId=xxx
 */
export const getV4SubmissionsController = async (req: Request, res: Response) => {
  const { campaignId, userId } = req.query;

  try {
    if (!campaignId) {
      return res.status(400).json({ message: 'campaignId is required' });
    }

    const submissions = await getV4Submissions(campaignId as string, userId as string | undefined);
    queueMissingThumbnails(submissions);

    // Group submissions by type for easier frontend consumption. `agreements` holds one
    // entry per agreement round (oldest first); `agreement` stays the single most-relevant
    // one for older consumers.
    const groupedSubmissions = {
      agreement: selectCurrentAgreementSubmission(submissions),
      agreements: selectAgreementSubmissions(submissions),
      videos: submissions.filter((s) => s.submissionType.type === 'VIDEO'),
      photos: submissions.filter((s) => s.submissionType.type === 'PHOTO'),
      rawFootage: submissions.filter((s) => s.submissionType.type === 'RAW_FOOTAGE'),
    };

    res.status(200).json({
      submissions,
      grouped: groupedSubmissions,
      total: submissions.length,
    });
  } catch (error) {
    console.error('Error getting v4 submissions:', error);
    res.status(500).json({
      message: 'Failed to get v4 submissions',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Lean submissions list for the admin creator-submissions UI
 * GET /api/submissions/v4/campaign-overview?campaignId=
 */
export const getV4CampaignOverviewController = async (req: Request, res: Response) => {
  const { campaignId } = req.query;

  try {
    if (!campaignId) {
      return res.status(400).json({ message: 'campaignId is required' });
    }

    const submissions = await getV4CampaignOverview(campaignId as string);
    queueMissingThumbnails(submissions);

    res.status(200).json({ submissions });
  } catch (error) {
    console.error('Error getting v4 campaign overview:', error);
    res.status(500).json({
      message: 'Failed to get v4 campaign overview',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Submit content for a V4 submission
 * POST /api/submissions/v4/submit-content
 */
export const submitV4ContentController = async (req: Request, res: Response) => {
  const { submissionId, videoUrls, photoUrls, rawFootageUrls, caption } = req.body as V4ContentSubmission;

  try {
    if (!submissionId) {
      return res.status(400).json({ message: 'submissionId is required' });
    }

    const result = await submitV4Content(submissionId, {
      videoUrls,
      photoUrls,
      rawFootageUrls,
      caption,
    });

    // Emit socket event for real-time updates

    if (getIo()) {
      // Get campaign ID for socket room
      const submission = await prisma.submission.findUnique({
        where: { id: submissionId },
        select: { campaign: { select: { id: true } } },
      });

      if (submission) {
        getIo()
          .to(submission.campaign.id)
          .emit('v4:content:submitted', {
            submissionId,
            campaignId: submission.campaign.id,
            hasVideo: videoUrls && videoUrls.length > 0,
            hasPhotos: photoUrls && photoUrls.length > 0,
            hasRawFootage: rawFootageUrls && rawFootageUrls.length > 0,
            submittedAt: new Date().toISOString(),
          });
      }
    }

    console.log(`📤 Content submitted for v4 submission ${submissionId}`);

    // Schedule URL extraction and initial insight fetch (non-blocking)
    scheduleUrlExtractionAndFetch(submissionId, caption);

    res.status(200).json({
      message: 'Content submitted successfully',
      submission: result,
    });
  } catch (error) {
    console.error('Error submitting v4 content:', error);
    res.status(500).json({
      message: 'Failed to submit content',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Approve/Reject V4 submission content
 * POST /api/submissions/v4/approve
 */
export const approveV4Submission = async (req: Request, res: Response) => {
  // direct: approve outright, skipping client review on client campaigns (admin "Approve")
  const { submissionId, action, feedback, reasons, caption, videoId, direct } = req.body;
  const currentUserId = req.userId;

  if (!currentUserId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    if (!submissionId || !action) {
      return res.status(400).json({
        message: 'submissionId and action are required',
      });
    }

    if (!['approve', 'reject', 'request_revision'].includes(action)) {
      return res.status(400).json({
        message: 'action must be approve, reject, or request_revision',
      });
    }

    // Get submission with content and campaign info
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: {
          select: {
            name: true,
          },
        },
        campaign: { include: campaignFlowInclude },
        video: true,
        photos: true,
        rawFootages: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Determine effective campaign type for status flow (V4 campaigns with client managers use CLIENT flow)
    const effectiveCampaignOrigin = getEffectiveCampaignOrigin(submission.campaign);

    // Use status utilities to determine next status
    const { submissionStatus: baseStatus, videoStatus: baseContentStatus } = getNextStatusAfterAdminAction(
      action as any,
      effectiveCampaignOrigin as any,
    );

    // For VIDEO submissions admin approve always goes to APPROVED directly; other types do
    // too when the admin explicitly approves (direct), instead of going to the client
    const isVideoDirectApprove =
      action === 'approve' && (submission.submissionType.type === 'VIDEO' || direct === true);
    const newStatus = isVideoDirectApprove ? 'APPROVED' : baseStatus;
    const contentStatus = isVideoDirectApprove ? 'APPROVED' : baseContentStatus;

    // Save current caption to history before updating (if caption is being changed)
    if (caption !== undefined) {
      await saveCaptionToHistory(submissionId, caption, currentUserId!, 'admin');
    }

    // Update submission and individual content items
    const updates = [];

    // Update submission status and caption if provided
    const updateData: any = {
      status: newStatus as any,
      updatedAt: new Date(),
    };

    // Update caption if provided (only for admin actions)
    if (caption !== undefined) {
      updateData.caption = caption || null;
    }

    if (newStatus === 'APPROVED' || newStatus === 'CLIENT_APPROVED') {
      updateData.approvedAt = new Date();
    }

    if (updateData.approvedAt && submission.submissionType.type !== 'AGREEMENT_FORM') {
      void awardXp({
        userId: submission.userId,
        actionCode: 'submission_approved',
        sourceId: submissionId,
        metadata: { submissionId, campaignId: submission.campaignId, type: submission.submissionType.type },
      });
    }

    if (newStatus === 'APPROVED' && submission.submissionType.type === 'AGREEMENT_FORM') {
      onAgreementApproved({ userId: submission.userId, campaignId: submission.campaignId });
    }

    updates.push(
      prisma.submission.update({
        where: { id: submissionId },
        data: updateData,
      }),
    );

    // contentStatus already determined above based on campaign origin

    // Update only the latest video (not all video versions) to avoid resurrecting old archived videos
    if (submission.video && submission.video.length > 0) {
      const latestVideo =
        (videoId ? submission.video.find((v: any) => v.id === videoId) : null) ||
        [...submission.video].sort(
          (a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )[0];

      if (latestVideo) {
        updates.push(
          prisma.video.update({
            where: { id: latestVideo.id },
            data: {
              status: contentStatus as any,
              feedback: feedback,
              reasons: reasons || [],
              adminId: currentUserId,
              feedbackAt: new Date(),
            },
          }),
        );
      }
    }

    // Update photos
    if (submission.photos && submission.photos.length > 0) {
      console.log('🖼️ V4 Approve - Before photo status update:', {
        submissionId,
        action,
        currentPhotoCount: submission.photos.length,
        photoIds: submission.photos.map((p) => p.id),
        newContentStatus: contentStatus,
      });

      updates.push(
        prisma.photo.updateMany({
          where: { submissionId },
          data: {
            status: contentStatus as any,
            feedback: feedback,
            reasons: reasons || [],
            adminId: currentUserId,
            feedbackAt: new Date(),
          },
        }),
      );

      console.log('🔄 V4 Approve - Photo status update queued for transaction');
    }

    // Update raw footage
    if (submission.rawFootages && submission.rawFootages.length > 0) {
      updates.push(
        prisma.rawFootage.updateMany({
          where: { submissionId },
          data: {
            status: contentStatus as any,
            feedback: feedback,
            reasons: reasons || [],
            adminId: currentUserId,
            feedbackAt: new Date(),
          },
        }),
      );
    }

    // Always add feedback record to maintain consistent display
    // Determine feedback type based on action and campaign origin
    let feedbackType: 'REQUEST' | 'COMMENT' = 'COMMENT';

    if (action === 'request_revision' || action === 'reject') {
      // Admin requesting changes = REQUEST type
      feedbackType = 'REQUEST';
    } else if (action === 'approve' && effectiveCampaignOrigin === 'CLIENT') {
      // Send to Client = COMMENT type
      feedbackType = 'COMMENT';
    }
    // For video submissions, scope feedback to the reviewed video (admin sends videoId or we use first video)
    const feedbackVideoId =
      videoId || (submission.video && submission.video.length > 0 ? submission.video[0].id : null);

    updates.push(
      prisma.feedback.create({
        data: {
          content: feedback || '',
          reasons: reasons || [],
          submissionId,
          adminId: currentUserId,
          type: feedbackType,
          videoId: feedbackVideoId || undefined,
          sentToCreator: action !== 'approve', // Set to true for reject and request_revision
        },
      }),
    );

    // Execute all updates
    await prisma.$transaction(updates);

    console.log('✅ V4 Approve - Transaction completed, checking photo count...');

    // Verify photos after transaction
    const updatedSubmission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: { photos: true },
    });

    console.log('🔍 V4 Approve - After transaction photo count:', {
      submissionId,
      action,
      photoCountAfterTransaction: updatedSubmission?.photos?.length || 0,
      photoIdsAfterTransaction: updatedSubmission?.photos?.map((p) => p.id) || [],
    });

    // Emit socket event for real-time updates

    if (getIo()) {
      // getIo()
      //   .to(clients.get(currentUserId))
      //   .emit('notification', notificationApproveDraft(submission.campaign.name, 'Video'));

      getIo().to(submission.campaign.id).emit('v4:submission:updated', {
        submissionId,
        userId: currentUserId,
        campaignId: submission.campaign.id,
        newStatus,
        action,
        updatedAt: new Date().toISOString(),
      });
    }

    // Note: Content submissions are created when agreements are approved in the main submission workflow
    // This controller only handles the actual content submissions (VIDEO, PHOTO, RAW_FOOTAGE)

    const actionMessage =
      effectiveCampaignOrigin === 'CLIENT' && action === 'approve' && submission.submissionType.type !== 'VIDEO'
        ? 'approved and sent to client for review'
        : `${action}d successfully`;

    if (effectiveCampaignOrigin === 'CLIENT' && action === 'approve' && submission.submissionType.type !== 'VIDEO') {
      const clientUsers = submission.campaign.campaignAdmin.filter((ca) => ca.admin.user.role === 'client');

      for (const clientUser of clientUsers) {
        const { title, message } = notificationDraft(submission.campaign.name, 'Admin', submission.user.name as string);
        const clientUserId = clientUser.admin.userId;

        const notification = saveNotification({
          userId: clientUserId,
          message: message,
          title: title,
          entity: 'Draft',
          entityId: submission.campaign.id,
        });

        if (clientUserId) {
          getIo().to(clientUserId).emit('notification', notification);
        }
      }
    } else if (action === 'request_revision' || action === 'rejected') {
      const creatorId = submission.userId;
      const contentType = submission.submissionType.type;

      let content = '';

      if (contentType === 'VIDEO') {
        content = 'Video';
      } else if (contentType === 'RAW_FOOTAGE') {
        content = 'Raw Footage';
      } else if (contentType === 'PHOTO') {
        content = 'Photo';
      } else if (contentType === 'POSTING') {
        content = 'Posting Link';
      }

      const notification = await saveNotification({
        userId: creatorId,
        title: `📝 Changes Required`,
        message: `The client left notes on your ${submission.campaign.name} ${content} draft. Take a look`,
        entity: 'Draft',
        entityId: submission.campaign.id,
        submissionId,
      });

      if (getIo() && creatorId) {
        getIo().to(creatorId).emit('notification', notification);
      }
    }

    console.log(`✅ V4 submission ${submissionId} ${actionMessage} by admin ${currentUserId}`);

    // Create campaign log for admin/superadmin action
    const admin = await prisma.user.findUnique({
      where: { id: currentUserId },
    });

    let logMessage = '';
    if (action === 'approve') {
      logMessage = `Draft approved by admin "${admin?.name || 'Unknown'}" from Creator "${submission.user?.name || 'Unknown'}"`;
    } else if (action === 'request_revision') {
      logMessage = `Changes requested on draft by admin "${admin?.name || 'Unknown'}" from Creator "${submission.user?.name || 'Unknown'}"`;
    } else if (action === 'reject') {
      logMessage = `Draft rejected by admin "${admin?.name || 'Unknown'}" from Creator "${submission.user?.name || 'Unknown'}"`;
    }

    if (logMessage) {
      await prisma.campaignLog.create({
        data: {
          message: logMessage,
          adminId: currentUserId!,
          campaignId: submission.campaignId,
        },
      });
    }

    // Check if campaign is now complete and generate invoice if needed
    if (action === 'approve' && (newStatus === 'APPROVED' || newStatus === 'SENT_TO_CLIENT')) {
      try {
        await checkAndCompleteV4Campaign(submissionId, currentUserId);
      } catch (error) {
        console.error('Error checking campaign completion after submission approval by admin:', error);
        // Don't fail the request if completion check fails
      }
    }

    res.status(200).json({
      message: `Submission ${actionMessage}`,
      submissionId,
      newStatus,
    });
  } catch (error) {
    console.error('Error approving v4 submission:', error);
    res.status(500).json({
      message: 'Failed to update submission',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Client approve/reject V4 submission content
 * POST /api/submissions/v4/approve/client
 */
const CLIENT_THREADED_FEEDBACK_PLACEHOLDER = 'Client left detailed feedback via the threaded video comments.';

export const approveV4SubmissionByClient = async (req: Request, res: Response) => {
  const { submissionId, action, feedback, reasons, videoId: bodyVideoId } = req.body;
  const clientId = req.userId;

  if (!clientId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    if (!submissionId || !action) {
      return res.status(400).json({
        message: 'submissionId and action are required',
      });
    }

    if (!['approve', 'request_changes'].includes(action)) {
      return res.status(400).json({
        message: 'action must be approve or request_changes',
      });
    }

    // Get submission with content and campaign info
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        user: {
          select: {
            name: true,
          },
        },
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: {
                    user: {
                      select: {
                        role: true,
                        name: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        video: true,
        photos: true,
        rawFootages: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Verify this campaign has client managers (either CLIENT origin or V4 with client managers)
    const effectiveCampaignOrigin = getEffectiveCampaignOrigin(submission.campaign);
    if (effectiveCampaignOrigin !== 'CLIENT') {
      return res.status(400).json({ message: 'This endpoint is only for campaigns with client approval flow' });
    }

    // Verify client has access to this campaign
    const clientAccess = submission.campaign.campaignAdmin.find(
      (ca) => ca.admin.userId === clientId && ca.admin.user.role === 'client',
    );
    const clientName = clientAccess?.admin?.user?.name || null;

    if (!clientAccess) {
      return res.status(403).json({ message: 'You do not have access to this campaign' });
    }

    const isAlreadyFeedback = submission.status === 'CLIENT_FEEDBACK';

    // Verify submission is in correct status (sent to client)
    if (submission.status !== 'SENT_TO_CLIENT' && !(isAlreadyFeedback && action === 'request_changes')) {
      return res.status(400).json({
        message: `Cannot ${action} submission. Current status: ${submission.status}`,
      });
    }

    // Skip duplicate empty requests (no change in comments)
    let skipDuplicate = false;
    if (action === 'request_changes' && isAlreadyFeedback) {
      const draftsCount = await prisma.submissionComment.count({
        where: {
          submissionId: submissionId,
          videoId: bodyVideoId,
          isClientDraft: true,
          deletedAt: null,
        },
      });

      if (draftsCount === 0 && !feedback && (!reasons || reasons.length === 0)) {
        skipDuplicate = true;
      }
    }

    if (skipDuplicate) {
      return res.status(200).json({
        message: 'No new feedback to process',
        submissionId,
        newStatus: submission.status,
      });
    }

    // Use status utilities to determine next status
    const { submissionStatus: newSubmissionStatus, videoStatus: newContentStatus } = getNextStatusAfterClientAction(
      action as any,
    );

    // Update submission and individual content items
    const updates = [];

    if (action === 'request_changes') {
      updates.push(
        prisma.submissionComment.updateMany({
          where: {
            submissionId: submissionId,
            videoId: bodyVideoId,
            isClientDraft: true,
            deletedAt: null,
          },
          data: { isClientDraft: false },
        }),
      );
    }

    if (newSubmissionStatus === 'CLIENT_APPROVED' && submission.submissionType.type !== 'AGREEMENT_FORM') {
      void awardXp({
        userId: submission.userId,
        actionCode: 'submission_approved',
        sourceId: submissionId,
        metadata: { submissionId, campaignId: submission.campaignId, type: submission.submissionType.type },
      });
    }

    // Update submission status
    updates.push(
      prisma.submission.update({
        where: { id: submissionId },
        data: {
          status: newSubmissionStatus as SubmissionStatus,
          approvedAt: newSubmissionStatus === 'CLIENT_APPROVED' ? new Date() : undefined,
        },
      }),
    );

    let deadline: Date | null = null;

    // Update only the latest video (not all video versions) to avoid resurrecting old archived videos
    if (submission.video && submission.video.length > 0) {
      const latestVideo =
        (bodyVideoId ? submission.video.find((v: any) => v.id === bodyVideoId) : null) ||
        [...submission.video].sort(
          (a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )[0];

      if (latestVideo) {
        deadline = latestVideo.feedbackDeadline || null;

        if (action === 'request_changes' && !deadline) {
          deadline = new Date(Date.now() + 24 * 60 * 60 * 1000);
        }

        updates.push(
          prisma.video.update({
            where: { id: latestVideo.id },
            data: {
              status: newContentStatus as FeedbackStatus,
              feedback: feedback || null,
              reasons: reasons || [],
              feedbackDeadline: deadline,
              feedbackSentByName: clientName,
            },
          }),
        );
      }
    }

    // Update photos
    if (submission.photos && submission.photos.length > 0) {
      updates.push(
        prisma.photo.updateMany({
          where: { submissionId },
          data: {
            status: newContentStatus as FeedbackStatus,
            feedback: feedback || null,
            reasons: reasons || [],
          },
        }),
      );
    }

    // Update raw footages
    if (submission.rawFootages && submission.rawFootages.length > 0) {
      updates.push(
        prisma.rawFootage.updateMany({
          where: { submissionId },
          data: {
            status: newContentStatus as FeedbackStatus,
            feedback: feedback || null,
            reasons: reasons || [],
          },
        }),
      );
    }

    let submissionCommentId: string | null = null;
    const videoIdForFeedback = bodyVideoId || undefined;
    if (action === 'request_changes' && (bodyVideoId || feedback === CLIENT_THREADED_FEEDBACK_PLACEHOLDER)) {
      const videoIdToUse = bodyVideoId || submission.video?.[0]?.id;
      if (videoIdToUse) {
        const latestClientComment = await prisma.submissionComment.findFirst({
          where: {
            submissionId,
            videoId: videoIdToUse,
            userId: clientId,
            parentId: null,
            isClientDraft: false,
            deletedAt: null,
          },
          select: { id: true },
          orderBy: { createdAt: 'desc' },
        });
        if (latestClientComment) submissionCommentId = latestClientComment.id;
      }
    }

    // Always add client feedback record to maintain consistent display
    const feedbackType = action === 'request_changes' ? 'REQUEST' : 'COMMENT';
    const displayContent = submissionCommentId != null ? '' : feedback || '';

    updates.push(
      prisma.feedback.create({
        data: {
          content: displayContent,
          reasons: reasons || [],
          submissionId,
          adminId: clientId,
          sentToCreator: false, // Client feedback needs admin to forward
          type: feedbackType,
          ...(videoIdForFeedback && { videoId: videoIdForFeedback }),
          ...(submissionCommentId && { submissionCommentId }),
        },
      }),
    );

    // Execute all updates
    await prisma.$transaction(updates);

    // Emit socket event for real-time updates

    if (getIo()) {
      getIo()
        .to(submission.campaign.id)
        .emit('v4:submission:updated', {
          submissionId,
          userId: clientId,
          campaignId: submission.campaign.id,
          newStatus: newSubmissionStatus,
          action,
          byClient: true,
          updatedAt: new Date().toISOString(),
          feedbackDeadline: deadline?.toISOString() || null,
          feedbackSentByName: clientName,
        });
    }

    // Notifications for admins
    const adminUsers = submission.campaign.campaignAdmin.filter((ca) => ca.admin.user.role === 'admin');
    const creatorName = submission.user?.name;

    let title = '';
    let message = '';

    if (action === 'approve' && newSubmissionStatus === 'CLIENT_APPROVED') {
      title = '✅ Draft Approved';
      message = `A draft for ${submission.campaign.name} has been approved for ${creatorName}`;
    } else if (action === 'request_changes') {
      title = '📝 Feedback ready';
      message = `Check client notes for ${submission.campaign.name} for ${creatorName}`;
    }

    for (const adminUser of adminUsers) {
      const adminUserId = adminUser.admin.userId;
      const notification = await saveNotification({
        userId: adminUserId,
        title: title,
        message: message,
        entity: 'Draft',
        entityId: submission.campaign.id,
      });

      if (adminUserId) {
        getIo().to(adminUserId).emit('notification', notification);
      }
    }

    // Notify the creator when their draft is approved by the client (in-app + push)
    if (action === 'approve' && newSubmissionStatus === 'CLIENT_APPROVED' && submission.userId) {
      const creatorNotification = await saveNotification({
        userId: submission.userId,
        title: '🙌 Draft Approved',
        message: `The client approved your ${submission.campaign.name} draft - nice work!`,
        entity: 'Draft',
        entityId: submission.campaign.id,
      });

      if (getIo() && submission.userId) {
        getIo().to(submission.userId).emit('notification', creatorNotification);
      }
    }

    console.log(`✅ V4 submission ${submissionId} ${action}d by client ${clientId}`);

    // Create campaign log for client action
    const client = await prisma.user.findUnique({
      where: { id: clientId },
    });

    const logMessage =
      action === 'approve'
        ? `Draft approved by client "${client?.name || 'Unknown'}" from Creator "${submission.user?.name || 'Unknown'}"`
        : `Changes requested on draft by client "${client?.name || 'Unknown'}" from Creator "${submission.user?.name || 'Unknown'}"`;

    await prisma.campaignLog.create({
      data: {
        message: logMessage,
        adminId: clientId,
        campaignId: submission.campaignId,
      },
    });

    // Check if campaign is now complete and generate invoice if needed
    if (action === 'approve' && newSubmissionStatus === 'CLIENT_APPROVED') {
      try {
        await checkAndCompleteV4Campaign(submissionId, clientId);
      } catch (error) {
        console.error('Error checking campaign completion after client approval:', error);
        // Don't fail the request if completion check fails
      }
    }

    // Check if NPS feedback should be shown (only for VIDEO submissions)
    let showNPS = false;
    if (submission.submissionType.type === 'VIDEO') {
      try {
        showNPS = await checkShouldShowNPS(clientId);
      } catch (error) {
        console.error('Error checking NPS trigger:', error);
      }
    }

    res.status(200).json({
      message: `Submission ${action}d by client successfully`,
      submissionId,
      newStatus: newSubmissionStatus,
      ...(showNPS && { showNPS: true }),
      feedbackDeadline: deadline?.toISOString() || null,
      feedbackSentByName: clientName,
    });
  } catch (error) {
    console.error('Error processing client v4 submission:', error);
    res.status(500).json({
      message: 'Failed to process client decision',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Admin forward client feedback to creator
 * POST /api/submissions/v4/forward-client-feedback
 */
export const forwardClientFeedbackV4 = async (req: Request, res: Response) => {
  const { submissionId, adminFeedback } = req.body;
  const adminId = req.userId;

  if (!adminId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    if (!submissionId) {
      return res.status(400).json({ message: 'submissionId is required' });
    }

    // Get submission with client feedback
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: true,
        video: true,
        photos: true,
        rawFootages: true,
        feedback: {
          where: { type: 'COMMENT' }, // Using existing enum, would filter by clientId in practice
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Verify submission has client feedback to forward
    if (submission.status !== 'CLIENT_FEEDBACK') {
      return res.status(400).json({
        message: `Cannot forward feedback. Current status: ${submission.status}`,
      });
    }

    // Use status utilities to determine next status
    const { submissionStatus: newSubmissionStatus, videoStatus: contentStatus } =
      getStatusAfterForwardingClientFeedback();

    // Update submission and content to changes required
    const updates = [];

    // Update submission status to changes required
    updates.push(
      prisma.submission.update({
        where: { id: submissionId },
        data: {
          status: newSubmissionStatus,
          updatedAt: new Date(),
        },
      }),
    );

    if (submission.video && submission.video.length > 0) {
      // Only update the latest video (most recently created), not all video versions
      const latestVideo = [...submission.video].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )[0];

      if (latestVideo) {
        // Preserve CLIENT_FEEDBACK if video was previously sent to client (so it stays visible to them);
        // otherwise set to REVISION_REQUESTED (video was never sent to client)
        const clientSeenStatuses = ['SENT_TO_CLIENT', 'CLIENT_FEEDBACK', 'APPROVED'];
        const wasSeenByClient = clientSeenStatuses.includes(latestVideo.status);

        updates.push(
          prisma.video.update({
            where: { id: latestVideo.id },
            data: {
              status: wasSeenByClient ? 'CLIENT_FEEDBACK' : (contentStatus as any),
              adminId: adminId,
              feedbackAt: new Date(),
            },
          }),
        );
      }
    }

    if (submission.photos && submission.photos.length > 0) {
      updates.push(
        prisma.photo.updateMany({
          where: { submissionId },
          data: {
            status: contentStatus as any,
            adminId: adminId,
            feedbackAt: new Date(),
          },
        }),
      );
    }

    if (submission.rawFootages && submission.rawFootages.length > 0) {
      updates.push(
        prisma.rawFootage.updateMany({
          where: { submissionId },
          data: {
            status: contentStatus as any,
            adminId: adminId,
            feedbackAt: new Date(),
          },
        }),
      );
    }

    // Update original client feedback to be visible to creator
    if (submission.feedback && submission.feedback.length > 0) {
      const latestClientFeedback = submission.feedback[0]; // Most recent feedback
      updates.push(
        prisma.feedback.update({
          where: { id: latestClientFeedback.id },
          data: {
            sentToCreator: true, // Mark client feedback as sent to creator
          },
        }),
      );
    }

    // Add admin's forwarding feedback if provided
    if (adminFeedback) {
      updates.push(
        prisma.feedback.create({
          data: {
            content: adminFeedback,
            type: 'COMMENT', // Admin forwarding client feedback = COMMENT type
            adminId: adminId,
            submissionId,
            sentToCreator: true, // Admin forwarded feedback is sent to creator
          },
        }),
      );
    }

    // Execute all updates
    await prisma.$transaction(updates);

    console.log(`✅ V4 submission ${submissionId} client feedback forwarded by admin ${adminId}`);

    res.status(200).json({
      message: 'Client feedback forwarded to creator successfully',
      submissionId,
      newStatus: 'CHANGES_REQUIRED',
    });
  } catch (error) {
    console.error('Error forwarding client feedback v4:', error);
    res.status(500).json({
      message: 'Failed to forward client feedback',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Update posting link for approved V4 submission
 * PUT /api/submissions/v4/posting-link
 */
export const updatePostingLinkController = async (req: Request, res: Response) => {
  const { submissionId, postingLinks } = req.body as PostingLinkUpdate;
  const currentUserId = req.userId;

  try {
    if (!submissionId || !postingLinks) {
      return res.status(400).json({
        message: 'submissionId and postingLinks are required',
      });
    }

    let normalizedLinks: string[];
    try {
      normalizedLinks = normalizePostingLinks(postingLinks);
    } catch (validationError) {
      return res.status(400).json({
        message: validationError instanceof Error ? validationError.message : 'Invalid posting links',
      });
    }

    const result = await updatePostingLink(submissionId, normalizedLinks, currentUserId);

    console.log(`🔗 Posting link(s) updated for v4 submission ${submissionId}`);

    // Schedule URL extraction and initial insight fetch (non-blocking)
    scheduleUrlExtractionAndFetch(submissionId, joinPostingLinksToContent(normalizedLinks));

    res.status(200).json({
      message: 'Posting link updated successfully',
      submission: result,
    });
  } catch (error) {
    console.error('Error updating posting link:', error);

    // Invalid links, UGC campaigns, not approved yet: all fixable by the user
    if (error instanceof PostingLinkError) {
      return res.status(400).json({ message: error.message });
    }

    if (error instanceof Error) {
      if (error.message.includes('not found')) {
        return res.status(404).json({ message: error.message });
      }
      if (error.message.includes('must be approved')) {
        return res.status(400).json({ message: error.message });
      }
      if (error.message.includes('Not a v4')) {
        return res.status(400).json({ message: error.message });
      }
    }

    res.status(500).json({
      message: 'Failed to update posting link',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

export const addPostingLinkToPostedSubmissionController = async (req: Request, res: Response) => {
  const { submissionId, postingLink } = req.body as PostingLinkAdd;
  const adminId = req.userId;

  try {
    if (!adminId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    if (!submissionId || !postingLink) {
      return res.status(400).json({
        message: 'submissionId and postingLink are required',
      });
    }

    const result = await addPostingLinkToPostedSubmission(submissionId, postingLink, adminId);

    console.log(`🔗 Additional posting link added to POSTED v4 submission ${submissionId}`);

    // Schedule URL extraction and initial insight fetch (non-blocking)
    scheduleUrlExtractionAndFetch(submissionId, result.content ?? undefined);
    emitPostingLinkApproved({ submissionId });

    if (getIo()) {
      getIo().to(result.campaignId).emit('v4:posting:updated', {
        submissionId,
        submission: result,
      });
    }

    res.status(200).json({
      message: 'Posting link added successfully',
      submission: result,
    });
  } catch (error) {
    console.error('Error adding posting link to posted submission:', error);

    if (error instanceof PostingLinkError) {
      return res.status(400).json({ message: error.message });
    }

    if (error instanceof Error) {
      if (error.message.includes('not found')) {
        return res.status(404).json({ message: error.message });
      }
      if (
        error.message.includes('Can only add') ||
        error.message.includes('maximum') ||
        error.message.includes('already been added') ||
        error.message.includes('Invalid posting link') ||
        error.message.includes('Not a v4') ||
        error.message.includes('UGC')
      ) {
        return res.status(400).json({ message: error.message });
      }
    }

    res.status(500).json({
      message: 'Failed to add posting link',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Admin approve/reject posting link for V4 submission
 * POST /api/submissions/v4/posting-link/approve
 */
export const approvePostingLinkV4 = async (req: Request, res: Response) => {
  const { submissionId, action, reasons } = req.body;
  const adminId = req.userId;

  if (!adminId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    if (!submissionId || !action) {
      return res.status(400).json({
        message: 'submissionId and action are required',
      });
    }

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({
        message: 'action must be approve or reject',
      });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: {
          select: { campaignType: true },
        },
        user: { select: { name: true } },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Check if campaign type allows posting links
    if (submission.campaign?.campaignType === 'ugc') {
      return res.status(400).json({
        message: 'Posting links are not required for UGC (No posting) campaigns',
      });
    }

    // Check if submission has posting link to approve
    if (!submission.content) {
      return res.status(400).json({
        message: 'No posting link found to approve',
      });
    }

    const reviewablePostingStatuses: SubmissionStatus[] = [
      'APPROVE_LINK',
      'PENDING_REVIEW',
      'SENT_TO_ADMIN',
      'APPROVED',
      'CLIENT_APPROVED',
    ];

    if (!reviewablePostingStatuses.includes(submission.status)) {
      return res.status(400).json({
        message: 'Posting link is not ready for approval',
      });
    }

    // Determine new status and content action
    let newStatus: string;
    let newContent: string | null;
    let newVideos: string[] | undefined;

    switch (action) {
      case 'approve':
        newStatus = 'POSTED';
        newContent = submission.content; // Keep the posting link(s)
        break;
      case 'reject':
        newStatus = 'REJECTED'; // Requires changes
        newContent = null; // Clear the posting link(s)
        newVideos = []; // Clear posting links array too (reject is all-or-nothing)
        break;
      default:
        newStatus = submission.status;
        newContent = submission.content;
    }

    let feedbackType: 'REQUEST' | 'COMMENT' = 'COMMENT';

    if (action === 'reject') {
      feedbackType = 'REQUEST';
    }

    await prisma.feedback.create({
      data: {
        content: '',
        reasons: reasons || [],
        submissionId,
        adminId: adminId,
        type: feedbackType,
        sentToCreator: action !== 'approve', // True for reject
      },
    });

    // Update submission
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        status: newStatus as SubmissionStatus,
        content: newContent,
        ...(newVideos !== undefined && { videos: newVideos }),
        updatedAt: new Date(),
      },
    });

    if (action === 'approve') {
      void awardXp({
        userId: submission.userId,
        actionCode: 'posting_link_approved',
        sourceId: submissionId,
        metadata: { submissionId, campaignId: submission.campaignId },
      });
      emitPostingLinkApproved({ submissionId });
    }

    // Emit socket event for real-time updates

    if (getIo()) {
      // Get campaign ID for socket room
      const submissionWithCampaign = await prisma.submission.findUnique({
        where: { id: submissionId },
        select: { campaign: { select: { id: true } } },
      });

      if (submissionWithCampaign) {
        // Emit submission update event
        getIo()
          .to(submissionWithCampaign.campaign.id)
          .emit('v4:submission:updated', {
            submissionId,
            campaignId: submissionWithCampaign.campaign.id,
            newStatus,
            action: `posting_link_${action}`,
            updatedAt: new Date().toISOString(),
          });

        // Emit campaign update event for analytics consistency with V3
        getIo()
          .to(submissionWithCampaign.campaign.id)
          .emit('v4:campaign:updated', {
            campaignId: submissionWithCampaign.campaign.id,
            action: `posting_link_${action}`,
            submissionId,
            newStatus,
            updatedAt: new Date().toISOString(),
          });
      }
    }

    console.log(`✅ V4 submission ${submissionId} posting link ${action}d by admin ${adminId}`);

    // Logged before the completion check so it sits ahead of the invoice line in the activity log
    const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { name: true } });
    const creatorName = submission.user?.name || 'Creator';
    await logChange(
      `${admin?.name || 'Admin'} ${action === 'approve' ? 'approved' : 'requested changes on'} ${creatorName}'s submission Posting Link`,
      submission.campaignId,
      undefined,
      adminId,
      {
        event: action === 'approve' ? 'posting_link_approved' : 'posting_link_rejected',
        submissionId,
        creatorId: submission.userId,
      },
    );

    // Check if campaign is now complete and generate invoice if needed
    if (action === 'approve' && newStatus === 'POSTED') {
      try {
        await checkAndCompleteV4Campaign(submissionId, adminId);
      } catch (error) {
        console.error('Error checking campaign completion after posting link approval:', error);
        // Don't fail the request if completion check fails
      }
    }

    res.status(200).json({
      message: `Posting link ${action}d successfully`,
      submissionId,
      newStatus,
    });
  } catch (error) {
    console.error('Error approving posting link v4:', error);
    res.status(500).json({
      message: 'Failed to process posting link approval',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Admin approve individual content (video or raw footage)
 * PATCH /api/submissions/v4/content/approve
 */
export const approveIndividualContentV4 = async (req: Request, res: Response) => {
  const { contentType, contentId, feedback, reasons } = req.body;
  const adminId = req.userId;

  try {
    if (!contentType || !contentId) {
      return res.status(400).json({
        message: 'contentType and contentId are required',
      });
    }

    if (!['video', 'rawFootage', 'photo'].includes(contentType)) {
      return res.status(400).json({
        message: 'contentType must be video, rawFootage, or photo',
      });
    }

    let updatedContent;
    let submission;

    if (contentType === 'video') {
      // Get video and its submission
      const video = await prisma.video.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!video) {
        return res.status(404).json({ message: 'Video not found' });
      }

      submission = video.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Determine status based on effective campaign origin (includes V4 client manager check)
      const effectiveCampaignOrigin = getEffectiveCampaignOrigin(submission.campaign);
      const newStatus = effectiveCampaignOrigin === 'CLIENT' ? 'SENT_TO_CLIENT' : 'APPROVED';

      // Update video
      updatedContent = await prisma.video.update({
        where: { id: contentId },
        data: {
          status: newStatus as any,
          feedback: feedback || null,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    } else if (contentType === 'rawFootage') {
      // Handle raw footage
      const rawFootage = await prisma.rawFootage.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!rawFootage) {
        return res.status(404).json({ message: 'Raw footage not found' });
      }

      submission = rawFootage.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Determine status based on effective campaign origin (includes V4 client manager check)
      const effectiveCampaignOrigin = getEffectiveCampaignOrigin(submission.campaign);
      const newStatus = effectiveCampaignOrigin === 'CLIENT' ? 'SENT_TO_CLIENT' : 'APPROVED';

      // Update raw footage
      updatedContent = await prisma.rawFootage.update({
        where: { id: contentId },
        data: {
          status: newStatus as any,
          feedback: feedback || null,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    } else {
      // Handle photo
      const photo = await prisma.photo.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!photo) {
        return res.status(404).json({ message: 'Photo not found' });
      }

      submission = photo.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Determine status based on effective campaign origin (includes V4 client manager check)
      const effectiveCampaignOrigin = getEffectiveCampaignOrigin(submission.campaign);
      const newStatus = effectiveCampaignOrigin === 'CLIENT' ? 'SENT_TO_CLIENT' : 'APPROVED';

      // Update photo
      updatedContent = await prisma.photo.update({
        where: { id: contentId },
        data: {
          status: newStatus as any,
          feedback: feedback || null,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    }

    // Always add to submission-level feedback to maintain consistent display
    const feedbackData: any = {
      submissionId: submission.id,
      adminId,
      type: 'COMMENT', // Admin approving individual content = COMMENT type
      reasons: reasons || [],
      sentToCreator: false,
    };

    if (contentType === 'video') {
      feedbackData.content = feedback || '';
      feedbackData.videosToUpdate = [contentId];
    } else if (contentType === 'rawFootage') {
      feedbackData.rawFootageContent = feedback || '';
      feedbackData.rawFootageToUpdate = [contentId];
    } else {
      feedbackData.photoContent = feedback || '';
      feedbackData.photosToUpdate = [contentId];
    }

    await prisma.feedback.create({ data: feedbackData });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(submission.id);

    console.log(`✅ V4 ${contentType} ${contentId} approved by admin ${adminId}`);

    // Check if campaign is now complete and generate invoice if needed
    if (updatedContent.status === 'APPROVED' || updatedContent.status === 'SENT_TO_CLIENT') {
      try {
        await checkAndCompleteV4Campaign(submission.id, adminId);
      } catch (error) {
        console.error('Error checking campaign completion after individual content approval by admin:', error);
        // Don't fail the request if completion check fails
      }
    }

    res.status(200).json({
      message: `${contentType} approved successfully`,
      content: updatedContent,
      status: updatedContent.status,
    });
  } catch (error) {
    console.error('Error approving individual content v4:', error);
    res.status(500).json({
      message: 'Failed to approve content',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Admin request changes for individual content (video or raw footage)
 * PATCH /api/submissions/v4/content/request-changes
 */
export const requestChangesIndividualContentV4 = async (req: Request, res: Response) => {
  const { contentType, contentId, feedback, reasons } = req.body;
  const adminId = req.userId;

  try {
    if (!contentType || !contentId || !feedback) {
      return res.status(400).json({
        message: 'contentType, contentId, and feedback are required',
      });
    }

    if (!['video', 'rawFootage', 'photo'].includes(contentType)) {
      return res.status(400).json({
        message: 'contentType must be video, rawFootage, or photo',
      });
    }

    let updatedContent;
    let submission;

    if (contentType === 'video') {
      // Get video and its submission
      const video = await prisma.video.findUnique({
        where: { id: contentId },
        include: { submission: true },
      });

      if (!video) {
        return res.status(404).json({ message: 'Video not found' });
      }

      submission = video.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Update video
      updatedContent = await prisma.video.update({
        where: { id: contentId },
        data: {
          status: 'REVISION_REQUESTED',
          feedback,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    } else if (contentType === 'rawFootage') {
      // Handle raw footage
      const rawFootage = await prisma.rawFootage.findUnique({
        where: { id: contentId },
        include: { submission: true },
      });

      if (!rawFootage) {
        return res.status(404).json({ message: 'Raw footage not found' });
      }

      submission = rawFootage.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Update raw footage
      updatedContent = await prisma.rawFootage.update({
        where: { id: contentId },
        data: {
          status: 'REVISION_REQUESTED',
          feedback,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    } else {
      // Handle photo
      const photo = await prisma.photo.findUnique({
        where: { id: contentId },
        include: { submission: true },
      });

      if (!photo) {
        return res.status(404).json({ message: 'Photo not found' });
      }

      submission = photo.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      // Update photo
      updatedContent = await prisma.photo.update({
        where: { id: contentId },
        data: {
          status: 'REVISION_REQUESTED',
          feedback,
          reasons: reasons || [],
          adminId,
          feedbackAt: new Date(),
        },
      });
    }

    // Add to submission-level feedback
    const feedbackData: any = {
      submissionId: submission.id,
      adminId,
      type: 'REQUEST', // Admin requesting changes = REQUEST type
      reasons: reasons || [],
      sentToCreator: true, // Admin feedback is automatically sent to creator
    };

    if (contentType === 'video') {
      feedbackData.content = feedback;
      feedbackData.videosToUpdate = [contentId];
    } else if (contentType === 'rawFootage') {
      feedbackData.rawFootageContent = feedback;
      feedbackData.rawFootageToUpdate = [contentId];
    } else {
      feedbackData.photoContent = feedback;
      feedbackData.photosToUpdate = [contentId];
    }

    await prisma.feedback.create({ data: feedbackData });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(submission.id);

    console.log(`✅ V4 ${contentType} ${contentId} changes requested by admin ${adminId}`);

    res.status(200).json({
      message: `Changes requested for ${contentType} successfully`,
      content: updatedContent,
      status: updatedContent.status,
    });
  } catch (error) {
    console.error('Error requesting changes for individual content v4:', error);
    res.status(500).json({
      message: 'Failed to request changes',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Client approve individual content (video or raw footage)
 * PATCH /api/submissions/v4/content/approve/client
 */
export const approveIndividualContentByClientV4 = async (req: Request, res: Response) => {
  const { contentType, contentId, feedback } = req.body;
  const clientId = req.userId;

  try {
    if (!contentType || !contentId) {
      return res.status(400).json({
        message: 'contentType and contentId are required',
      });
    }

    if (!['video', 'rawFootage', 'photo'].includes(contentType)) {
      return res.status(400).json({
        message: 'contentType must be video, rawFootage, or photo',
      });
    }

    let updatedContent;
    let submission;

    if (contentType === 'video') {
      // Get video and its submission
      const video = await prisma.video.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!video) {
        return res.status(404).json({ message: 'Video not found' });
      }

      submission = video.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update video
      updatedContent = await prisma.video.update({
        where: { id: contentId },
        data: {
          status: 'APPROVED',
          feedback: feedback || null,
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    } else if (contentType === 'rawFootage') {
      // Handle raw footage
      const rawFootage = await prisma.rawFootage.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!rawFootage) {
        return res.status(404).json({ message: 'Raw footage not found' });
      }

      submission = rawFootage.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update raw footage
      updatedContent = await prisma.rawFootage.update({
        where: { id: contentId },
        data: {
          status: 'APPROVED',
          feedback: feedback || null,
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    } else {
      // Handle photo
      const photo = await prisma.photo.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!photo) {
        return res.status(404).json({ message: 'Photo not found' });
      }

      submission = photo.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update photo
      updatedContent = await prisma.photo.update({
        where: { id: contentId },
        data: {
          status: 'APPROVED',
          feedback: feedback || null,
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    }

    // Always add to submission-level feedback to maintain consistent display
    const feedbackData: any = {
      submissionId: submission.id,
      adminId: clientId,
      type: 'COMMENT', // Client approving individual content = COMMENT type
      sentToCreator: false, // Client feedback needs admin to forward
    };

    if (contentType === 'video') {
      feedbackData.content = feedback || '';
      feedbackData.videosToUpdate = [contentId];
    } else if (contentType === 'rawFootage') {
      feedbackData.rawFootageContent = feedback || '';
      feedbackData.rawFootageToUpdate = [contentId];
    } else {
      feedbackData.photoContent = feedback || '';
      feedbackData.photosToUpdate = [contentId];
    }

    await prisma.feedback.create({ data: feedbackData });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(submission.id);

    console.log(`✅ V4 ${contentType} ${contentId} approved by client ${clientId}`);

    // Create campaign log for client approval
    const client = await prisma.user.findUnique({
      where: { id: clientId },
    });

    const creator = await prisma.user.findUnique({
      where: { id: submission.userId },
    });

    await prisma.campaignLog.create({
      data: {
        message: `${contentType} approved by client "${client?.name || 'Unknown'}" from Creator "${creator?.name || 'Unknown'}"`,
        adminId: clientId,
        campaignId: submission.campaignId,
      },
    });

    // Check if campaign is now complete and generate invoice if needed
    if (updatedContent.status === 'APPROVED') {
      try {
        await checkAndCompleteV4Campaign(submission.id, clientId);
      } catch (error) {
        console.error('Error checking campaign completion after individual content approval:', error);
        // Don't fail the request if completion check fails
      }
    }

    res.status(200).json({
      message: `${contentType} approved by client successfully`,
      content: updatedContent,
      status: updatedContent.status,
    });
  } catch (error) {
    console.error('Error approving individual content by client v4:', error);
    res.status(500).json({
      message: 'Failed to approve content',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Client request changes for individual content (video or raw footage)
 * PATCH /api/submissions/v4/content/request-changes/client
 */
export const requestChangesIndividualContentByClientV4 = async (req: Request, res: Response) => {
  const { contentType, contentId, feedback, reasons } = req.body;
  const clientId = req.userId;

  try {
    if (!contentType || !contentId || !feedback) {
      return res.status(400).json({
        message: 'contentType, contentId, and feedback are required',
      });
    }

    if (!['video', 'rawFootage', 'photo'].includes(contentType)) {
      return res.status(400).json({
        message: 'contentType must be video, rawFootage, or photo',
      });
    }

    let updatedContent;
    let submission;

    if (contentType === 'video') {
      // Get video and its submission
      const video = await prisma.video.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!video) {
        return res.status(404).json({ message: 'Video not found' });
      }

      submission = video.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update video
      updatedContent = await prisma.video.update({
        where: { id: contentId },
        data: {
          status: 'CLIENT_FEEDBACK',
          feedback,
          reasons: reasons || [],
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    } else if (contentType === 'rawFootage') {
      // Handle raw footage
      const rawFootage = await prisma.rawFootage.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!rawFootage) {
        return res.status(404).json({ message: 'Raw footage not found' });
      }

      submission = rawFootage.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update raw footage
      updatedContent = await prisma.rawFootage.update({
        where: { id: contentId },
        data: {
          status: 'CLIENT_FEEDBACK',
          feedback,
          reasons: reasons || [],
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    } else {
      // Handle photo
      const photo = await prisma.photo.findUnique({
        where: { id: contentId },
        include: {
          submission: {
            include: { campaign: { include: campaignFlowInclude } },
          },
        },
      });

      if (!photo) {
        return res.status(404).json({ message: 'Photo not found' });
      }

      submission = photo.submission;

      if (!submission || submission.submissionVersion !== 'v4') {
        return res.status(400).json({ message: 'Not a v4 submission' });
      }

      if (getEffectiveCampaignOrigin(submission.campaign) !== 'CLIENT') {
        return res.status(400).json({ message: 'This endpoint is only for campaigns with a client' });
      }

      // Update photo
      updatedContent = await prisma.photo.update({
        where: { id: contentId },
        data: {
          status: 'CLIENT_FEEDBACK',
          feedback,
          reasons: reasons || [],
          adminId: clientId,
          feedbackAt: new Date(),
        },
      });
    }

    // Add to submission-level feedback
    const feedbackData: any = {
      submissionId: submission.id,
      adminId: clientId,
      type: 'REQUEST', // Client requesting changes = REQUEST type
      reasons: reasons || [],
      sentToCreator: false, // Client feedback needs admin to forward
    };

    if (contentType === 'video') {
      feedbackData.content = feedback;
      feedbackData.videosToUpdate = [contentId];
    } else if (contentType === 'rawFootage') {
      feedbackData.rawFootageContent = feedback;
      feedbackData.rawFootageToUpdate = [contentId];
    } else {
      feedbackData.photoContent = feedback;
      feedbackData.photosToUpdate = [contentId];
    }

    await prisma.feedback.create({ data: feedbackData });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(submission.id);

    console.log(`✅ V4 ${contentType} ${contentId} changes requested by client ${clientId}`);

    // Create campaign log for client change request
    const client = await prisma.user.findUnique({
      where: { id: clientId },
    });

    const creator = await prisma.user.findUnique({
      where: { id: submission.userId },
    });

    await prisma.campaignLog.create({
      data: {
        message: `Changes requested on ${contentType} by client "${client?.name || 'Unknown'}" from Creator "${creator?.name || 'Unknown'}"`,
        adminId: clientId,
        campaignId: submission.campaignId,
      },
    });

    res.status(200).json({
      message: `Changes requested for ${contentType} by client successfully`,
      content: updatedContent,
      status: updatedContent.status,
    });
  } catch (error) {
    console.error('Error requesting changes by client for individual content v4:', error);
    res.status(500).json({
      message: 'Failed to request changes',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get feedback history for individual content
 * GET /api/submissions/v4/content/feedback/:contentType/:contentId
 */
export const getIndividualContentFeedbackV4 = async (req: Request, res: Response) => {
  const { contentType, contentId } = req.params;

  try {
    if (!['video', 'rawFootage', 'photo'].includes(contentType)) {
      return res.status(400).json({
        message: 'contentType must be video, rawFootage, or photo',
      });
    }

    // Get content item and its submission
    let content;
    let submissionId;

    if (contentType === 'video') {
      content = await prisma.video.findUnique({
        where: { id: contentId },
        include: {
          admin: { select: { id: true, name: true } },
          submission: { select: { id: true } },
        },
      });
      submissionId = content?.submissionId;
    } else if (contentType === 'rawFootage') {
      content = await prisma.rawFootage.findUnique({
        where: { id: contentId },
        include: {
          admin: { select: { id: true, name: true } },
          submission: { select: { id: true } },
        },
      });
      submissionId = content?.submissionId;
    } else {
      content = await prisma.photo.findUnique({
        where: { id: contentId },
        include: {
          admin: { select: { id: true, name: true } },
          submission: { select: { id: true } },
        },
      });
      submissionId = content?.submissionId;
    }

    if (!content) {
      return res.status(404).json({ message: `${contentType} not found` });
    }

    // Get submission-level feedback for this content
    const submissionFeedback = await prisma.feedback.findMany({
      where: {
        submissionId: submissionId || undefined,
        OR: [
          { videosToUpdate: { has: contentId } },
          { rawFootageToUpdate: { has: contentId } },
          { photosToUpdate: { has: contentId } },
        ],
      },
      include: {
        admin: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Combine individual content feedback with submission feedback
    const feedbackHistory = [];

    // Add individual content feedback if exists
    if (content.feedback) {
      feedbackHistory.push({
        id: `${contentType}-${contentId}`,
        type: 'individual',
        feedback: content.feedback,
        reasons: content.reasons || [],
        admin: content.admin,
        createdAt: content.feedbackAt || content.updatedAt,
        status: content.status,
      });
    }

    // Add submission-level feedback
    submissionFeedback.forEach((fb) => {
      let feedbackText;
      if (contentType === 'video') {
        feedbackText = fb.content;
      } else if (contentType === 'rawFootage') {
        feedbackText = fb.rawFootageContent;
      } else {
        feedbackText = fb.photoContent;
      }

      if (feedbackText) {
        feedbackHistory.push({
          id: fb.id,
          type: 'submission',
          feedback: feedbackText,
          reasons: fb.reasons || [],
          admin: fb.adminId,
          createdAt: fb.createdAt,
          sentToCreator: fb.sentToCreator,
        });
      }
    });

    // Sort by creation date
    feedbackHistory.sort(
      (a, b) => new Date(a.createdAt || new Date(0)).getTime() - new Date(b.createdAt || new Date(0)).getTime(),
    );

    res.status(200).json({
      content,
      feedbackHistory,
      totalFeedback: feedbackHistory.length,
    });
  } catch (error) {
    console.error('Error getting individual content feedback v4:', error);
    res.status(500).json({
      message: 'Failed to get feedback history',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get feedback for a specific photo
 * GET /api/submissions/v4/photo/:photoId/feedback
 */
export const getPhotoFeedbackV4 = async (req: Request, res: Response) => {
  const { photoId } = req.params;

  try {
    // Get photo with submission info
    const photo = await prisma.photo.findUnique({
      where: { id: photoId },
      include: {
        submission: {
          include: {
            feedback: {
              where: {
                photosToUpdate: { has: photoId },
                photoContent: { not: null },
              },
              include: {
                admin: {
                  select: { id: true, name: true, role: true },
                },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });

    if (!photo) {
      return res.status(404).json({ message: 'Photo not found' });
    }

    // Only show feedback from feedback table with photoContent
    interface FeedbackHistoryItem {
      id: string;
      type: 'client_feedback' | 'admin_feedback';
      feedback: string | null;
      reasons: string[];
      admin: {
        id: string;
        name: string;
        role?: string;
      } | null;
      createdAt: Date;
      sentToCreator: boolean;
    }

    const feedbackHistory: FeedbackHistoryItem[] = [];

    // Add feedback from feedback table that targets this photo
    photo.submission?.feedback.forEach((fb) => {
      feedbackHistory.push({
        id: fb.id,
        type: fb.admin?.role === 'client' ? 'client_feedback' : 'admin_feedback',
        feedback: fb.photoContent,
        reasons: fb.reasons || [],
        admin: fb.admin
          ? {
              id: fb.admin.id,
              name: fb.admin.name ?? 'Unknown',
              role: fb.admin.role,
            }
          : null,
        createdAt: fb.createdAt,
        sentToCreator: fb.sentToCreator,
      });
    });

    // Skip submission-level feedback to avoid duplication in photo feedback dialog

    // Sort by creation date
    feedbackHistory.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());

    res.status(200).json({
      photo: {
        id: photo.id,
        url: photo.url,
        status: photo.status,
        feedback: photo.feedback,
        reasons: photo.reasons,
      },
      feedbackHistory,
      totalFeedback: feedbackHistory.length,
    });
  } catch (error) {
    console.error('Error getting photo feedback v4:', error);
    res.status(500).json({
      message: 'Failed to get photo feedback',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Forward individual photo feedback to creator
 * POST /api/submissions/v4/forward-photo-feedback
 */
export const forwardPhotoFeedbackV4 = async (req: Request, res: Response) => {
  const { feedbackId } = req.body;
  const adminId = req.userId;

  try {
    if (!feedbackId) {
      return res.status(400).json({ message: 'feedbackId is required' });
    }

    // Get the feedback and its associated photo
    const feedback = await prisma.feedback.findUnique({
      where: { id: feedbackId },
      include: {
        submission: {
          include: {
            photos: true,
          },
        },
      },
    });

    if (!feedback) {
      return res.status(404).json({ message: 'Feedback not found' });
    }

    if (feedback.sentToCreator) {
      return res.status(400).json({ message: 'Feedback already forwarded to creator' });
    }

    if (!feedback.photosToUpdate || feedback.photosToUpdate.length === 0) {
      return res.status(400).json({ message: 'No photos associated with this feedback' });
    }

    // Update the feedback to be sent to creator
    await prisma.feedback.update({
      where: { id: feedbackId },
      data: {
        sentToCreator: true,
        updatedAt: new Date(),
      },
    });

    // Update the associated photos to REVISION_REQUESTED status
    await prisma.photo.updateMany({
      where: {
        id: { in: feedback.photosToUpdate },
      },
      data: {
        status: 'REVISION_REQUESTED',
        adminId,
        feedbackAt: new Date(),
      },
    });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(feedback.submissionId);

    console.log(`✅ Photo feedback ${feedbackId} forwarded to creator by admin ${adminId}`);

    res.status(200).json({
      message: 'Feedback forwarded to creator successfully',
      feedbackId,
    });
  } catch (error) {
    console.error('Error forwarding photo feedback:', error);
    res.status(500).json({
      message: 'Failed to forward feedback',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get feedback for a specific raw footage
 * GET /api/submissions/v4/rawFootage/:rawFootageId/feedback
 */
export const getRawFootageFeedbackV4 = async (req: Request, res: Response) => {
  const { rawFootageId } = req.params;

  try {
    // Get raw footage with submission info
    const rawFootage = await prisma.rawFootage.findUnique({
      where: { id: rawFootageId },
      include: {
        submission: {
          include: {
            feedback: {
              where: {
                rawFootageToUpdate: { has: rawFootageId },
                rawFootageContent: { not: null },
              },
              include: {
                admin: {
                  select: { id: true, name: true, role: true },
                },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });

    if (!rawFootage) {
      return res.status(404).json({ message: 'Raw footage not found' });
    }

    // Only show feedback from feedback table with rawFootageContent
    interface FeedbackHistoryItem {
      id: string;
      type: 'client_feedback' | 'admin_feedback' | 'individual';
      feedback: string | null;
      reasons: string[];
      admin: {
        id: string;
        name: string;
        role?: string;
      } | null;
      createdAt: Date;
      sentToCreator: boolean;
      status?: string;
    }

    const feedbackHistory: FeedbackHistoryItem[] = [];

    // Add feedback from feedback table that targets this raw footage
    rawFootage.submission?.feedback.forEach((fb) => {
      feedbackHistory.push({
        id: fb.id,
        type: fb.admin?.role === 'client' ? 'individual' : 'individual', // Using 'individual' to match frontend expectations
        feedback: fb.rawFootageContent,
        reasons: fb.reasons || [],
        admin: fb.admin
          ? {
              id: fb.admin.id,
              name: fb.admin.name ?? 'Unknown',
              role: fb.admin.role,
            }
          : null,
        createdAt: fb.createdAt,
        sentToCreator: fb.sentToCreator,
        status: fb.admin?.role === 'client' ? 'CLIENT_FEEDBACK' : 'ADMIN_FEEDBACK',
      });
    });

    // Skip individual raw footage feedback to avoid duplication in raw footage feedback dialog

    // Sort by creation date
    feedbackHistory.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());

    res.status(200).json({
      content: {
        id: rawFootage.id,
        url: rawFootage.url,
        status: rawFootage.status,
        feedback: rawFootage.feedback,
        reasons: rawFootage.reasons,
      },
      feedbackHistory,
      totalFeedback: feedbackHistory.length,
    });
  } catch (error) {
    console.error('Error getting raw footage feedback v4:', error);
    res.status(500).json({
      message: 'Failed to get raw footage feedback',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Forward individual raw footage feedback to creator
 * POST /api/submissions/v4/forward-raw-footage-feedback
 */
export const forwardRawFootageFeedbackV4 = async (req: Request, res: Response) => {
  const { feedbackId } = req.body;
  const adminId = req.userId;

  try {
    if (!feedbackId) {
      return res.status(400).json({ message: 'feedbackId is required' });
    }

    // Get the feedback and its associated raw footage
    const feedback = await prisma.feedback.findUnique({
      where: { id: feedbackId },
      include: {
        submission: {
          include: {
            rawFootages: true,
          },
        },
      },
    });

    if (!feedback) {
      return res.status(404).json({ message: 'Feedback not found' });
    }

    if (feedback.sentToCreator) {
      return res.status(400).json({ message: 'Feedback already forwarded to creator' });
    }

    if (!feedback.rawFootageToUpdate || feedback.rawFootageToUpdate.length === 0) {
      return res.status(400).json({ message: 'No raw footage associated with this feedback' });
    }

    // Update the feedback to be sent to creator
    await prisma.feedback.update({
      where: { id: feedbackId },
      data: {
        sentToCreator: true,
        updatedAt: new Date(),
      },
    });

    // Update the associated raw footage to REVISION_REQUESTED status
    await prisma.rawFootage.updateMany({
      where: {
        id: { in: feedback.rawFootageToUpdate },
      },
      data: {
        status: 'REVISION_REQUESTED',
        adminId,
        feedbackAt: new Date(),
      },
    });

    // Update submission status based on individual content statuses
    await updateSubmissionStatusBasedOnContent(feedback.submissionId);

    console.log(`✅ Raw footage feedback ${feedbackId} forwarded to creator by admin ${adminId}`);

    res.status(200).json({
      message: 'Feedback forwarded to creator successfully',
      feedbackId,
    });
  } catch (error) {
    console.error('Error forwarding raw footage feedback:', error);
    res.status(500).json({
      message: 'Failed to forward feedback',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get single V4 submission by ID
 * GET /api/submissions/v4/submission/:id
 */
export const getV4SubmissionById = async (req: Request, res: Response) => {
  const { id } = req.params;
  const currentUserId = req.session?.userid as string | undefined;

  try {
    const submission = await prisma.submission.findUnique({
      where: { id },
      include: {
        submissionType: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            status: true,
            photoURL: true,
          },
        },
        campaign: {
          select: {
            id: true,
            name: true,
          },
        },
        video: {
          select: {
            id: true,
            url: true,
            status: true,
            feedback: true,
            reasons: true,
            feedbackAt: true,
            createdAt: true,
            adminId: true,
            resubmittedFromId: true,
            feedbackDeadline: true,
            feedbackSentByName: true,
          },
          orderBy: { createdAt: 'desc' as const },
          take: V4_ACTIVE_VIDEO_VERSIONS_LIMIT,
        },
        photos: {
          select: {
            id: true,
            url: true,
            status: true,
            feedback: true,
            reasons: true,
            feedbackAt: true,
          },
        },
        rawFootages: {
          select: {
            id: true,
            url: true,
            status: true,
            feedback: true,
            reasons: true,
            feedbackAt: true,
          },
        },
        feedback: {
          include: {
            admin: {
              select: {
                id: true,
                name: true,
                role: true,
              },
            },
            submissionComment: {
              include: {
                resolvedBy: { select: { id: true, name: true } },
                replies: {
                  include: {
                    user: {
                      select: {
                        id: true,
                        name: true,
                        role: true,
                        photoURL: true,
                      },
                    },
                  },
                  orderBy: {
                    createdAt: 'asc',
                  },
                },
              },
            },
          },
          orderBy: {
            createdAt: 'desc',
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    let feedbackList = submission.feedback || [];
    if (currentUserId && submission.userId === currentUserId) {
      const currentUser = await prisma.user.findUnique({
        where: { id: currentUserId },
        select: { role: true },
      });
      if (currentUser?.role === 'creator') {
        feedbackList = feedbackList.filter(
          (fb: any) => fb.sentToCreator && (fb.type === 'REQUEST' || fb.type === 'COMMENT'),
        );
      }
    }

    const mapFeedbackReplies = (f: any) => ({
      ...f,
      // Map the main comment's text and timestamp to the feedback
      content: f.submissionComment?.text || f.content,
      timestamp: f.submissionComment?.timestamp,

      resolved: !!f.submissionComment?.resolvedByUserId,
      resolvedAt: f.submissionComment?.resolvedAt ?? undefined,
      resolvedBy: f.submissionComment?.resolvedBy ?? undefined,
      replies: (f.submissionComment?.replies ?? []).map((r: any) => ({
        id: r.id,
        content: r.text,
        createdAt: r.createdAt,
        user: r.user,
      })),
    });
    const submissionWithReplies = {
      ...submission,
      feedback: feedbackList.map(mapFeedbackReplies),
    };

    res.status(200).json({ submission: submissionWithReplies });
  } catch (error) {
    console.error('Error getting v4 submission by ID:', error);
    res.status(500).json({
      message: 'Failed to get submission',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get submission status information for a user role
 * GET /api/submissions/v4/status/:submissionId?role=creator|admin|client
 */
export const getSubmissionStatusInfo = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { role } = req.query;

  try {
    if (!submissionId || !role) {
      return res.status(400).json({
        message: 'submissionId and role query parameter are required',
      });
    }

    if (!['creator', 'admin', 'client'].includes(role as string)) {
      return res.status(400).json({
        message: 'role must be creator, admin, or client',
      });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: {
          select: {
            origin: true,
          },
        },
        video: {
          select: {
            status: true,
          },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    const {
      getSubmissionStatusDisplay,
      canCreatorUpload,
      canAddPostingLink,
      getAvailableActions,
    } = require('../utils/v4StatusUtils');

    const videoStatus = submission.video[0]?.status || 'PENDING';

    const statusInfo = {
      submissionId: submission.id,
      submissionStatus: submission.status,
      videoStatus,
      statusDisplay: getSubmissionStatusDisplay(
        submission.status,
        videoStatus,
        role as any,
        submission.campaign.origin as any,
      ),
      canUpload: role === 'creator' ? canCreatorUpload(submission.status, videoStatus) : false,
      canAddPostingLink: role === 'creator' ? canAddPostingLink(submission.status, videoStatus) : false,
      availableActions: getAvailableActions(
        submission.status,
        videoStatus,
        role as any,
        submission.campaign.origin as any,
      ),
    };

    res.status(200).json(statusInfo);
  } catch (error) {
    console.error('Error getting submission status info:', error);
    res.status(500).json({
      message: 'Failed to get status information',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Update submission due date (admin only)
 */
export const updateSubmissionDueDate = async (req: Request, res: Response) => {
  try {
    const { submissionId, dueDate } = req.body;

    if (!submissionId || !dueDate) {
      return res.status(400).json({
        success: false,
        message: 'submissionId and dueDate are required',
      });
    }

    const { updateDueDateService } = require('../service/submissionV4Service');
    const updatedSubmission = await updateDueDateService(submissionId, dueDate);

    res.status(200).json({
      success: true,
      data: updatedSubmission,
      message: 'Due date updated successfully',
    });
  } catch (error) {
    console.error('Error updating due date:', error);
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : 'Failed to update due date',
    });
  }
};

/**
 * Test endpoint to check V4 campaign completion status
 * GET /api/submissions/v4/completion-status?campaignId=xxx&userId=xxx
 */
export const checkV4CompletionStatus = async (req: Request, res: Response) => {
  const { campaignId, userId } = req.query;

  try {
    if (!campaignId || !userId) {
      return res.status(400).json({
        message: 'campaignId and userId are required',
      });
    }

    const { checkV4SubmissionCompletion } = await import('../service/submissionV4CompletionService.js');
    const completionStatus = await checkV4SubmissionCompletion(campaignId as string, userId as string);

    console.log(`🔍 Completion status check for user ${userId} in campaign ${campaignId}:`, completionStatus);

    res.status(200).json({
      campaignId,
      userId,
      ...completionStatus,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error checking completion status:', error);
    res.status(500).json({
      message: 'Failed to check completion status',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Test endpoint to manually trigger V4 campaign completion
 * POST /api/submissions/v4/trigger-completion
 */
export const triggerV4Completion = async (req: Request, res: Response) => {
  const { campaignId, userId } = req.body;
  const adminId = req.userId;

  try {
    if (!campaignId || !userId) {
      return res.status(400).json({
        message: 'campaignId and userId are required',
      });
    }

    const { handleV4CompletedCampaign } = await import('../service/submissionV4CompletionService.js');
    const result = await handleV4CompletedCampaign(campaignId, userId, adminId);

    console.log(
      `🎯 Manual completion trigger for user ${userId} in campaign ${campaignId}: ${result ? 'SUCCESS' : 'NOT READY'}`,
    );

    res.status(200).json({
      campaignId,
      userId,
      completed: result,
      message: result ? 'Campaign completed and invoice generated' : 'Campaign not ready for completion',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error triggering completion:', error);
    res.status(500).json({
      message: 'Failed to trigger completion',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get caption history for a submission
 * GET /api/submissions/v4/:submissionId/caption-history
 */
export const getCaptionHistory = async (req: Request, res: Response) => {
  const { submissionId } = req.params;

  try {
    // Fetch all history
    const history = await prisma.captionHistory.findMany({
      where: { submissionId },
      orderBy: { createdAt: 'desc' },
    });

    // `author` is a user id; add the name so the UI can say who edited it
    const authorIds = [...new Set(history.map((entry) => entry.author).filter(Boolean))];
    const authors = await prisma.user.findMany({
      where: { id: { in: authorIds } },
      select: { id: true, name: true },
    });
    const nameById = new Map(authors.map((author) => [author.id, author.name]));

    return res.status(200).json({
      history: history.map((entry) => ({ ...entry, authorName: nameById.get(entry.author) ?? null })),
    });
  } catch (error) {
    console.error('Error fetching caption history:', error);
    res.status(500).json({
      message: 'Failed to fetch caption history',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Update a submission's caption without changing its review status.
 * Admin-only, allowed only while the submission is still under review
 * (PENDING_REVIEW / APPROVE_LINK). Records the change in caption history.
 * PATCH /api/submissions/v4/submission/:submissionId/caption
 */
export const updateSubmissionCaption = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { caption } = req.body;
  const currentUserId = req.userId;

  if (!currentUserId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  if (typeof caption !== 'string') {
    return res.status(400).json({ message: 'caption must be a string' });
  }

  try {
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      select: { id: true, caption: true, status: true, submissionVersion: true },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    if (!['PENDING_REVIEW', 'APPROVE_LINK', 'CLIENT_FEEDBACK'].includes(submission.status)) {
      return res.status(400).json({ message: 'Caption can only be edited while the submission is under review' });
    }

    const normalizedCaption = caption.trim();

    // No-op if nothing changed
    if (normalizedCaption === (submission.caption || '')) {
      return res.status(200).json({ success: true, caption: submission.caption });
    }

    // Record the previous caption in history before overwriting
    await saveCaptionToHistory(submissionId, normalizedCaption, currentUserId, 'admin');

    const updated = await prisma.submission.update({
      where: { id: submissionId },
      data: { caption: normalizedCaption || null, updatedAt: new Date() },
      select: { caption: true },
    });

    return res.status(200).json({ success: true, caption: updated.caption });
  } catch (error) {
    console.error('Error updating caption:', error);
    return res.status(500).json({
      message: 'Failed to update caption',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get comments for a submission, optionally filtered by videoId.
 * Role-based: creators see admin-only, clients see admin+client, admins see all.
 * GET /api/submissions/v4/submission/:submissionId/comments?videoId=xxx
 */
export const getComments = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { videoId, includeDeleted } = req.query;
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    include: { client: { select: { company: { select: { logo: true } } } } },
  });

  if (!user) return res.status(401).send('Unauthorized');

  let roleFilter: any = {};

  if (user.role === 'client') {
    roleFilter = { in: ['admin', 'superadmin', 'finance', 'client'] };
  } else if (user.role === 'creator') {
    roleFilter = { in: ['admin', 'superadmin', 'finance', 'creator'] };
  }

  try {
    const excludeClientDrafts = user.role !== 'client';
    const filterInvisibleToCreator = user.role === 'creator';
    const comments = await fetchCommentsForVideo(
      submissionId,
      videoId as string | undefined,
      roleFilter,
      excludeClientDrafts,
      filterInvisibleToCreator,
      // Opt-in "Message deleted" placeholders; existing callers keep the hard-delete view
      includeDeleted === '1' || includeDeleted === 'true',
    );

    // Role-based text mapping: admins and creators see editedText (admin-curated version),
    // clients always see their original text
    if (user.role !== 'client') {
      const mapEditedText = (comment: any) => {
        if (comment.editedText) {
          comment.originalText = comment.text;
          comment.originalTimestamp = comment.timestamp;
          comment.text = comment.editedText;
          if (comment.editedTimestamp) {
            comment.timestamp = comment.editedTimestamp;
          }
        }
        if (comment.replies) {
          comment.replies.forEach(mapEditedText);
        }
        return comment;
      };
      comments.forEach(mapEditedText);
    }

    // Strip visibility flag from creator responses
    if (user.role === 'creator') {
      const stripVisibility = (comment: any) => {
        delete comment.isVisibleToCreator;
        if (comment.replies) {
          comment.replies.forEach(stripVisibility);
        }
      };
      comments.forEach(stripVisibility);
    }

    return res.status(200).json(comments);
  } catch (error) {
    return res.status(400).json({ error: 'Failed to fetch comments' });
  }
};

// Submission statuses in which a client may attach a drawing to their feedback
const CLIENT_ANNOTATION_STATUSES: SubmissionStatus[] = ['SENT_TO_CLIENT', 'CLIENT_FEEDBACK'];

/**
 * Create a comment or reply on a submission.
 * POST /api/submissions/v4/submission/:submissionId/comments
 * Body: { text, timestamp?, videoId?, parentId?, annotation? (admins; clients in CLIENT_ANNOTATION_STATUSES) }
 */
export const createComment = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { text, parentId, timestamp, videoId, isClientDraft, annotation } = req.body;
  const sessionUserId = req.userId;

  if (!sessionUserId) {
    return res.status(401).json({ error: 'Unauthorized: No session found' });
  }

  if (!text || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Comment text is required' });
  }

  if (annotation != null) {
    const annotationError = validateAnnotationPayload(annotation);
    if (annotationError) {
      return res.status(400).json({ error: annotationError });
    }
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: sessionUserId } });

    if (!user) {
      return res.status(401).json({ error: 'Unauthorized: User not found' });
    }

    // Drawings are top-level feedback from admins, or from clients while the video is with
    // them for review. Creators and view-only demo clients can't draw.
    if (annotation != null) {
      if (parentId || user.role === 'creator' || user.role === 'client_demo') {
        return res
          .status(403)
          .json({ error: 'Annotations can only be added by admins and clients on top-level comments' });
      }
      if (user.role === 'client') {
        const reviewed = await prisma.submission.findUnique({ where: { id: submissionId }, select: { status: true } });
        if (!reviewed || !CLIENT_ANNOTATION_STATUSES.includes(reviewed.status)) {
          return res.status(403).json({ error: 'Clients can only draw while the video is with them for review' });
        }
      }
    }

    // Validate videoId belongs to this submission if provided
    if (videoId) {
      const video = await prisma.video.findFirst({
        where: { id: videoId, submissionId },
      });
      if (!video) {
        return res.status(400).json({ error: 'Video does not belong to this submission' });
      }
    }

    const shouldBeDraft = user.role === 'client' ? (typeof isClientDraft === 'boolean' ? isClientDraft : true) : false;

    // Auto-forward admin replies when the parent comment is already forwarded to the creator.
    // This ensures admin replies are immediately visible to creators without a separate forward step.
    let autoForwardedByUserId: string | null = null;
    let autoSentToCreator = false;
    if (parentId && user.role !== 'client' && user.role !== 'creator') {
      const parentComment = await prisma.submissionComment.findUnique({
        where: { id: parentId },
        select: { forwardedByUserId: true, isSentToCreator: true, deletedAt: true },
      });
      if (parentComment?.deletedAt) {
        return res.status(400).json({ error: 'Cannot reply to a deleted comment' });
      }
      if (parentComment?.forwardedByUserId) {
        autoForwardedByUserId = user.id;
        autoSentToCreator = parentComment.isSentToCreator;
      }
    }

    const newComment = await prisma.submissionComment.create({
      data: {
        text,
        timestamp: timestamp || null,
        submissionId,
        videoId: videoId || null,
        parentId: parentId || null,
        userId: user.id,
        isClientDraft: shouldBeDraft,
        ...(annotation != null ? { annotation, frameTimeMs: annotation.frameTimeMs } : {}),
        ...(autoForwardedByUserId
          ? {
              forwardedByUserId: autoForwardedByUserId,
              ...(autoSentToCreator ? { isSentToCreator: true, isVisibleToCreator: true } : {}),
            }
          : {}),
      },
      include: {
        user: { select: { id: true, name: true, role: true, client: { include: { company: true } } } },
        submission: {
          select: {
            campaignId: true,
            userId: true,
            status: true,
            campaign: { select: { name: true } },
          },
        },
      },
    });

    // Emit socket event for real-time updates (including client drafts for client-to-client sync)
    const commentCampaignId = newComment.submission?.campaignId;
    const creatorUserId = newComment.submission?.userId;
    const isVisibleToCreator = user.role === 'creator' || (newComment.isSentToCreator && newComment.isVisibleToCreator);

    if (commentCampaignId && getIo()) {
      const eventName = parentId ? 'v4:comment:reply:added' : 'v4:comment:added';
      // Keep comments the creator can't see yet off the creator's own socket.
      const room = getIo().to(commentCampaignId);
      (!isVisibleToCreator && creatorUserId ? room.except(creatorUserId) : room).emit(eventName, {
        submissionId,
        videoId,
        campaignId: commentCampaignId,
        comment: newComment,
        ...(parentId ? { parentCommentId: parentId } : {}),
      });
    }

    // Notify the creator when an admin replies to a feedback thread. Replies are
    // stacked per (creator, campaign): an existing unread reply notification is
    // updated with a running count instead of inserting a new row, and the push
    // shares a per-campaign collapseId so the OS banner replaces rather than piles up.
    const isAdminReply = !!parentId && (user.role === 'admin' || user.role === 'superadmin');
    const shouldNotifyCreator = newComment.submission?.status === 'CHANGES_REQUIRED' && isVisibleToCreator;

    if (isAdminReply && shouldNotifyCreator && commentCampaignId && creatorUserId && creatorUserId !== user.id) {
      try {
        const campaignName = newComment.submission?.campaign?.name ?? 'a campaign';

        const existing = await prisma.userNotification.findFirst({
          where: {
            userId: creatorUserId,
            read: false,
            notification: {
              entity: 'Feedback',
              campaignId: commentCampaignId,
            },
          },
          orderBy: { notification: { createdAt: 'desc' } },
          include: { notification: true },
        });

        const replyMessage = (count: number) =>
          count > 1
            ? `You have ${count} new replies on "${campaignName}". Tap to review.`
            : `An admin replied to your feedback on "${campaignName}". Tap to review.`;

        if (existing) {
          // Derive the new count from the prior message, defaulting to 2 on the
          // second reply (the first created the row, this is the next one).
          const prevCount = parseInt(existing.notification.message.match(/^You have (\d+)/)?.[1] ?? '1', 10);
          const nextCount = prevCount + 1;

          await prisma.notification.update({
            where: { id: existing.notification.id },
            // Point the stacked notification at the most recent reply's submission
            // so tapping lands on the submission that was just replied to.
            data: { message: replyMessage(nextCount), submissionId },
          });
          await prisma.userNotification.update({
            where: { id: existing.id },
            data: { read: false, readAt: null },
          });

          const updated = await prisma.userNotification.findUnique({
            where: { id: existing.id },
            include: { notification: true },
          });

          if (getIo() && creatorUserId && updated) {
            getIo().to(creatorUserId).emit('notification', updated.notification);
          }

          void sendExpoPushToUser(creatorUserId, {
            title: `New feedback on ${campaignName}`,
            body: replyMessage(nextCount),
            data: { entity: 'Feedback', campaignId: commentCampaignId, submissionId },
            collapseId: `feedback-reply-${commentCampaignId}`,
          });
        } else {
          const notification = await saveNotification({
            userId: creatorUserId,
            title: `New feedback on ${campaignName}`,
            message: replyMessage(1),
            entity: 'Feedback',
            entityId: commentCampaignId,
            submissionId,
          });

          if (getIo() && creatorUserId) {
            getIo().to(creatorUserId).emit('notification', notification);
          }
        }
      } catch (notifyError) {
        // Never let a notification failure break comment creation.
        console.error('[createComment] failed to notify creator of reply', notifyError);
      }
    }

    return res.status(201).json(newComment);
  } catch (error) {
    return res.status(400).json({ error: 'Failed to create comment' });
  }
};

/**
 * Toggle agreement (thumbs-up) on a comment. Client-only.
 * POST /api/submissions/v4/comments/:commentId/agree
 */
export const toggleAgree = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const userId = req.userId as string;

  try {
    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        submissionId: true,
        videoId: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    const existing = await prisma.commentAgreement.findUnique({
      where: { commentId_userId: { commentId, userId } },
    });

    if (existing) {
      await prisma.commentAgreement.delete({ where: { id: existing.id } });
    } else {
      await prisma.commentAgreement.create({ data: { commentId, userId } });
    }

    // Fetch updated agreedBy for the socket payload
    const updatedAgreedBy = await prisma.commentAgreement.findMany({
      where: { commentId },
      select: { userId: true, user: { select: { id: true, name: true } } },
    });

    const campaignId = comment.submission?.campaignId;
    if (campaignId && getIo()) {
      getIo().to(campaignId).emit('v4:comment:agreed', {
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId,
        commentId,
        agreedBy: updatedAgreedBy,
        userId,
      });
    }

    return res.status(200).json({ agreed: !existing });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to toggle agreement' });
  }
};

/**
 * Admin toggles resolved status on a comment.
 * PATCH /api/submissions/v4/comments/:commentId/resolve
 */
export const toggleResolve = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const adminId = req.userId as string;

  try {
    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        submissionId: true,
        videoId: true,
        resolvedByUserId: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    const isCurrentlyResolved = !!comment.resolvedByUserId;

    const updated = await prisma.submissionComment.update({
      where: { id: commentId },
      data: isCurrentlyResolved
        ? { resolvedByUserId: null, resolvedAt: null }
        : { resolvedByUserId: adminId, resolvedAt: new Date() },
      select: {
        id: true,
        resolvedAt: true,
        resolvedByUserId: true,
        resolvedBy: { select: { id: true, name: true } },
      },
    });

    const campaignId = comment.submission?.campaignId;
    if (campaignId && getIo()) {
      getIo().to(campaignId).emit('v4:comment:updated', {
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId,
        comment: updated,
      });
    }

    return res.status(200).json({
      resolved: !isCurrentlyResolved,
      resolvedAt: updated.resolvedAt,
      resolvedBy: updated.resolvedBy,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to toggle resolve status' });
  }
};

/**
 * Admin toggles creator visibility on a comment.
 * PATCH /api/submissions/v4/comments/:commentId/visibility
 */
export const toggleCreatorVisibility = async (req: Request, res: Response) => {
  const { commentId } = req.params;

  try {
    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        submissionId: true,
        videoId: true,
        isVisibleToCreator: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    const updated = await prisma.submissionComment.update({
      where: { id: commentId },
      data: { isVisibleToCreator: !comment.isVisibleToCreator },
      select: { id: true, isVisibleToCreator: true },
    });

    const campaignId = comment.submission?.campaignId;
    if (campaignId && getIo()) {
      getIo().to(campaignId).emit('v4:comment:visibility:toggled', {
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId,
        commentId: updated.id,
        isVisibleToCreator: updated.isVisibleToCreator,
      });
    }

    return res.status(200).json({ isVisibleToCreator: updated.isVisibleToCreator });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to toggle creator visibility' });
  }
};

/**
 * Admin edits a comment (typically a client's comment before forwarding).
 * Sets forwardedByUserId to the admin who edited it.
 * PATCH /api/submissions/v4/comments/:commentId
 * Body: { text }
 */
export const updateComment = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const { text, timestamp } = req.body;
  const adminId = req.userId as string;

  if (!text || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Comment text is required' });
  }

  try {
    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      include: {
        user: { select: { id: true, role: true } },
        submission: { select: { userId: true } },
      },
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    if (comment.deletedAt) {
      return res.status(400).json({ error: 'Cannot edit a deleted comment' });
    }

    // Admin can edit client comments or their own
    if (comment.user.role !== 'client' && comment.userId !== adminId) {
      return res.status(403).json({ error: 'Cannot edit this comment' });
    }

    // Only set forwardedByUserId when editing someone else's comment (client's)
    const forwardedByUserId = comment.userId !== adminId ? adminId : undefined;
    const updatedComment = await editCommentRecord(commentId, text, forwardedByUserId, timestamp);

    // campaignId is included from the service query
    const editCampaignId = (updatedComment as any).submission?.campaignId;

    if (editCampaignId && getIo()) {
      const room = getIo().to(editCampaignId);
      const commentCreatorId = comment.submission?.userId;
      const hiddenFromCreator = !(updatedComment.isSentToCreator && updatedComment.isVisibleToCreator);
      (hiddenFromCreator && commentCreatorId ? room.except(commentCreatorId) : room).emit('v4:comment:updated', {
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId: editCampaignId,
        comment: updatedComment,
      });
    }

    return res.status(200).json(updatedComment);
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update comment' });
  }
};

/**
 * Admin deletes a comment.
 * DELETE /api/submissions/v4/comments/:commentId
 */
export const deleteComment = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const adminId = req.userId as string;

  try {
    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        submissionId: true,
        videoId: true,
        userId: true,
        deletedAt: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }
    if (comment.deletedAt) {
      return res.status(200).json({ success: true });
    }

    const deleteCampaignId = comment.submission?.campaignId;

    // Soft delete: the thread keeps a "Message deleted" placeholder and its replies
    await softDeleteCommentRecord(commentId);

    if (deleteCampaignId && getIo()) {
      getIo().to(deleteCampaignId).emit('v4:comment:deleted', {
        commentId,
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId: deleteCampaignId,
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete comment' });
  }
};

/**
 * Client deletes their own comment.
 * DELETE /api/submissions/v4/comments/:commentId/client
 */
export const deleteCommentByClient = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const clientId = req.userId as string;

  try {
    if (!clientId) return res.status(401).json({ error: 'Not logged in' });

    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        userId: true,
        submissionId: true,
        videoId: true,
        isClientDraft: true,
        deletedAt: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    if (comment.userId !== clientId) {
      return res.status(403).json({ error: 'You can only delete your own comments' });
    }
    if (comment.deletedAt) return res.status(200).json({ success: true });

    const deleteCampaignId = comment.submission?.campaignId;

    // Unpublished drafts were never seen by anyone, so they leave no placeholder
    if (comment.isClientDraft) {
      await prisma.submissionComment.delete({ where: { id: commentId } });
    } else {
      await softDeleteCommentRecord(commentId);
    }

    if (deleteCampaignId && getIo()) {
      getIo().to(deleteCampaignId).emit('v4:comment:deleted', {
        commentId,
        submissionId: comment.submissionId,
        videoId: comment.videoId,
        campaignId: deleteCampaignId,
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete comment' });
  }
};

/**
 * Send video feedback comments to creator.
 * Marks all comments as forwarded, creates Feedback record, transitions status to CHANGES_REQUIRED.
 * POST /api/submissions/v4/submission/:submissionId/send-to-creator
 * Body: { videoId }
 */
export const sendVideoFeedbackToCreator = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { videoId } = req.body;
  const adminId = req.userId as string;

  try {
    if (!videoId) {
      return res.status(400).json({ message: 'videoId is required' });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        campaign: {
          include: { campaignAdmin: { include: { admin: { include: { user: true } } } } },
        },
        submissionType: true,
        user: true,
        video: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (!['PENDING_REVIEW', 'CLIENT_FEEDBACK'].includes(submission.status)) {
      return res.status(400).json({
        message: `Cannot send feedback to creator. Current status: ${submission.status}`,
      });
    }

    const { submissionStatus: newStatus, videoStatus: contentStatus } = getStatusAfterForwardingClientFeedback();

    // Find all top-level comment IDs for this video to also mark their replies
    const parentCommentIds = await prisma.submissionComment.findMany({
      where: { submissionId, videoId, parentId: null, deletedAt: null },
      select: { id: true },
    });
    const parentIds = parentCommentIds.map((c) => c.id);

    // Find ALL unsent top-level comments without an existing Feedback link.
    // Each one becomes its own Feedback row so the creator sees every comment,
    // not just the first.
    const unsentTopLevelComments = await prisma.submissionComment.findMany({
      where: {
        submissionId,
        videoId,
        isSentToCreator: false,
        isClientDraft: false,
        parentId: null,
        deletedAt: null,
        feedback: { is: null },
        // Comments the admin left out still get marked as sent below, but get no Feedback row
        ...(submission.status === 'CLIENT_FEEDBACK' && { isVisibleToCreator: true }),
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });

    // Transaction: mark forwarded + create feedback + update statuses
    await prisma.$transaction([
      // Mark all unforwarded, published top-level comments as forwarded by this admin.
      // Mark all unsent, published top-level comments as sent by this admin.
      // During PENDING_REVIEW (first round), all comments are force-included regardless of
      // any prior isVisibleToCreator toggle — selection UI is disabled in that status.
      // During CLIENT_FEEDBACK the admin's per-comment selection/de-selection is respected.
      prisma.submissionComment.updateMany({
        where: { submissionId, videoId, isSentToCreator: false, isClientDraft: false, deletedAt: null },
        data: {
          forwardedByUserId: adminId,
          isSentToCreator: true,
          ...(submission.status === 'PENDING_REVIEW' && { isVisibleToCreator: true }),
        },
      }),
      // Also mark replies of those comments (excluding drafts)
      ...(parentIds.length > 0
        ? [
            prisma.submissionComment.updateMany({
              where: {
                parentId: { in: parentIds },
                isSentToCreator: false,
                isClientDraft: false,
                deletedAt: null,
              },
              data: {
                forwardedByUserId: adminId,
                isSentToCreator: true,
                ...(submission.status === 'PENDING_REVIEW' && { isVisibleToCreator: true }),
              },
            }),
          ]
        : []),
      // Create one Feedback row per unsent top-level comment so the creator
      // sees all comments. If there are no unsent comments (e.g. resending
      // status with no new content), still create a single empty Feedback for
      // back-compat with consumers that expect at least one row.
      ...(unsentTopLevelComments.length > 0
        ? unsentTopLevelComments.map((c) =>
            prisma.feedback.create({
              data: {
                submissionId,
                adminId,
                videoId,
                type: 'REQUEST',
                sentToCreator: true,
                content: '',
                submissionCommentId: c.id,
              },
            }),
          )
        : [
            prisma.feedback.create({
              data: {
                submissionId,
                adminId,
                videoId,
                type: 'REQUEST',
                sentToCreator: true,
                content: '',
                submissionCommentId: null,
              },
            }),
          ]),
      // Update submission status
      prisma.submission.update({
        where: { id: submissionId },
        data: { status: newStatus, updatedAt: new Date() },
      }),
      // Preserve CLIENT_FEEDBACK if video was previously sent to client (so it stays visible to them);
      // otherwise set to REVISION_REQUESTED (video was never sent to client)
      (() => {
        const targetVideo = submission.video?.find((v: any) => v.id === videoId);
        const clientSeenStatuses = ['SENT_TO_CLIENT', 'CLIENT_FEEDBACK', 'APPROVED'];
        const wasSeenByClient = targetVideo && clientSeenStatuses.includes(targetVideo.status);
        return prisma.video.update({
          where: { id: videoId },
          data: {
            status: wasSeenByClient ? 'CLIENT_FEEDBACK' : (contentStatus as any),
            adminId,
            feedbackAt: new Date(),
          },
        });
      })(),
    ]);

    // Socket: reuse existing v4:submission:updated event
    if (getIo()) {
      getIo().to(submission.campaign.id).emit('v4:submission:updated', {
        submissionId,
        campaignId: submission.campaign.id,
        newStatus,
        action: 'request_revision',
        updatedAt: new Date().toISOString(),
      });
    }

    // Notify creator
    const creatorId = submission.userId;
    const notification = await saveNotification({
      userId: creatorId,
      title: `📝 The client left notes on your ${submission.campaign.name} draft.`,
      message: 'Take a look',
      entity: 'Draft',
      entityId: submission.campaign.id,
      submissionId: submissionId,
    });

    if (getIo() && creatorId) {
      getIo().to(creatorId).emit('notification', notification);
    }

    console.log(`✅ V4 submission ${submissionId} feedback sent to creator by admin ${adminId}`);

    return res.status(200).json({
      message: 'Feedback sent to creator successfully',
      submissionId,
      newStatus,
    });
  } catch (error) {
    console.error('Error sending feedback to creator:', error);
    return res.status(500).json({
      message: 'Failed to send feedback to creator',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Send video feedback comments to client.
 * Creates Feedback record, transitions status to SENT_TO_CLIENT.
 * POST /api/submissions/v4/submission/:submissionId/send-to-client
 * Body: { videoId }
 */
export const sendVideoFeedbackToClient = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const { videoId } = req.body;
  const adminId = req.userId as string;

  try {
    if (!videoId) {
      return res.status(400).json({ message: 'videoId is required' });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        campaign: {
          include: { campaignAdmin: { include: { admin: { include: { user: true } } } } },
        },
        submissionType: true,
        user: true,
        video: true,
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.status !== 'PENDING_REVIEW') {
      return res.status(400).json({
        message: `Cannot send to client. Current status: ${submission.status}`,
      });
    }

    const effectiveOrigin = getEffectiveCampaignOrigin(submission.campaign);
    if (effectiveOrigin !== 'CLIENT') {
      return res.status(400).json({
        message: 'Cannot send to client for non-client campaigns',
      });
    }

    // Use status utilities for consistent status values
    const { submissionStatus: newStatus, videoStatus: contentStatus } = getNextStatusAfterAdminAction(
      'approve',
      'CLIENT',
    );

    // Find the latest comment for this video to link to Feedback
    const latestComment = await prisma.submissionComment.findFirst({
      where: { submissionId, videoId, parentId: null, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });

    // Transaction: create feedback + update statuses
    await prisma.$transaction([
      // Create backward-compat Feedback record linked to latest comment
      prisma.feedback.create({
        data: {
          submissionId,
          adminId,
          videoId,
          type: 'COMMENT',
          sentToCreator: false,
          content: '',
          submissionCommentId: latestComment?.id || null,
        },
      }),
      // Update submission status
      prisma.submission.update({
        where: { id: submissionId },
        data: { status: newStatus, updatedAt: new Date() },
      }),
      // Update only the specific video's status (not all videos for the submission)
      prisma.video.update({
        where: { id: videoId },
        data: {
          status: contentStatus as any,
          adminId,
          feedbackAt: new Date(),
        },
      }),
    ]);

    // Socket: reuse existing v4:submission:updated event
    if (getIo()) {
      getIo().to(submission.campaign.id).emit('v4:submission:updated', {
        submissionId,
        campaignId: submission.campaign.id,
        newStatus,
        action: 'approve',
        updatedAt: new Date().toISOString(),
      });
    }

    // Notify client users in parallel
    const clientUsers = submission.campaign.campaignAdmin.filter((ca: any) => ca.admin.user.role === 'client');

    await Promise.all(
      clientUsers.map(async (clientUser: any) => {
        const { title, message } = notificationDraft(submission.campaign.name, 'Admin', submission.user.name as string);
        const clientUserId = clientUser.admin.userId;

        const notification = await saveNotification({
          userId: clientUserId,
          message,
          title,
          entity: 'Draft',
          entityId: submission.campaign.id,
        });

        if (clientUserId) {
          getIo().to(clientUserId).emit('notification', notification);
        }
      }),
    );

    console.log(`✅ V4 submission ${submissionId} sent to client by admin ${adminId}`);

    return res.status(200).json({
      message: 'Feedback sent to client successfully',
      submissionId,
      newStatus,
    });
  } catch (error) {
    console.error('Error sending feedback to client:', error);
    return res.status(500).json({
      message: 'Failed to send feedback to client',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

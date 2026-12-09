import { Request, Response } from 'express';
import { PrismaClient, LogisticStatus } from '@prisma/client';
import amqplib, { ChannelModel } from 'amqplib';
import { getV4Submissions, updatePostingLink } from '../service/submissionV4Service';
import { softDeleteCommentRecord } from '../service/submissionCommentService';
import { PostingLinkUpdate } from '../types/submissionV4Types';
import { saveNotification } from './notificationController';
import { notificationDraft } from '@helper/notification';
import { saveCaptionToHistory } from '../utils/captionHistoryUtils';
import { completeLogisticService } from '@services/logisticsService';
import { selectCurrentAgreementSubmission, selectAgreementSubmissions } from '@utils/submissionAgreement';
import { getIo } from '../config/socket';
import { PostingLinkError, normalizePostingLinks, joinPostingLinksToContent } from '../utils/postingLinkValidation';
import { scheduleUrlExtractionAndFetch } from './submissionV4Controller';
import { awardXp, onSubmissionSubmitted } from '@/src/modules/gamification';
import { prisma } from '@/src/prisma/prisma';
import { emitReviewNudge } from '@modules/submission-review/submission-review.room';

// Comments the admin left out are marked as sent but stay hidden (isVisibleToCreator: false)
const isCommentVisibleToCreator = (comment: any) =>
  !comment || comment.user?.role === 'creator' || comment.isVisibleToCreator !== false;

const withCreatorVisibleComment = (feedback: any) =>
  feedback.submissionComment
    ? {
        ...feedback,
        submissionComment: {
          ...feedback.submissionComment,
          replies: (feedback.submissionComment.replies ?? []).filter(isCommentVisibleToCreator),
        },
      }
    : feedback;

const filterFeedbackForCreator = (feedback: any[]) =>
  feedback.filter((f) => isCommentVisibleToCreator(f.submissionComment)).map(withCreatorVisibleComment);

/**
 * Get creator's own V4 submissions for a campaign
 * GET /api/creator/submissions/v4?campaignId=xxx
 */
export const getMyV4Submissions = async (req: Request<{}, {}, {}, { campaignId: string }>, res: Response) => {
  const { campaignId } = req.query;
  const creatorId = req.userId;

  try {
    if (!creatorId) {
      return res.status(401).json({ message: 'You are not logged in' });
    }

    if (!campaignId) {
      return res.status(400).json({ message: 'Id is missing' });
    }

    // Verify creator has access to this campaign
    const creatorAccess = await prisma.shortListedCreator.findFirst({
      where: {
        campaignId: campaignId,
        userId: creatorId,
      },
    });

    if (!creatorAccess) {
      return res.status(403).json({
        message: 'You do not have access to this campaign or are not approved',
      });
    }

    const submissions = await getV4Submissions(campaignId as string, creatorId);

    // Map feedback to include submissionComment text and timestamp
    const mapFeedbackWithComments = (feedback: any) => ({
      ...feedback,
      content: feedback.submissionComment?.text || feedback.content,
      timestamp: feedback.submissionComment?.timestamp,
      resolved: !!feedback.submissionComment?.resolvedByUserId,
      resolvedAt: feedback.submissionComment?.resolvedAt ?? undefined,
      resolvedBy: feedback.submissionComment?.resolvedBy ?? undefined,
    });

    // Filter feedback for each submission based on submission status and type
    const submissionsWithFilteredFeedback = submissions.map((submission) => {
      let filteredFeedback = submission.feedback;
      // When content is approved or posting link is under review, return only the last two feedback entries
      // regardless of sentToCreator status
      if (submission.status === 'CLIENT_APPROVED' || submission.status === 'APPROVE_LINK') {
        filteredFeedback = submission.feedback.slice(0, 2);
      } else {
        // For other statuses, show all feedback that was sent to creator (both COMMENT and REQUEST types)
        filteredFeedback = submission.feedback.filter((feedback) => feedback.sentToCreator);
      }

      // Map feedback to include submissionComment data
      filteredFeedback = filterFeedbackForCreator(filteredFeedback).map(mapFeedbackWithComments);

      return {
        ...submission,
        feedback: filteredFeedback,
      };
    });

    const agreementSubmissions = selectAgreementSubmissions(submissionsWithFilteredFeedback);
    const groupedSubmissions = {
      agreement: selectCurrentAgreementSubmission(submissionsWithFilteredFeedback),
      agreements: agreementSubmissions,
      videos: submissionsWithFilteredFeedback.filter((s) => s.submissionType.type === 'VIDEO'),
      photos: submissionsWithFilteredFeedback.filter((s) => s.submissionType.type === 'PHOTO'),
      rawFootage: submissionsWithFilteredFeedback.filter((s) => s.submissionType.type === 'RAW_FOOTAGE'),
    };

    // Calculate overall progress
    const totalSubmissions = submissionsWithFilteredFeedback.length;

    // const completedSubmissions = submissionsWithFilteredFeedback.filter(
    //   (s) => s.status === 'APPROVED' || s.status === 'CLIENT_APPROVED' || s.status === 'POSTED',
    // ).length;

    const completedSubmissions = submissionsWithFilteredFeedback.filter((s) => {
      if (s.submissionType.type === 'AGREEMENT_FORM' && s.status === 'APPROVED') return true;
      if (s.submissionType.type === 'VIDEO' && s.status === 'POSTED') return true;
      if (s.submissionType.type === 'PHOTO' && s.status === 'POSTED') return true;
      if (s.submissionType.type === 'RAW_FOOTAGE' && s.status === 'CLIENT_APPROVED') return true;
    }).length;

    const progress = totalSubmissions > 0 ? (completedSubmissions / totalSubmissions) * 100 : 0;

    res.status(200).json({
      submissions: submissionsWithFilteredFeedback,
      grouped: groupedSubmissions,
      progress: Math.round(progress),
      total: submissionsWithFilteredFeedback.length,
      completed: completedSubmissions,
    });
  } catch (error) {
    console.error('Error getting creator v4 submissions:', error);
    res.status(500).json({
      message: 'Failed to get your submissions',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Submit content for creator's V4 submission with file upload
 * POST /api/creator/submissions/v4/submit-content
 */
export const submitMyV4Content = async (req: Request, res: Response) => {
  let submissionId: string, caption: string;
  const files = req.files as any;
  const creatorId = req.userId;

  try {
    // Parse JSON data from form data
    let isSelectiveUpdate = false;
    let caption = '';
    let keepExistingPhotos: { id: string; url: string }[] = [];
    let keepExistingRawFootages: { id: string; url: string }[] = [];
    let photosToRemove: string[] = []; // Array of photo IDs to be removed

    try {
      const parsedData = JSON.parse(req.body.data);
      submissionId = parsedData.submissionId;
      caption = parsedData.caption;
      isSelectiveUpdate = parsedData.isSelectiveUpdate || false;
      keepExistingPhotos = parsedData.keepExistingPhotos || [];
      keepExistingRawFootages = parsedData.keepExistingRawFootages || [];
      photosToRemove = parsedData.photosToRemove || []; // Handle photos to be removed
    } catch (parseError) {
      console.error('V4 submit-content JSON parse error:', parseError);
      return res.status(400).json({ message: 'Invalid request data format' });
    }

    if (!submissionId) {
      return res.status(400).json({ message: 'submissionId is required' });
    }

    console.log(`Creator ${creatorId} submitting content V4 for submission ${submissionId}`);

    // Verify this submission belongs to the creator
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        user: true,
        submissionType: true,
        campaign: {
          include: {
            campaignAdmin: {
              include: {
                admin: {
                  include: { user: true },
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

    if (submission.userId !== creatorId) {
      return res.status(403).json({
        message: 'You can only submit content for your own submissions',
      });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Check if submission is in a state that allows content updates
    const allowedStatuses = ['IN_PROGRESS', 'CHANGES_REQUIRED', 'REJECTED', 'NOT_STARTED', 'CLIENT_FEEDBACK'];

    if (!allowedStatuses.includes(submission.status)) {
      return res.status(400).json({
        message: `Cannot submit content. Current status: ${submission.status}`,
      });
    }

    // Normalize express-fileupload file shapes (single object or array)
    const uploadedVideos = Array.isArray(files?.videos) ? files.videos : files?.videos ? [files.videos] : [];

    const uploadedPhotos = Array.isArray(files?.photos) ? files.photos : files?.photos ? [files.photos] : [];

    const uploadedRawFootages = Array.isArray(files?.rawFootages)
      ? files.rawFootages
      : files?.rawFootages
        ? [files.rawFootages]
        : [];

    const hasUploadedFiles = uploadedVideos.length > 0 || uploadedPhotos.length > 0 || uploadedRawFootages.length > 0;

    const existingMediaCount =
      (submission.video?.length || 0) + (submission.photos?.length || 0) + (submission.rawFootages?.length || 0);

    // For v4, we require at least some content based on submission type
    if (!hasUploadedFiles && existingMediaCount === 0) {
      return res.status(400).json({ message: 'Please upload at least one file before submitting for review.' });
    }

    // Save current caption to history before updating
    await saveCaptionToHistory(submissionId, caption, creatorId!, 'creator');

    // Update submission caption
    await prisma.submission.update({
      where: { id: submissionId },
      data: {
        caption: caption || null,
      },
    });

    // Handle photo removal if requested
    if (photosToRemove.length > 0) {
      // Delete the photos from the database
      await prisma.photo.deleteMany({
        where: {
          id: { in: photosToRemove },
          submissionId: submissionId,
        },
      });
    }

    // V4 Photo Additive System: Never delete existing photos, only add new ones
    const isResubmission = ['CHANGES_REQUIRED', 'REJECTED'].includes(submission.status);

    // Handle raw footage replacement for V4 resubmissions
    if (isResubmission) {
      // ✅ Run regardless of new files
      // Check if we have raw footages to manage (either keeping some or uploading new ones)
      const hasRawFootageChanges =
        uploadedRawFootages.length > 0 || (isSelectiveUpdate && keepExistingRawFootages.length > 0);

      if (hasRawFootageChanges) {
        if (isSelectiveUpdate && keepExistingRawFootages.length >= 0) {
          const existingRawFootageIds = submission.rawFootages?.map((rawFootage) => rawFootage.id) || [];
          const keepRawFootageIds = keepExistingRawFootages.map((rawFootage) => rawFootage.id);
          const rawFootagesToDelete = existingRawFootageIds.filter((id) => !keepRawFootageIds.includes(id));

          console.log(
            `🎬 V4 Controller - Selective update: keeping ${keepRawFootageIds.length} raw footages, deleting ${rawFootagesToDelete.length} raw footages`,
          );
          console.log(`🎬 V4 Controller - Raw footages to keep:`, keepRawFootageIds);
          console.log(`🎬 V4 Controller - Raw footages to delete:`, rawFootagesToDelete);

          if (rawFootagesToDelete.length > 0) {
            await prisma.rawFootage.deleteMany({
              where: {
                id: { in: rawFootagesToDelete },
                submissionId: submissionId,
              },
            });
            console.log(`🎬 V4 Controller - Selectively deleted ${rawFootagesToDelete.length} raw footages`);
          }
        } else if (uploadedRawFootages.length > 0) {
          // Full replacement: delete all existing raw footages (original behavior)
          console.log(
            `🎬 V4 Controller - Full replacement detected, deleting ${submission.rawFootages?.length || 0} existing raw footages`,
          );

          if (submission.rawFootages?.length > 0) {
            await prisma.rawFootage.deleteMany({
              where: {
                submissionId: submissionId,
              },
            });
            console.log(`🎬 V4 Controller - Deleted ${submission.rawFootages.length} existing raw footages`);
          }
        }
      }
    }

    // Build local file paths and enqueue processing job
    let amqp: ChannelModel | null = null;
    let channel: amqplib.Channel | null = null;

    const filePaths = new Map();

    // Handle videos (compress later in worker)
    if (uploadedVideos.length) {
      filePaths.set('video', []);
      for (const video of uploadedVideos) {
        const uploadTs = Date.now();
        const videoPath = `/tmp/${submissionId}_${uploadTs}_${video.name}`;
        await video.mv(videoPath);
        const baseName = video.name.replace(/\.[^/.]+$/, '');
        filePaths.get('video').push({
          inputPath: videoPath,
          outputPath: `/tmp/${submissionId}_${uploadTs}_${baseName}_compressed.mp4`,
          fileName: `${submissionId}_${uploadTs}_${video.name}`,
          originalName: video.name,
        });
      }
    }

    // Handle photos
    if (uploadedPhotos.length) {
      filePaths.set('photos', []);
      for (const photo of uploadedPhotos) {
        const photoPath = `/tmp/${submissionId}_${photo.name}`;
        await photo.mv(photoPath);
        filePaths.get('photos').push(photoPath);
      }
    }

    // Handle raw footages
    if (uploadedRawFootages.length) {
      filePaths.set('rawFootages', []);
      for (const rawFootage of uploadedRawFootages) {
        const rawFootagePath = `/tmp/${submissionId}_${rawFootage.name}`;
        try {
          await rawFootage.mv(rawFootagePath);
          filePaths.get('rawFootages').push(rawFootagePath);
        } catch (err) {
          console.error('Failed to move raw footage file:', err);
          // skip failed file move - continues processing other files
        }
      }
    }

    // Calculate if raw footages were removed
    const hasRawFootageRemoval =
      isResubmission && isSelectiveUpdate && keepExistingRawFootages.length < (submission.rawFootages?.length || 0);

    // Check if there are meaningful changes that warrant status update
    const hasMeaningfulChanges =
      hasUploadedFiles ||
      photosToRemove.length > 0 || // photos removed
      hasRawFootageRemoval || // raw footages removed
      (isResubmission && isSelectiveUpdate && keepExistingPhotos.length !== (submission.photos?.length || 0)) ||
      (caption && caption.trim() !== (submission.caption || '').trim());

    // Determine if async processing (worker) is needed
    const hasAsyncProcessing = uploadedVideos.length > 0 || uploadedPhotos.length > 0 || uploadedRawFootages.length > 0;

    // Update submission status based on whether async processing is pending
    if (hasMeaningfulChanges) {
      // If async files are queued, set IN_PROGRESS — worker will set PENDING_REVIEW after processing
      // If only sync changes (caption edit, photo/raw footage removal), set PENDING_REVIEW immediately
      const newStatus = hasAsyncProcessing ? 'IN_PROGRESS' : 'PENDING_REVIEW';

      await prisma.submission.update({
        where: { id: submissionId },
        data: {
          status: newStatus,
          updatedAt: new Date(),
        },
      });

      if (newStatus === 'PENDING_REVIEW') {
        onSubmissionSubmitted({
          submissionId,
          userId: submission.userId,
          campaignId: submission.campaignId,
          submissionType: submission.submissionType?.type,
        });
      }

      // Auto-resolve all unresolved comments when creator submits new content
      await prisma.submissionComment.updateMany({
        where: { submissionId, resolvedAt: null },
        data: { resolvedAt: new Date(), resolvedByUserId: creatorId },
      });

      // Always trigger worker if there are changes (new files OR photos to remove)
      const hasNewFiles = uploadedVideos.length > 0 || uploadedPhotos.length > 0 || uploadedRawFootages.length > 0;
      const hasPhotosToRemove = photosToRemove.length > 0;

      if (hasNewFiles || hasPhotosToRemove) {
        try {
          amqp = await amqplib.connect(process.env.RABBIT_MQ!);
          channel = await amqp?.createChannel();
          await channel?.assertQueue('draft', { durable: true });

          const payload = {
            userid: creatorId,
            submissionId,
            campaignId: submission.campaignId,
            folder: submission.submissionType.type,
            caption,
            admins: submission.campaign.campaignAdmin,
            filePaths: Object.fromEntries(filePaths),
            // V4 specific flags
            isV4: true,
            submissionType: submission.submissionType.type,
            // Add existing media info for worker to preserve
            existingMedia: {
              videos: submission.video?.map((v) => ({ id: v.id, status: v.status })) || [],
              photos: submission.photos?.map((p) => ({ id: p.id, status: p.status })) || [],
              rawFootages: submission.rawFootages?.map((r) => ({ id: r.id, status: r.status })) || [],
            },
            // V4 Additive System: Always preserve existing media, never replace
            preserveExistingMedia: true,
            // Include photos to remove for worker processing
            photosToRemove: photosToRemove,
          };

          channel?.sendToQueue('draft', Buffer.from(JSON.stringify(payload)), { persistent: true });
        } finally {
          if (channel) await channel.close();
          if (amqp) await amqp.close();
        }
      }

      // Emit socket event for real-time updates

      if (getIo()) {
        getIo()
          .to(submission.campaignId)
          .emit('v4:content:submitted', {
            submissionId,
            campaignId: submission.campaignId,
            hasVideo: uploadedVideos.length > 0,
            hasPhotos: uploadedPhotos.length > 0,
            hasRawFootage: uploadedRawFootages.length > 0,
            hasPhotoRemoval: photosToRemove.length > 0,
            hasRawFootageRemoval,
            submittedAt: new Date().toISOString(),
            creatorId,
            newStatus,
          });
        emitReviewNudge(submissionId, 'v4:content:submitted', { newStatus });
        // Also emit v4:submission:updated so admin listeners that only subscribe
        // to status-change events (separate from content-submitted) refresh too.
        getIo().to(submission.campaignId).emit('v4:submission:updated', {
          submissionId,
          campaignId: submission.campaignId,
          newStatus,
          creatorId,
          action: 'creator_submitted',
          updatedAt: new Date().toISOString(),
        });
        // Also emit v4:submission:updated so admin listeners that only subscribe
        // to status-change events (separate from content-submitted) refresh too.
        getIo().to(submission.campaignId).emit('v4:submission:updated', {
          submissionId,
          campaignId: submission.campaignId,
          newStatus,
          creatorId,
          action: 'creator_submitted',
          updatedAt: new Date().toISOString(),
        });
      }

      console.log(
        `📤 Creator ${creatorId} submitted V4 content changes for submission ${submissionId}, status updated to ${newStatus}`,
      );
    }

    // Update individual photo statuses to PENDING when resubmitting
    if (hasMeaningfulChanges && submission.photos && submission.photos.length > 0) {
      // Get all photo IDs that are NOT being removed
      const remainingPhotoIds = submission.photos
        .filter((photo) => !photosToRemove.includes(photo.id))
        .map((photo) => photo.id);

      if (remainingPhotoIds.length > 0) {
        await prisma.photo.updateMany({
          where: {
            id: { in: remainingPhotoIds },
            submissionId: submissionId,
          },
          data: {
            status: 'PENDING',
            feedbackAt: null, // Clear previous feedback timestamp
          },
        });
        console.log(`📸 Updated ${remainingPhotoIds.length} photo statuses to PENDING`);
      }
    }

    // Update individual raw footage statuses to PENDING when resubmitting
    if (hasMeaningfulChanges && isResubmission && isSelectiveUpdate) {
      const keepRawFootageIds = keepExistingRawFootages.map((rf) => rf.id);

      if (keepRawFootageIds.length > 0) {
        await prisma.rawFootage.updateMany({
          where: {
            id: { in: keepRawFootageIds },
            submissionId: submissionId,
          },
          data: {
            status: 'PENDING',
            feedbackAt: null, // Clear previous feedback timestamp
          },
        });
        console.log(`🎬 Updated ${keepRawFootageIds.length} raw footage statuses to PENDING`);
      }
    }

    const adminUsers = submission.campaign.campaignAdmin.filter(
      (ca) => ca.admin.user.role === 'admin' || ca.admin.user.role === 'superadmin',
    );

    for (const adminUser of adminUsers) {
      const { title, message } = notificationDraft(submission.campaign.name, 'Admin', submission.user.name as string);
      const adminUserId = adminUser.admin.userId;

      const notification = saveNotification({
        userId: adminUserId,
        message: message,
        title: title,
        entity: 'Draft',
        entityId: submission.campaign.id,
      });

      if (adminUserId) {
        getIo().to(adminUserId).emit('notification', notification);
      }
    }

    let currentStatus: LogisticStatus | undefined;

    try {
      const logistic = await prisma.logistic.findFirst({
        where: {
          campaignId: submission.campaignId,
          creatorId: submission.userId,
        },
      });

      if (!logistic) {
        console.warn(
          `📦 No logistic found for submission ${submissionId} (campaign ${submission.campaignId}, creator ${submission.userId}) — nothing to complete`,
        );
      } else {
        currentStatus = logistic.status;

        const updatedLogistic = await completeLogisticService(logistic.id, 'COMPLETED');
        currentStatus = updatedLogistic.status;

        console.log(
          `📦 Logistic ${logistic.id} ${logistic.status} → ${updatedLogistic.status} for submission ${submissionId}`,
        );
      }
    } catch (error) {
      console.error(
        `📦 Failed to complete logistic for submission ${submissionId} (campaign ${submission.campaignId}, creator ${submission.userId}) — submission itself succeeded; reconciliation cron will retry:`,
        error,
      );
    }

    res.status(200).json({
      message: 'Content submitted successfully and is being processed',
      submissionId,
      filesUploaded: {
        videos: uploadedVideos.length,
        photos: uploadedPhotos.length,
        rawFootages: uploadedRawFootages.length,
      },
      logisticStatus: currentStatus,
    });
  } catch (error) {
    console.error('Error submitting creator v4 content:', error);
    res.status(500).json({
      message: 'Failed to submit content',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Update posting link for creator's approved V4 submission
 * PUT /api/creator/submissions/v4/posting-link
 */
export const updateMyPostingLink = async (req: Request, res: Response) => {
  const { submissionId, postingLinks } = req.body as PostingLinkUpdate;
  const creatorId = req.userId;

  try {
    if (!creatorId) {
      return res.status(401).json({ message: 'You are not logged in' });
    }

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

    // Verify this submission belongs to the creator
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: {
          select: { campaignType: true },
        },
      },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }

    if (submission.userId !== creatorId) {
      return res.status(403).json({
        message: 'You can only update posting links for your own submissions',
      });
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

    const result = await updatePostingLink(submissionId, normalizedLinks);

    void awardXp({
      userId: creatorId,
      actionCode: 'posting_link_submitted',
      sourceId: submissionId,
      metadata: { submissionId, campaignId: submission.campaignId },
    });

    scheduleUrlExtractionAndFetch(submissionId, joinPostingLinksToContent(normalizedLinks));

    // Emit socket event for real-time updates

    if (getIo()) {
      getIo().to(submission.campaignId).emit('v4:posting:updated', {
        submissionId,
        campaignId: submission.campaignId,
        postingLinks: normalizedLinks,
        updatedAt: new Date().toISOString(),
        creatorId,
      });
    }

    console.log(`🔗 Creator ${creatorId} updated posting link(s) for v4 submission ${submissionId}`);

    res.status(200).json({
      message: 'Posting link updated successfully',
      submission: result,
    });
  } catch (error) {
    console.error('Error updating creator posting link:', error);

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

/**
 * Get detailed view of creator's specific V4 submission
 * GET /api/creator/submissions/v4/:submissionId
 */
export const getMySubmissionDetails = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const creatorId = req.userId;

  try {
    if (!creatorId) {
      return res.status(401).json({ message: 'You are not logged in' });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: {
          select: {
            id: true,
            name: true,
            description: true,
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
          },
          orderBy: {
            createdAt: 'desc',
          },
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
              },
            },
            submissionComment: {
              include: {
                replies: {
                  where: { deletedAt: null },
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

    if (submission.userId !== creatorId) {
      return res.status(403).json({
        message: 'You can only view your own submissions',
      });
    }

    if (submission.submissionVersion !== 'v4') {
      return res.status(400).json({ message: 'Not a v4 submission' });
    }

    // Clear the "NEW" badge on first view.
    if (!submission.viewedAt) {
      submission.viewedAt = new Date();
      await prisma.submission.update({
        where: { id: submissionId },
        data: { viewedAt: submission.viewedAt },
      });
    }

    // Filter feedback based on submission status and type
    let filteredFeedback = submission.feedback;

    if (submission.status === 'CLIENT_APPROVED' || submission.status === 'APPROVE_LINK') {
      filteredFeedback = submission.feedback.slice(0, 2);
    } else {
      filteredFeedback = submission.feedback.filter(
        (feedback) => feedback.sentToCreator && (feedback.type === 'REQUEST' || feedback.type === 'COMMENT'),
      );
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
    filteredFeedback = filterFeedbackForCreator(filteredFeedback).map(mapFeedbackReplies);

    // Add creator-friendly status mapping
    const getCreatorStatus = (status: string) => {
      switch (status) {
        case 'PENDING_REVIEW':
          return 'In Review';
        case 'IN_PROGRESS':
          return 'In Progress';
        case 'APPROVED':
          return 'Approved';
        case 'CLIENT_APPROVED':
          return 'Approved';
        case 'APPROVE_LINK':
          return 'In Review';
        case 'REJECTED':
          return 'Changes Required';
        case 'CHANGES_REQUIRED':
          return 'Changes Required';
        case 'SENT_TO_CLIENT':
          return 'In Review';
        case 'CLIENT_FEEDBACK':
          return 'In Review';
        default:
          return status;
      }
    };

    const submissionWithCreatorStatus = {
      ...submission,
      feedback: filteredFeedback,
      creatorStatus: getCreatorStatus(submission.status),
    };

    console.log(`🔍 Creator ${creatorId} viewed details for v4 submission ${submissionId}`);

    res.status(200).json({ submission: submissionWithCreatorStatus });
  } catch (error) {
    console.error('Error getting creator submission details:', error);
    res.status(500).json({
      message: 'Failed to get submission details',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Clear the "NEW" badge on a submission (e.g. an additional agreement round) without
 * fetching its full detail — for list-row expand.
 */
export const markSubmissionViewed = async (req: Request, res: Response) => {
  const { submissionId } = req.params;
  const creatorId = req.userId;

  try {
    if (!creatorId) {
      return res.status(401).json({ message: 'You are not logged in' });
    }

    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      select: { id: true, userId: true, viewedAt: true },
    });

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found' });
    }
    if (submission.userId !== creatorId) {
      return res.status(403).json({ message: 'You can only view your own submissions' });
    }

    if (!submission.viewedAt) {
      await prisma.submission.update({
        where: { id: submissionId },
        data: { viewedAt: new Date() },
      });
    }

    return res.status(200).json({ message: 'Marked as viewed' });
  } catch (error) {
    console.error('Error marking submission as viewed:', error);
    return res.status(500).json({
      message: 'Failed to mark submission as viewed',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Create a reply for a feedback item (creator)
 * POST /api/creator/submissions/v4/feedback/:feedbackId/replies
 * Uses SubmissionComment; creator reply is stored as a reply under the feedback's root comment.
 */
export const createMyFeedbackReply = async (req: Request, res: Response) => {
  const { feedbackId } = req.params;
  const creatorId = req.userId;
  const { content } = req.body as { content?: string };

  try {
    if (!creatorId) return res.status(401).json({ message: 'You are not logged in' });
    if (!feedbackId) return res.status(400).json({ message: 'feedbackId is required' });
    if (!content || !content.trim()) return res.status(400).json({ message: 'content is required' });

    const feedback = await prisma.feedback.findUnique({
      where: { id: feedbackId },
      select: {
        id: true,
        submissionId: true,
        submissionCommentId: true,
        adminId: true,
        content: true,
        videoId: true,
        submission: {
          select: {
            id: true,
            userId: true,
          },
        },
      },
    });

    if (!feedback) return res.status(404).json({ message: 'Feedback not found' });
    if (!feedback.submission || feedback.submission.userId !== creatorId) {
      return res.status(403).json({ message: 'You can only reply to feedback on your own submissions' });
    }

    let rootCommentId = feedback.submissionCommentId;
    if (!rootCommentId) {
      const rootComment = await prisma.submissionComment.create({
        data: {
          submissionId: feedback.submissionId,
          userId: feedback.adminId,
          text: feedback.content ?? '',
          timestamp: null,
          videoId: feedback.videoId ?? undefined,
        },
      });
      rootCommentId = rootComment.id;
      await prisma.feedback.update({
        where: { id: feedbackId },
        data: { submissionCommentId: rootCommentId },
      });
    }

    const reply = await prisma.submissionComment.create({
      data: {
        submissionId: feedback.submissionId,
        userId: creatorId,
        text: content.trim(),
        parentId: rootCommentId,
        timestamp: null,
        videoId: feedback.videoId ?? undefined,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            role: true,
            photoURL: true,
          },
        },
        submission: { select: { campaignId: true } },
      },
    });

    // Mirror createComment's emit so the admin webapp updates live.
    const campaignId = reply.submission?.campaignId;
    if (getIo() && campaignId) {
      getIo()
        .to(campaignId)
        .emit('v4:comment:reply:added', {
          submissionId: feedback.submissionId,
          videoId: feedback.videoId ?? null,
          campaignId,
          comment: reply,
          parentCommentId: rootCommentId,
        });
    }

    return res.status(201).json({
      reply: {
        id: reply.id,
        content: reply.text,
        createdAt: reply.createdAt,
        user: reply.user,
      },
    });
  } catch (error) {
    console.error('Error creating feedback reply:', error);
    return res.status(500).json({
      message: 'Failed to create feedback reply',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Creator deletes their own reply.
 * DELETE /api/creator/submissions/v4/comments/:commentId
 */
export const deleteMyReply = async (req: Request, res: Response) => {
  const { commentId } = req.params;
  const creatorId = req.userId as string;

  try {
    if (!creatorId) return res.status(401).json({ error: 'Not logged in' });

    const comment = await prisma.submissionComment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        userId: true,
        parentId: true,
        submissionId: true,
        videoId: true,
        deletedAt: true,
        submission: { select: { campaignId: true } },
      },
    });

    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    if (comment.deletedAt) return res.status(200).json({ success: true });
    if (comment.userId !== creatorId) {
      return res.status(403).json({ error: 'You can only delete your own replies' });
    }
    if (!comment.parentId) {
      return res.status(403).json({ error: 'Cannot delete top-level comments' });
    }

    const deleteCampaignId = comment.submission?.campaignId;

    // Soft delete, so the admin thread shows "Message deleted" where the reply was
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
    return res.status(500).json({ error: 'Failed to delete reply' });
  }
};

/**
 * Get creator's campaign overview with submission summary
 * GET /api/creator/submissions/v4/campaign-overview?campaignId=xxx
 */
export const getMyCampaignOverview = async (req: Request, res: Response) => {
  const { campaignId } = req.query;
  const creatorId = req.userId;

  try {
    if (!creatorId) {
      return res.status(401).json({ message: 'You are not logged in' });
    }

    if (!campaignId) {
      return res.status(400).json({ message: 'campaignId is required' });
    }

    // Get campaign details and creator status
    const shortlistedCreator = await prisma.shortListedCreator.findFirst({
      where: {
        campaignId: campaignId as string,
        userId: creatorId,
      },
    });

    if (!shortlistedCreator) {
      return res.status(404).json({
        message: 'Campaign not found or you are not assigned to this campaign',
      });
    }

    // Get campaign details separately
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId as string },
      select: {
        id: true,
        name: true,
        description: true,
        submissionVersion: true,
      },
    });

    // Get submission summary
    const submissions = await getV4Submissions(campaignId as string, creatorId);

    const agreementSubmissions = selectAgreementSubmissions(submissions);
    const agreementSubmission = agreementSubmissions[agreementSubmissions.length - 1];
    const isAgreementApproved = agreementSubmissions.some(
      (a) => a.status === 'APPROVED' || a.status === 'CLIENT_APPROVED',
    );

    // Filter out agreement form from summary calculations (only count content submissions)
    const contentSubmissions = submissions.filter((s) => s.submissionType.type !== 'AGREEMENT_FORM');

    // Calculate progress and requirements
    const submissionSummary = {
      total: contentSubmissions.length,
      completed: contentSubmissions.filter((s) => s.status === 'APPROVED' || s.status === 'CLIENT_APPROVED').length,
      inReview: contentSubmissions.filter(
        (s) => s.status === 'PENDING_REVIEW' || s.status === 'SENT_TO_CLIENT' || s.status === 'APPROVE_LINK',
      ).length,
      needsChanges: contentSubmissions.filter((s) => s.status === 'CHANGES_REQUIRED' || s.status === 'REJECTED').length,
      inProgress: contentSubmissions.filter((s) => s.status === 'IN_PROGRESS').length,
    };

    const progress =
      submissionSummary.total > 0 ? Math.round((submissionSummary.completed / submissionSummary.total) * 100) : 0;

    console.log(`📊 Creator ${creatorId} viewed campaign overview for ${campaignId}`);

    res.status(200).json({
      campaign,
      creatorStatus: 'APPROVED', // ShortListedCreator doesn't have status field, so they're approved if they exist
      agreementStatus: agreementSubmission?.status || null,
      isAgreementApproved,
      agreements: agreementSubmissions,
      submissions: submissionSummary,
      progress,
      isComplete: progress === 100,
    });
  } catch (error) {
    console.error('Error getting creator campaign overview:', error);
    res.status(500).json({
      message: 'Failed to get campaign overview',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

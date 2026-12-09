import { Prisma } from '@prisma/client';
import { V4SubmissionCreateData } from '../types/submissionV4Types';
import { saveCaptionToHistory } from '../utils/captionHistoryUtils';
import {
  MAX_POSTING_LINKS,
  PostingLinkError,
  normalizePostingLink,
  joinPostingLinksToContent,
} from '../utils/postingLinkValidation';
import { buildRoundVideoRanges, roundForContentOrder } from './submissionV4CompletionService';
import { onSubmissionSubmitted } from '@/src/modules/gamification';
import { prisma } from '@/src/prisma/prisma';

/** Max video versions returned in V4 list/detail APIs (newest first). Older rows stay in DB. */
export const V4_ACTIVE_VIDEO_VERSIONS_LIMIT = 3;

/**
 * Create V4 submissions for an approved creator
 * This function is now mainly for consistency - actual content submissions
 * are created when the agreement is approved via createContentSubmissionsAfterAgreement
 */
export const createV4SubmissionsForCreator = async (data: V4SubmissionCreateData) => {
  const { campaignId, userId } = data;

  try {
    console.log(`🔄 V4 submission creation requested for user ${userId} in campaign ${campaignId}`);
    console.log(`ℹ️  Content submissions will be created when agreement is approved`);

    // Return empty result since we don't create any submissions here anymore
    // Content submissions are created via createContentSubmissionsAfterAgreement
    return { count: 0 };
  } catch (error) {
    console.error('Error in v4 submission creation:', error);
    throw error;
  }
};

/**
 * Get V4 submissions for a campaign and user
 * Also includes AGREEMENT_FORM submissions from v3 campaigns
 */
export const getV4Submissions = async (campaignId: string, userId?: string) => {
  try {
    const baseWhereClause: any = {
      campaignId,
    };

    if (userId) {
      baseWhereClause.userId = userId;
    }

    // Get v4 submissions
    const v4Submissions = await prisma.submission.findMany({
      where: {
        ...baseWhereClause,
        submissionVersion: 'v4',
        campaign: {
          submissionVersion: 'v4',
        },
      },
      include: {
        submissionType: true,
        campaign: {
          select: {
            id: true,
            name: true,
            campaignType: true,
          },
        },
        admin: {
          select: {
            userId: true,
            user: {
              select: {
                name: true,
              },
            },
            role: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            status: true,
            photoURL: true,
            creator: {
              select: {
                instagram: true,
                tiktok: true,
                instagramUser: { select: { username: true } },
                tiktokUser: { select: { username: true } },
                discoveryProfiles: { select: { platform: true, handle: true } },
              },
            },
            shortlisted: {
              where: { campaignId },
              select: { selectedPlatform: true },
            },
          },
        },
        video: {
          select: {
            id: true,
            url: true,
            thumbnailUrl: true,
            status: true,
            feedback: true,
            reasons: true,
            feedbackAt: true,
            feedbackDeadline: true,
            createdAt: true,
            adminId: true,
            resubmittedFromId: true,
            admin: {
              select: {
                id: true,
                name: true,
              },
            },
            uploadSession: {
              select: {
                id: true,
                status: true,
              },
            },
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
            createdAt: true,
          },
        },
        rawFootages: {
          select: {
            id: true,
            url: true,
            thumbnailUrl: true,
            status: true,
            feedback: true,
            reasons: true,
            feedbackAt: true,
            createdAt: true,
            adminId: true,
            admin: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        feedback: {
          include: {
            admin: {
              select: {
                id: true,
                name: true,
                role: true,
                photoURL: true,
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
        } as any,
      },
      orderBy: [
        {
          submissionType: {
            type: 'asc',
          },
        },
        {
          contentOrder: 'asc',
        },
        {
          createdAt: 'asc',
        },
      ],
    });

    // Also get AGREEMENT_FORM submissions from v3 campaigns (needed for approval check)
    // Only fetch AGREEMENT_FORM that are NOT already in v4Submissions (to avoid duplicates)
    const v4SubmissionIds = new Set(v4Submissions.map((s) => s.id));

    const agreementSubmissions = await prisma.submission.findMany({
      where: {
        ...baseWhereClause,
        submissionType: {
          type: 'AGREEMENT_FORM',
        },
      },
      include: {
        submissionType: true,
        campaign: {
          select: {
            id: true,
            name: true,
            campaignType: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            status: true,
            photoURL: true,
          },
        },
        feedback: {
          include: {
            admin: {
              select: {
                id: true,
                name: true,
                role: true,
                photoURL: true,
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
        } as any,
      },
    });

    // Filter out any AGREEMENT_FORM submissions that are already in v4Submissions to prevent duplicates
    const uniqueAgreementSubmissions = agreementSubmissions.filter((s) => !v4SubmissionIds.has(s.id));

    // Combine both sets of submissions (now without duplicates)
    const allSubmissions = [...v4Submissions, ...uniqueAgreementSubmissions];

    // Map feedback.replies from SubmissionComment to same shape as old FeedbackReply (content, user, createdAt)
    // Also map the main comment's text and timestamp to the feedback
    const mapFeedbackReplies = (feedback: any) => ({
      ...feedback,
      // Map the main comment's text and timestamp to the feedback
      content: feedback.submissionComment?.text || feedback.content,
      timestamp: feedback.submissionComment?.timestamp,
      replies: (feedback.submissionComment?.replies ?? []).map((r: any) => ({
        id: r.id,
        content: r.text,
        createdAt: r.createdAt,
        user: r.user,
      })),
    });

    allSubmissions.forEach((s: any) => {
      if (s.feedback) s.feedback = s.feedback.map(mapFeedbackReplies);
    });

    // Sort combined submissions
    allSubmissions.sort((a: any, b: any) => {
      // Agreement forms first, then by type, then by content order
      if (a.submissionType.type === 'AGREEMENT_FORM' && b.submissionType.type !== 'AGREEMENT_FORM') {
        return -1;
      }
      if (b.submissionType.type === 'AGREEMENT_FORM' && a.submissionType.type !== 'AGREEMENT_FORM') {
        return 1;
      }

      const typeComparison = a.submissionType.type.localeCompare(b.submissionType.type);
      if (typeComparison !== 0) return typeComparison;

      const orderA = a.contentOrder || 0;
      const orderB = b.contentOrder || 0;
      return orderA - orderB;
    });

    // Tag each VIDEO with its agreement round and that round's approval state, so a creator
    // can't act on round 2's videos before round 2 is signed (round 1 stays unaffected).
    if (userId) {
      const [agreements, shortlisted] = await Promise.all([
        prisma.creatorAgreement.findMany({
          where: { campaignId, userId, isSent: true },
          orderBy: { round: 'asc' },
          select: { round: true, videoCount: true },
        }),
        prisma.shortListedCreator.findFirst({
          where: { campaignId, userId },
          select: { ugcVideos: true },
        }),
      ]);

      const videoRoundRanges = buildRoundVideoRanges(agreements, shortlisted?.ugcVideos);

      const agreementStatusByRound = new Map<number, string>();
      allSubmissions.forEach((s: any) => {
        if (s.submissionType.type === 'AGREEMENT_FORM') {
          agreementStatusByRound.set(s.contentOrder ?? 1, s.status);
        }
      });

      allSubmissions.forEach((s: any) => {
        if (s.submissionType.type === 'VIDEO') {
          const round = roundForContentOrder(videoRoundRanges, s.contentOrder);
          const status = agreementStatusByRound.get(round);
          s.round = round;
          s.isRoundApproved = status === 'APPROVED' || status === 'CLIENT_APPROVED';
        }
      });
    }

    return allSubmissions;
  } catch (error) {
    console.error('Error getting v4 submissions:', error);
    throw error;
  }
};

/**
 * What SubmissionViewer reads for one submission. Shared by the campaign overview (admin)
 * and the public review link, so both render the same shape. `campaignId` scopes the
 * creator's shortlist row.
 */
export const v4OverviewSubmissionSelect = (campaignId: string) =>
  ({
    id: true,
    status: true,
    caption: true,
    content: true,
    videos: true,
    contentOrder: true,
    submissionDate: true,
    submissionType: { select: { type: true } },
    campaign: { select: { id: true, name: true, campaignType: true } },
    // Set when an admin added the posting link on the creator's behalf
    admin: { select: { userId: true, user: { select: { name: true } } } },
    user: {
      select: {
        id: true,
        name: true,
        photoURL: true,
        creator: {
          select: {
            instagram: true,
            tiktok: true,
            instagramUser: { select: { username: true } },
            tiktokUser: { select: { username: true } },
            discoveryProfiles: { select: { platform: true, handle: true } },
          },
        },
        shortlisted: {
          where: { campaignId },
          select: { selectedPlatform: true },
        },
      },
    },
    video: {
      select: {
        id: true,
        url: true,
        thumbnailUrl: true,
        status: true,
        feedback: true,
        feedbackDeadline: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' as const },
      take: V4_ACTIVE_VIDEO_VERSIONS_LIMIT,
    },
    photos: { select: { id: true, url: true, status: true, createdAt: true } },
    rawFootages: { select: { id: true, url: true, thumbnailUrl: true, status: true, createdAt: true } },
    feedback: {
      where: { type: 'REQUEST', admin: { role: 'client' } },
      select: { type: true, reasons: true, admin: { select: { role: true } } },
      orderBy: { createdAt: 'desc' as const },
      take: 1,
    },
  }) satisfies Prisma.SubmissionSelect;

/**
 * Lean list for the admin creator-submissions UI: content submissions (videos, photos, raw
 * footage) of creators whose agreement is approved, with only what the cards and viewer render. Agreement
 * forms and feedback history are left out; the viewer reads history from the comment threads.
 */
export const getV4CampaignOverview = async (campaignId: string) => {
  try {
    return await prisma.submission.findMany({
      where: {
        campaignId,
        submissionVersion: 'v4',
        campaign: { submissionVersion: 'v4' },
        submissionType: { type: { in: ['VIDEO', 'PHOTO', 'RAW_FOOTAGE'] } },
        // Creators show up only once their agreement has been approved
        user: {
          submission: {
            some: { campaignId, status: 'APPROVED', submissionType: { type: 'AGREEMENT_FORM' } },
          },
        },
      },
      select: v4OverviewSubmissionSelect(campaignId),
      orderBy: [{ submissionType: { type: 'asc' } }, { contentOrder: 'asc' }, { createdAt: 'asc' }],
    });
  } catch (error) {
    console.error('Error getting v4 campaign overview:', error);
    throw error;
  }
};

export const updatePostingLink = async (submissionId: string, postingLinks: string[], adminId?: string) => {
  try {
    // Verify submission is approved and v4
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: {
          select: { campaignType: true },
        },
        video: {
          select: { status: true },
          orderBy: { createdAt: 'desc' as const },
        },
      },
    });

    if (!submission) {
      throw new Error('Submission not found');
    }

    if (submission.submissionVersion !== 'v4') {
      throw new Error('Not a v4 submission');
    }

    // Check if campaign type allows posting links
    if (submission.campaign?.campaignType === 'ugc') {
      throw new PostingLinkError('Posting links are not required for UGC (No posting) campaigns');
    }

    // Check if posting link can be added based on approval status.
    // Only VIDEO submissions have Video rows; PHOTO/RAW_FOOTAGE are gated by the submission status alone.
    const { canAddPostingLink } = require('../utils/v4StatusUtils');
    const isVideo = submission.submissionType.type === 'VIDEO';
    const contentStatus = isVideo ? submission.video[0]?.status || 'PENDING' : 'APPROVED';

    if (!canAddPostingLink(submission.status, contentStatus as any)) {
      throw new PostingLinkError(
        `Cannot add posting link. Content must be fully approved first. Current status: ${submission.status}`,
      );
    }

    const updatedSubmission = await prisma.submission.update({
      where: { id: submissionId },
      data: {
        videos: postingLinks,
        content: joinPostingLinksToContent(postingLinks),
        status: 'APPROVE_LINK',
        approvedByAdminId: adminId || null, // Track if admin added the link
        updatedAt: new Date(),
      },
      include: {
        submissionType: true,
        video: true,
        photos: true,
        rawFootages: true,
      },
    });

    return updatedSubmission;
  } catch (error) {
    console.error('Error updating posting link:', error);
    throw error;
  }
};

export const addPostingLinkToPostedSubmission = async (submissionId: string, newLink: string, adminId: string) => {
  try {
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
      throw new Error('Submission not found');
    }

    if (submission.submissionVersion !== 'v4') {
      throw new Error('Not a v4 submission');
    }

    if (submission.campaign?.campaignType === 'ugc') {
      throw new Error('Posting links are not required for UGC (No posting) campaigns');
    }

    if (submission.status !== 'POSTED') {
      throw new Error(`Can only add a link to a POSTED submission. Current status: ${submission.status}`);
    }

    const existingLinks = submission.videos ?? [];

    if (existingLinks.length >= MAX_POSTING_LINKS) {
      throw new Error(`This submission already has the maximum of ${MAX_POSTING_LINKS} posting links`);
    }

    // Same TikTok / Instagram rules as every other posting link
    let trimmed: string;
    try {
      trimmed = normalizePostingLink(newLink);
    } catch (error) {
      if (error instanceof PostingLinkError) throw new PostingLinkError(`The link ${error.message}`);
      throw error;
    }

    if (existingLinks.includes(trimmed) || existingLinks.includes(newLink.trim())) {
      throw new Error('This posting link has already been added');
    }

    const updatedLinks = [...existingLinks, trimmed];

    const updatedSubmission = await prisma.submission.update({
      where: { id: submissionId },
      data: {
        videos: updatedLinks,
        content: joinPostingLinksToContent(updatedLinks),
        updatedAt: new Date(),
        // status intentionally left unchanged (stays POSTED) — no approval step for this path
      },
      include: {
        submissionType: true,
        video: true,
        photos: true,
        rawFootages: true,
      },
    });

    return updatedSubmission;
  } catch (error) {
    console.error('Error adding posting link to posted submission:', error);
    throw error;
  }
};

/**
 * Submit content for a V4 submission
 */
export const submitV4Content = async (
  submissionId: string,
  contentData: {
    videoUrls?: string[];
    photoUrls?: string[];
    rawFootageUrls?: string[];
    caption?: string;
  },
) => {
  try {
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: true,
        video: {
          select: { status: true },
          orderBy: { createdAt: 'desc' as const },
        },
      },
    });

    if (!submission) {
      throw new Error('Submission not found');
    }

    if (submission.submissionVersion !== 'v4') {
      throw new Error('Not a v4 submission');
    }

    // Check if creator can upload based on current status
    const { canCreatorUpload } = require('../utils/v4StatusUtils');
    const videoStatus = submission.video[0]?.status || 'PENDING';

    if (!canCreatorUpload(submission.status, videoStatus as any)) {
      throw new Error(
        `Cannot upload content. Current status: ${submission.status}. Please wait for review to complete.`,
      );
    }

    const submissionType = submission.submissionType.type as string;

    // Create content records based on submission type
    const updates: any[] = [];

    if (submissionType === 'VIDEO' && contentData.videoUrls) {
      const latestExistingVideo = await prisma.video.findFirst({
        where: { submissionId: submission.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      contentData.videoUrls.forEach((url, index) => {
        updates.push(
          prisma.video.create({
            data: {
              url,
              campaignId: submission.campaignId,
              userId: submission.userId,
              submissionId: submission.id,
              status: 'PENDING',
              ...(index === 0 && latestExistingVideo ? { resubmittedFromId: latestExistingVideo.id } : {}),
            },
          }),
        );
      });
    }

    if (submissionType === 'PHOTO' && contentData.photoUrls) {
      for (const url of contentData.photoUrls) {
        updates.push(
          prisma.photo.create({
            data: {
              url,
              campaignId: submission.campaignId,
              userId: submission.userId,
              submissionId: submission.id,
              status: 'PENDING',
            },
          }),
        );
      }
    }

    if (submissionType === 'RAW_FOOTAGE' && contentData.rawFootageUrls) {
      for (const url of contentData.rawFootageUrls) {
        updates.push(
          prisma.rawFootage.create({
            data: {
              url,
              campaignId: submission.campaignId,
              userId: submission.userId,
              submissionId: submission.id,
              status: 'PENDING',
            },
          }),
        );
      }
    }

    // Save current caption to history before updating
    await saveCaptionToHistory(submissionId, contentData.caption, submission.userId, 'creator');

    // Update submission status and caption
    updates.push(
      prisma.submission.update({
        where: { id: submissionId },
        data: {
          caption: contentData.caption,
          status: 'PENDING_REVIEW',
          submissionDate: new Date(),
          updatedAt: new Date(),
        },
      }),
    );

    // Execute all updates in transaction
    const results = await prisma.$transaction(updates);

    onSubmissionSubmitted({
      submissionId,
      userId: submission.userId,
      campaignId: submission.campaignId,
      submissionType: submission.submissionType?.type,
    });

    return results[results.length - 1]; // Return updated submission
  } catch (error) {
    console.error('Error submitting v4 content:', error);
    throw error;
  }
};

/**
 * Create content submissions when agreement is approved
 * This creates the actual VIDEO, PHOTO, RAW_FOOTAGE submissions
 */
export const createContentSubmissionsAfterAgreement = async (agreementSubmission: any) => {
  try {
    console.log(
      `🔍 Creating content submissions for user ${agreementSubmission.userId} in campaign ${agreementSubmission.campaignId}`,
    );

    // Get campaign details and shortlisted creator info
    const campaign = await prisma.campaign.findUnique({
      where: { id: agreementSubmission.campaignId },
      include: {
        shortlisted: {
          where: { userId: agreementSubmission.userId },
        },
      },
    });

    if (!campaign) {
      console.error(`❌ Campaign ${agreementSubmission.campaignId} not found`);
      throw new Error('Campaign not found');
    }

    console.log(`📋 Campaign found: ${campaign.name}, version: ${campaign.submissionVersion}`);
    console.log(`👥 Found ${campaign.shortlisted.length} shortlisted creators for this user`);

    const shortlistedCreator = campaign.shortlisted[0];
    if (!shortlistedCreator) {
      console.error(
        `❌ Creator ${agreementSubmission.userId} not found in shortlisted creators for campaign ${agreementSubmission.campaignId}`,
      );
      throw new Error('Creator not found in shortlisted creators');
    }

    console.log(
      `🎬 Shortlisted creator found - ugcVideos: ${shortlistedCreator.ugcVideos}, campaign photos: ${campaign.photos}, rawFootage: ${campaign.rawFootage}`,
    );

    // Get submission type records
    const allSubmissionTypes = await prisma.submissionType.findMany();
    console.log(
      `📋 All submission types in database:`,
      allSubmissionTypes.map((st) => ({ id: st.id, type: st.type })),
    );

    const submissionTypes = allSubmissionTypes.filter((st) => ['VIDEO', 'PHOTO', 'RAW_FOOTAGE'].includes(st.type));

    console.log(
      `📋 Found ${submissionTypes.length} matching submissionn types:`,
      submissionTypes.map((st) => ({ id: st.id, type: st.type })),
    );

    const getSubmissionTypeId = (type: string) => {
      const foundType = submissionTypes.find((st) => st.type === type);
      if (!foundType) {
        console.error(
          `❌ Submission type '${type}' not found! Available types:`,
          submissionTypes.map((st) => st.type),
        );
        throw new Error(`Submission type '${type}' not found`);
      }
      return foundType.id;
    };

    const contentSubmissions = [];

    // Create VIDEO submissions based on ugcVideos countt
    const ugcVideos = shortlistedCreator.ugcVideos || 0;
    for (let i = 1; i <= ugcVideos; i++) {
      contentSubmissions.push({
        campaignId: agreementSubmission.campaignId,
        userId: agreementSubmission.userId,
        submissionTypeId: getSubmissionTypeId('VIDEO'),
        contentOrder: i,
        submissionVersion: 'v4',
        status: 'NOT_STARTED' as const,
        content: null,
      });
    }

    // Create PHOTO submission if required
    if (campaign.photos) {
      contentSubmissions.push({
        campaignId: agreementSubmission.campaignId,
        userId: agreementSubmission.userId,
        submissionTypeId: getSubmissionTypeId('PHOTO'),
        contentOrder: 1, // Single photo submission
        submissionVersion: 'v4',
        status: 'NOT_STARTED' as const,
        content: null,
      });
    }

    // Create RAW_FOOTAGE submission if required (single submission, multiple uploads like PHOTOS)
    if (campaign.rawFootage) {
      contentSubmissions.push({
        campaignId: agreementSubmission.campaignId,
        userId: agreementSubmission.userId,
        submissionTypeId: getSubmissionTypeId('RAW_FOOTAGE'),
        contentOrder: 1, // Single raw footage submission
        submissionVersion: 'v4',
        status: 'NOT_STARTED' as const,
        content: null,
      });
    }

    console.log(
      `📝 Prepared ${contentSubmissions.length} content submissions:`,
      contentSubmissions.map((s) => ({
        submissionTypeId: s.submissionTypeId,
        order: s.contentOrder,
        campaignId: s.campaignId,
        userId: s.userId,
      })),
    );

    // Validate all submissions have valid submissionTypeId
    const invalidSubmissions = contentSubmissions.filter((s) => !s.submissionTypeId);
    if (invalidSubmissions.length > 0) {
      console.error(`❌ Found ${invalidSubmissions.length} submissions with invalid submissionTypeId`);
      throw new Error('Some submissions have undefined submissionTypeId');
    }

    // Create all content submissions
    if (contentSubmissions.length > 0) {
      const createdSubmissions = await prisma.submission.createMany({
        data: contentSubmissions,
      });

      console.log(
        `✅ Created ${createdSubmissions.count} content submissions for user ${agreementSubmission.userId} in campaign ${agreementSubmission.campaignId}`,
      );

      return createdSubmissions;
    }

    console.log(
      `⚠️  No content submissions created - ugcVideos: ${shortlistedCreator.ugcVideos}, photos: ${campaign.photos}, rawFootage: ${campaign.rawFootage}`,
    );
    return { count: 0 };
  } catch (error) {
    console.error('Error creating content submissions after agreement:', error);
    throw error;
  }
};

/**
 * Update V4 VIDEO submissions when credits change for an already-sent agreement
 * This function:
 * 1. Deletes existing VIDEO submissions for the user/campaign
 * 2. Creates new VIDEO submissions based on the new ugcVideos count
 * 3. Preserves PHOTO and RAW_FOOTAGE submissions (creates if missing)
 */
export const updateV4Submissions = async (
  userId: string,
  campaignId: string,
  newUgcVideos: number,
): Promise<{ deleted: number; created: number; preserved: number }> => {
  try {
    console.log(`🔄 Updating V4 submissions for user ${userId} in campaign ${campaignId}`);
    console.log(`📊 New ugcVideos count: ${newUgcVideos}`);

    // Get campaign details
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        name: true,
        photos: true,
        rawFootage: true,
        submissionVersion: true,
      },
    });

    if (!campaign) {
      throw new Error('Campaign not found');
    }

    if (campaign.submissionVersion !== 'v4') {
      console.log(`⚠️ Campaign ${campaignId} is not a V4 campaign, skipping submission update`);
      return { deleted: 0, created: 0, preserved: 0 };
    }

    // Get submission type records
    const submissionTypes = await prisma.submissionType.findMany({
      where: {
        type: { in: ['VIDEO', 'PHOTO', 'RAW_FOOTAGE'] },
      },
    });

    const getSubmissionTypeId = (type: string) => {
      const foundType = submissionTypes.find((st) => st.type === type);
      if (!foundType) {
        throw new Error(`Submission type '${type}' not found`);
      }
      return foundType.id;
    };

    const videoTypeId = getSubmissionTypeId('VIDEO');

    // Get existing VIDEO submissions to preserve completed/in-progress ones
    const existingSubmissions = await prisma.submission.findMany({
      where: {
        userId,
        campaignId,
        submissionTypeId: videoTypeId,
        submissionVersion: 'v4',
      },
      orderBy: {
        contentOrder: 'asc',
      },
    });

    console.log(`Found ${existingSubmissions.length} existing VIDEO submissions`);

    const deletedResult = await prisma.submission.deleteMany({
      where: {
        userId,
        campaignId,
        submissionTypeId: videoTypeId,
        submissionVersion: 'v4',
        status: 'NOT_STARTED',
      },
    });

    console.log(`Deleted ${deletedResult.count} NOT_STARTED VIDEO submissions`);

    // Count how many submissions are already in progress or completed
    const preservedSubmissions = existingSubmissions.filter((s) => s.status !== 'NOT_STARTED');
    const preservedCount = preservedSubmissions.length;

    console.log(`Preserved ${preservedCount} in-progress/completed submissions`);

    // Prepare new submissions
    const newSubmissions: any[] = [];

    const submissionsToCreate = Math.max(0, newUgcVideos - preservedCount);

    for (let i = 1; i <= submissionsToCreate; i++) {
      newSubmissions.push({
        campaignId,
        userId,
        submissionTypeId: videoTypeId,
        contentOrder: preservedCount + i,
        submissionVersion: 'v4',
        status: 'NOT_STARTED' as const,
        content: null,
      });
    }

    console.log(`Creating ${submissionsToCreate} new VIDEO submissions (total will be ${newUgcVideos})`);

    // Check for existing PHOTO submission and create if missing
    if (campaign.photos) {
      const photoTypeId = getSubmissionTypeId('PHOTO');
      const existingPhoto = await prisma.submission.findFirst({
        where: {
          userId,
          campaignId,
          submissionTypeId: photoTypeId,
          submissionVersion: 'v4',
        },
      });

      if (!existingPhoto) {
        newSubmissions.push({
          campaignId,
          userId,
          submissionTypeId: photoTypeId,
          contentOrder: 1,
          submissionVersion: 'v4',
          status: 'NOT_STARTED' as const,
          content: null,
        });
        console.log(`📷 Adding missing PHOTO submission`);
      }
    }

    // Check for existing RAW_FOOTAGE submission and create if missing
    if (campaign.rawFootage) {
      const rawFootageTypeId = getSubmissionTypeId('RAW_FOOTAGE');
      const existingRawFootage = await prisma.submission.findFirst({
        where: {
          userId,
          campaignId,
          submissionTypeId: rawFootageTypeId,
          submissionVersion: 'v4',
        },
      });

      if (!existingRawFootage) {
        newSubmissions.push({
          campaignId,
          userId,
          submissionTypeId: rawFootageTypeId,
          contentOrder: 1,
          submissionVersion: 'v4',
          status: 'NOT_STARTED' as const,
          content: null,
        });
        console.log(`🎬 Adding missing RAW_FOOTAGE submission`);
      }
    }

    // Create all new submissions
    let createdCount = 0;
    if (newSubmissions.length > 0) {
      const createdResult = await prisma.submission.createMany({
        data: newSubmissions,
      });
      createdCount = createdResult.count;
      console.log(`✅ Created ${createdCount} new submissions`);
    }

    console.log(
      `Summary: Deleted ${deletedResult.count} NOT_STARTED submissions, preserved ${preservedCount} in-progress/completed, created ${createdCount} new submissions. Total: ${preservedCount + createdCount}`,
    );

    return { deleted: deletedResult.count, created: createdCount, preserved: preservedCount };
  } catch (error) {
    console.error('Error updating V4 submissions:', error);
    throw error;
  }
};

/**
 * Adds a new round's submissions (N VIDEOs + 1 AGREEMENT_FORM) on top of existing ones —
 * purely additive, unlike updateV4Submissions, since earlier rounds may already be posted.
 */
export const appendAdditionalAgreementSubmissions = async (
  userId: string,
  campaignId: string,
  additionalVideoCount: number,
  round: number,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<{ agreementFormSubmissionId: string; createdVideoCount: number }> => {
  const submissionTypes = await tx.submissionType.findMany({
    where: { type: { in: ['VIDEO', 'AGREEMENT_FORM'] } },
  });

  const getSubmissionTypeId = (type: string) => {
    const found = submissionTypes.find((st) => st.type === type);
    if (!found) throw new Error(`Submission type '${type}' not found`);
    return found.id;
  };

  const videoTypeId = getSubmissionTypeId('VIDEO');
  const agreementFormTypeId = getSubmissionTypeId('AGREEMENT_FORM');

  const lastVideo = await tx.submission.findFirst({
    where: { userId, campaignId, submissionTypeId: videoTypeId },
    orderBy: { contentOrder: 'desc' },
    select: { contentOrder: true },
  });
  const startOrder = (lastVideo?.contentOrder ?? 0) + 1;

  if (additionalVideoCount > 0) {
    await tx.submission.createMany({
      data: Array.from({ length: additionalVideoCount }, (_, i) => ({
        campaignId,
        userId,
        submissionTypeId: videoTypeId,
        contentOrder: startOrder + i,
        submissionVersion: 'v4' as const,
        status: 'NOT_STARTED' as const,
        content: null,
        viewedAt: null,
      })),
    });
  }

  const agreementFormSubmission = await tx.submission.create({
    data: {
      campaignId,
      userId,
      submissionTypeId: agreementFormTypeId,
      contentOrder: round,
      submissionVersion: 'v4' as const,
      status: 'IN_PROGRESS' as const,
      content: null,
      viewedAt: null,
    },
  });

  return { agreementFormSubmissionId: agreementFormSubmission.id, createdVideoCount: additionalVideoCount };
};

/**
 * Update submission due date
 */
export const updateDueDateService = async (submissionId: string, dueDate: string) => {
  try {
    // Verify submission exists and is v4
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        submissionType: true,
        campaign: true,
      },
    });

    if (!submission) {
      throw new Error('Submission not found');
    }

    if (submission.submissionVersion !== 'v4') {
      throw new Error('Not a v4 submission');
    }

    // Update the due date
    const updatedSubmission = await prisma.submission.update({
      where: { id: submissionId },
      data: {
        dueDate: new Date(dueDate),
        updatedAt: new Date(),
      },
      include: {
        submissionType: true,
        video: true,
        photos: true,
        rawFootages: true,
      },
    });

    return updatedSubmission;
  } catch (error) {
    console.error('Error in updateDueDateService:', error);
    throw error;
  }
};

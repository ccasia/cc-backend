import { Request, Response } from 'express';
import { prisma } from '@/src/prisma/prisma';
import { getFollowerSyncStatus, runFollowerSyncWithLock } from '@services/followerSyncService';

const getPlatformFollowers = (creator: any, platform: 'instagram' | 'tiktok'): number => {
  if (platform === 'instagram') {
    if (creator?.instagramUser) return creator?.instagramUser?.followers_count || 0;
    return creator?.manualInstagramFollowerCount || 0;
  }

  if (creator?.tiktokUser) return creator?.tiktokUser?.follower_count || 0;
  return creator?.manualTiktokFollowerCount || 0;
};

// Get all credit tiers
// Active tier ranges for any signed-in user. Master list rows (admin and client) use them to show a
// creator's live tier for the row's platform until approval saves one.
export const getActiveCreditTiers = async (_req: Request, res: Response) => {
  try {
    const creditTiers = await prisma.creditTier.findMany({
      where: { isActive: true },
      orderBy: { minFollowers: 'asc' },
      select: { id: true, name: true, minFollowers: true, maxFollowers: true, creditsPerVideo: true, isActive: true },
    });

    return res.status(200).json(creditTiers);
  } catch (error) {
    console.error('Error fetching active credit tiers:', error);
    return res.status(500).json({ message: 'Failed to fetch active credit tiers' });
  }
};

export const getAllCreditTiers = async (req: Request, res: Response) => {
  try {
    const creditTiers = await prisma.creditTier.findMany({
      orderBy: { minFollowers: 'asc' },
      include: {
        _count: {
          select: {
            creators: true,
          },
        },
      },
    });

    const creators = await prisma.creator.findMany({
      include: {
        instagramUser: {
          select: {
            followers_count: true,
          },
        },
        tiktokUser: {
          select: {
            follower_count: true,
          },
        },
      },
    });

    const creditTiersWithCounts = creditTiers.map((tier) => ({
      ...tier,
      creatorsCount: tier._count?.creators ?? 0,
      instagramCount: creators.filter((creator) => {
        const followers = getPlatformFollowers(creator, 'instagram');
        if (followers <= 0) return false;
        if (tier.maxFollowers === null) return followers >= tier.minFollowers;
        return followers >= tier.minFollowers && followers <= tier.maxFollowers;
      }).length,
      tiktokCount: creators.filter((creator) => {
        const followers = getPlatformFollowers(creator, 'tiktok');
        if (followers <= 0) return false;
        if (tier.maxFollowers === null) return followers >= tier.minFollowers;
        return followers >= tier.minFollowers && followers <= tier.maxFollowers;
      }).length,
      _count: undefined,
    }));

    return res.status(200).json(creditTiersWithCounts);
  } catch (error) {
    console.error('Error fetching credit tiers:', error);
    return res.status(500).json({ message: 'Error fetching credit tiers' });
  }
};

// Create a new credit tier
export const createCreditTier = async (req: Request, res: Response) => {
  const { name, minFollowers, maxFollowers, creditsPerVideo } = req.body;

  // Validation
  if (!name || minFollowers === undefined || !creditsPerVideo) {
    return res.status(400).json({ message: 'Missing required fields: name, minFollowers, creditsPerVideo' });
  }

  // Validate minFollowers >= 0
  if (minFollowers < 0) {
    return res.status(400).json({ message: 'Minimum followers must be 0 or greater' });
  }

  // Validate maxFollowers > minFollowers (if provided)
  if (maxFollowers !== null && maxFollowers !== undefined && maxFollowers <= minFollowers) {
    return res.status(400).json({ message: 'Maximum followers must be greater than minimum followers' });
  }

  // Validate creditsPerVideo > 0
  if (creditsPerVideo <= 0) {
    return res.status(400).json({ message: 'Credits per video must be a positive number' });
  }

  try {
    // Check if name already exists
    const existingTier = await prisma.creditTier.findUnique({
      where: { name },
    });

    if (existingTier) {
      return res.status(400).json({ message: 'A credit tier with this name already exists' });
    }

    const creditTier = await prisma.creditTier.create({
      data: {
        name,
        minFollowers: Math.floor(minFollowers),
        maxFollowers: maxFollowers ? Math.floor(maxFollowers) : null,
        creditsPerVideo: Math.floor(creditsPerVideo),
        isActive: true,
      },
    });

    return res.status(201).json({ message: 'Credit tier successfully created', data: creditTier });
  } catch (error) {
    console.error('Error creating credit tier:', error);
    return res.status(500).json({ message: 'Error creating credit tier' });
  }
};

// Update a credit tier
export const updateCreditTier = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { name, minFollowers, maxFollowers, creditsPerVideo, isActive } = req.body;

  try {
    const existingTier = await prisma.creditTier.findUnique({
      where: { id },
    });

    if (!existingTier) {
      return res.status(404).json({ message: 'Credit tier not found' });
    }

    // Validate maxFollowers > minFollowers (if both provided)
    const newMinFollowers = minFollowers !== undefined ? minFollowers : existingTier.minFollowers;
    const newMaxFollowers = maxFollowers !== undefined ? maxFollowers : existingTier.maxFollowers;

    if (newMaxFollowers !== null && newMaxFollowers <= newMinFollowers) {
      return res.status(400).json({ message: 'Maximum followers must be greater than minimum followers' });
    }

    // Check if name already exists (excluding current tier)
    if (name && name !== existingTier.name) {
      const duplicateName = await prisma.creditTier.findUnique({
        where: { name },
      });

      if (duplicateName) {
        return res.status(400).json({ message: 'A credit tier with this name already exists' });
      }
    }

    const updatedTier = await prisma.creditTier.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(minFollowers !== undefined && { minFollowers: Math.floor(minFollowers) }),
        ...(maxFollowers !== undefined && { maxFollowers: maxFollowers ? Math.floor(maxFollowers) : null }),
        ...(creditsPerVideo !== undefined && { creditsPerVideo: Math.floor(creditsPerVideo) }),
        ...(isActive !== undefined && { isActive }),
      },
    });

    return res.status(200).json({ message: 'Credit tier successfully updated', data: updatedTier });
  } catch (error) {
    console.error('Error updating credit tier:', error);
    return res.status(500).json({ message: 'Error updating credit tier' });
  }
};

// Delete a credit tier
export const deleteCreditTier = async (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const existingTier = await prisma.creditTier.findUnique({
      where: { id },
      include: {
        creators: { select: { id: true }, take: 1 },
        shortlistedCreators: { select: { id: true }, take: 1 },
      },
    });

    if (!existingTier) {
      return res.status(404).json({ message: 'Credit tier not found' });
    }

    // Check if tier is in use
    if (existingTier.creators.length > 0 || existingTier.shortlistedCreators.length > 0) {
      // Soft delete - just set isActive to false
      await prisma.creditTier.update({
        where: { id },
        data: { isActive: false },
      });
      return res.status(200).json({ message: 'Credit tier deactivated (in use by creators)' });
    }

    // Hard delete if not in use
    await prisma.creditTier.delete({
      where: { id },
    });

    return res.status(200).json({ message: 'Credit tier successfully deleted' });
  } catch (error) {
    console.error('Error deleting credit tier:', error);
    return res.status(500).json({ message: 'Error deleting credit tier' });
  }
};

// Follower sync status for the superadmin "Sync followers now" button: whether a run is in
// progress and how the last one (cron or manual) went.
export const getFollowerSyncStatusHandler = async (_req: Request, res: Response) => {
  try {
    return res.status(200).json(await getFollowerSyncStatus());
  } catch (error) {
    console.error('Error getting follower sync status:', error);
    return res.status(500).json({ message: 'Error getting follower sync status' });
  }
};

// Starts the same follower sync the 04:00 cron runs. It can take minutes for many creators,
// so it runs in the background and the button polls the status endpoint.
export const triggerFollowerSyncHandler = async (req: Request, res: Response) => {
  try {
    const { running } = await getFollowerSyncStatus();
    if (running) return res.status(409).json({ message: 'A follower sync is already running.' });

    // Not awaited: the run continues after this response.
    runFollowerSyncWithLock('manual', req.userId)
      .then((run) => run && console.log('[FollowerSync] Manual run completed:', run))
      .catch((error) => console.error('[FollowerSync] Manual run failed:', error?.message));

    return res.status(202).json({ message: 'Follower sync started.' });
  } catch (error) {
    console.error('Error starting follower sync:', error);
    return res.status(500).json({ message: 'Error starting follower sync' });
  }
};

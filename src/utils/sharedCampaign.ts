interface SharedCampaignPage<T> {
  campaigns: T[];
  cursor?: string;
  sharedCampaignId?: string;
  findShared: () => Promise<T | null>;
}

// A campaign saved from a shared link is added to the first page of the list.
// It must never be the list's cursor: once it completes, nothing older is ACTIVE.
export const includeSharedCampaign = async <T extends { id: string }>({
  campaigns,
  cursor,
  sharedCampaignId,
  findShared,
}: SharedCampaignPage<T>): Promise<T[]> => {
  if (!sharedCampaignId) return campaigns;
  if (cursor) return campaigns.filter((campaign) => campaign.id !== sharedCampaignId);
  if (campaigns.some((campaign) => campaign.id === sharedCampaignId)) return campaigns;

  const shared = await findShared();
  return shared ? [shared, ...campaigns] : campaigns;
};

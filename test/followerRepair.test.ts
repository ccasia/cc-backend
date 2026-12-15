import { FollowerEvent, planSavedCountFix, tierForCount } from '../src/utils/followerRepair';

const scrape = (followerCount: number, day: number, campaignId = 'c1'): FollowerEvent => ({
  kind: 'scrape',
  followerCount,
  at: new Date(2026, 11, day),
  campaignId,
});
const typed = (followerCount: number, day: number): FollowerEvent => ({
  kind: 'typed',
  followerCount,
  at: new Date(2026, 11, day),
});

describe('planSavedCountFix', () => {
  it('replaces a stale saved count with the newest scrape (Joey: 2,224 saved, 11,500 scraped)', () => {
    expect(planSavedCountFix(2224, [scrape(11500, 9, 'C639')])).toEqual({
      action: 'update',
      from: 2224,
      to: 11500,
      campaignId: 'C639',
    });
  });

  it('fills an empty saved count', () => {
    expect(planSavedCountFix(null, [scrape(900, 3)])).toMatchObject({ action: 'update', from: null, to: 900 });
  });

  it('uses the newest scrape when there are several, whatever order they arrive in', () => {
    expect(planSavedCountFix(100, [scrape(500, 8), scrape(300, 2)])).toMatchObject({ action: 'update', to: 500 });
  });

  it('keeps a count someone typed after the scrape', () => {
    expect(planSavedCountFix(7000, [scrape(11500, 2), typed(7000, 5)])).toEqual({
      action: 'keep',
      reason: 'typed_later',
    });
  });

  it('fixes when the scrape came after the typed count', () => {
    expect(planSavedCountFix(7000, [typed(7000, 2), scrape(11500, 5)])).toMatchObject({ action: 'update', to: 11500 });
  });

  it('changes nothing when it already matches or there is no scrape', () => {
    expect(planSavedCountFix(11500, [scrape(11500, 2)])).toEqual({ action: 'keep', reason: 'matches' });
    expect(planSavedCountFix(2224, [])).toEqual({ action: 'keep', reason: 'no_scrape' });
  });
});

describe('tierForCount', () => {
  const tiers = [
    { id: 'a', name: 'Nano A', minFollowers: 1000, maxFollowers: 4999, isActive: true },
    { id: 'b', name: 'Nano B', minFollowers: 5000, maxFollowers: 14999, isActive: true },
    { id: 'old', name: 'Old', minFollowers: 5000, maxFollowers: 20000, isActive: false },
    { id: 'm', name: 'Macro', minFollowers: 15000, maxFollowers: null, isActive: true },
  ];

  it('matches the active tier whose range holds the count', () => {
    expect(tierForCount(tiers, 2224)?.name).toBe('Nano A');
    expect(tierForCount(tiers, 11500)?.name).toBe('Nano B');
    expect(tierForCount(tiers, 900000)?.name).toBe('Macro');
  });

  it('returns null for no count or below every tier', () => {
    expect(tierForCount(tiers, 0)).toBeNull();
    expect(tierForCount(tiers, 500)).toBeNull();
  });
});

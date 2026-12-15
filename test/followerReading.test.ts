import { headlineFollowerCount, resolveFollowerReading, FollowerReadingInput } from '../src/utils/followerReading';
import { resolveAgreementFollowerCount } from '../src/utils/agreementFollowerUtils';

const creator = {
  instagramUser: { followers_count: 9000 },
  tiktokUser: { follower_count: 0 },
  manualInstagramFollowerCount: 2224,
  manualTiktokFollowerCount: 2224,
};
const unconnected = { ...creator, instagramUser: null, tiktokUser: null };

describe('resolveFollowerReading', () => {
  it.each<[string, FollowerReadingInput, number, string]>([
    [
      'a superadmin override beats everything',
      { platform: 'instagram', creator, shortlist: { followerCount: 500, creditTierId: 't' }, override: 777 },
      777,
      'override',
    ],
    [
      'a locked shortlist count beats the connected account',
      {
        platform: 'instagram',
        creator,
        shortlist: { selectedPlatform: 'instagram', followerCount: 500, creditTierId: 't' },
      },
      500,
      'locked',
    ],
    [
      'the connected account beats an unlocked shortlist, pitch and saved count',
      {
        platform: 'instagram',
        creator,
        shortlist: { selectedPlatform: 'instagram', followerCount: 500 },
        pitch: { selectedPlatform: 'instagram', followerCount: 600 },
      },
      9000,
      'connected',
    ],
    [
      'the connected account beats a running scrape',
      { platform: 'instagram', creator, pitch: { selectedPlatform: 'instagram', pendingExtractionId: 'x' } },
      9000,
      'connected',
    ],
    [
      'a connected account reporting 0 falls through to the scrape',
      { platform: 'tiktok', creator, pitch: { selectedPlatform: 'tiktok', followerCount: '11500' } },
      11500,
      'pitch',
    ],
    [
      'a running scrape hides a stale saved count',
      { platform: 'tiktok', creator: unconnected, pitch: { selectedPlatform: 'tiktok', pendingExtractionId: 'x' } },
      0,
      'pending',
    ],
    [
      'a running scrape still takes a typed seed',
      {
        platform: 'tiktok',
        creator: unconnected,
        pitch: { selectedPlatform: 'tiktok', pendingExtractionId: 'x' },
        seed: 11500,
      },
      11500,
      'seed',
    ],
    [
      'a scrape running on another platform is ignored',
      { platform: 'instagram', creator: unconnected, pitch: { selectedPlatform: 'tiktok', pendingExtractionId: 'x' } },
      2224,
      'saved',
    ],
    [
      'the shortlist beats the pitch',
      {
        platform: 'tiktok',
        creator: unconnected,
        shortlist: { selectedPlatform: 'tiktok', followerCount: 11500 },
        pitch: { selectedPlatform: 'tiktok', followerCount: '2224' },
      },
      11500,
      'shortlist',
    ],
    [
      "another platform's snapshots are skipped",
      {
        platform: 'tiktok',
        creator: unconnected,
        shortlist: { selectedPlatform: 'instagram', followerCount: 500 },
        pitch: { followerCount: '600' },
      },
      2224,
      'saved',
    ],
    [
      'the general manual count comes after the saved one',
      { platform: 'instagram', creator: { manualInstagramFollowerCount: 0 }, legacyCount: 300 },
      300,
      'legacy',
    ],
    [
      'Threads reads only snapshots',
      { platform: 'threads', creator, pitch: { selectedPlatform: 'threads', followerCount: '800' } },
      800,
      'pitch',
    ],
    ['nothing known', { platform: 'threads', creator }, 0, 'none'],
  ])('%s', (_label, input, followerCount, source) => {
    expect(resolveFollowerReading(input)).toEqual({ followerCount, source });
  });
});

describe('resolveAgreementFollowerCount', () => {
  it('lets only a superadmin override a known count', () => {
    const input = { requestedFollowerCount: 11500, selectedPlatform: 'instagram' as const, creator };
    expect(resolveAgreementFollowerCount({ ...input, actorRole: 'superadmin' })).toEqual({
      followerCount: 11500,
      source: 'override',
      isActorProvided: true,
    });
    expect(resolveAgreementFollowerCount({ ...input, actorRole: 'CSM' })).toEqual({
      followerCount: 9000,
      source: 'connected',
      isActorProvided: false,
    });
  });

  it('takes any admin’s count when nothing is on file', () => {
    expect(
      resolveAgreementFollowerCount({
        actorRole: 'CSM',
        requestedFollowerCount: '11,500',
        selectedPlatform: 'threads',
        creator,
      }),
    ).toEqual({ followerCount: 11500, source: 'seed', isActorProvided: true });
  });
});

describe('headlineFollowerCount', () => {
  it('takes the higher platform, so a scraped TikTok beats a smaller connected Instagram', () => {
    // Joey: Instagram connected at 2,224, TikTok scraped at 11,500. The old max(connected) read 2,224.
    expect(headlineFollowerCount({ instagramUser: { followers_count: 2224 }, manualTiktokFollowerCount: 11500 })).toBe(
      11500,
    );
  });

  it('drops a disconnected account and falls back to the saved count', () => {
    expect(headlineFollowerCount({ instagramUser: null, manualInstagramFollowerCount: 2224 })).toBe(2224);
  });

  it('uses the general count only when no platform has one', () => {
    expect(headlineFollowerCount({ manualFollowerCount: 800 })).toBe(800);
    expect(headlineFollowerCount({ manualTiktokFollowerCount: 500, manualFollowerCount: 800 })).toBe(500);
    expect(headlineFollowerCount(null)).toBe(0);
  });
});

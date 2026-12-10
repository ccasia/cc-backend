import {
  resolveShortlistFollowerCount,
  shouldPersistShortlistFollowerCount,
} from '../src/utils/shortlistFollowerUtils';

const pending = { followerCount: null, extraction: { kind: 'pending' } };
const ready = (followerCount: number) => ({ followerCount, extraction: { kind: 'ready' } });

describe('resolveShortlistFollowerCount', () => {
  it('leaves the count empty while a scrape runs, even with a stale manual count on file', () => {
    // A TikTok shortlist saved her Instagram count as the TikTok one. The next scrape read 11,500,
    // but the save had already written 2,224, so the finished scrape could not replace it.
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified: pending,
      submittedFollowerCount: undefined,
      hasPlatformMediaKit: false,
      storedFollowerCount: 2224,
    });

    expect(decision).toEqual({ followerCount: 0, source: 'scrape_pending' });
    expect(shouldPersistShortlistFollowerCount(decision, { isThreads: false, hasPlatformMediaKit: false })).toBe(false);
  });

  it('ignores a typed count while a scrape runs', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: pending,
        submittedFollowerCount: 2224,
        hasPlatformMediaKit: false,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 0, source: 'scrape_pending' });
  });

  it('takes a finished scrape over the stored manual count and saves it on the creator', () => {
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified: ready(11500),
      submittedFollowerCount: 11500,
      hasPlatformMediaKit: false,
      storedFollowerCount: 2224,
    });

    expect(decision).toEqual({ followerCount: 11500, source: 'scrape' });
    expect(shouldPersistShortlistFollowerCount(decision, { isThreads: false, hasPlatformMediaKit: false })).toBe(true);
  });

  it('takes a scrape the admin chose over a connected media kit, without touching the manual column', () => {
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified: ready(11500),
      submittedFollowerCount: undefined,
      hasPlatformMediaKit: true,
      storedFollowerCount: 9000,
    });

    expect(decision).toEqual({ followerCount: 11500, source: 'scrape' });
    expect(shouldPersistShortlistFollowerCount(decision, { isThreads: false, hasPlatformMediaKit: true })).toBe(false);
  });

  it('uses the connected count when there is no scrape', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: 500,
        hasPlatformMediaKit: true,
        storedFollowerCount: 9000,
      }),
    ).toEqual({ followerCount: 9000, source: 'connected' });
  });

  it('keeps a typed count for an unconnected platform, then the stored one', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: '12,000',
        hasPlatformMediaKit: false,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 12000, source: 'submitted' });

    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: undefined,
        hasPlatformMediaKit: false,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 2224, source: 'stored' });
  });

  it('rejects shorthand counts instead of reading 1.2K as 12', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: '1.2K',
        hasPlatformMediaKit: false,
        storedFollowerCount: 0,
      }),
    ).toEqual({ followerCount: 0, source: 'none' });
  });

  it('keeps Threads on the scrape or typed count only', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: true,
        verified: { followerCount: 800, extraction: null },
        submittedFollowerCount: 500,
        hasPlatformMediaKit: false,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 800, source: 'scrape' });

    const typed = resolveShortlistFollowerCount({
      isThreads: true,
      verified: undefined,
      submittedFollowerCount: 500,
      hasPlatformMediaKit: false,
      storedFollowerCount: 2224,
    });
    expect(typed).toEqual({ followerCount: 500, source: 'submitted' });
    expect(shouldPersistShortlistFollowerCount(typed, { isThreads: true, hasPlatformMediaKit: false })).toBe(false);
  });
});

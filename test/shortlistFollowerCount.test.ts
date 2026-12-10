import {
  resolveShortlistFollowerCount,
  shouldPersistShortlistFollowerCount,
} from '../src/utils/shortlistFollowerUtils';

const pending = { followerCount: null, extraction: { kind: 'pending' } };
const ready = (followerCount: number) => ({ followerCount, extraction: { kind: 'ready' } });
const persisted = (decision: ReturnType<typeof resolveShortlistFollowerCount>) =>
  shouldPersistShortlistFollowerCount(decision, { isThreads: false });

describe('resolveShortlistFollowerCount', () => {
  it('leaves the count empty while a scrape runs, even with a stale saved count on file', () => {
    // A TikTok shortlist saved her Instagram count as the TikTok one. The next scrape read 11,500,
    // but the save had already written 2,224, so the finished scrape could not replace it.
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified: pending,
      submittedFollowerCount: undefined,
      connectedFollowerCount: null,
      storedFollowerCount: 2224,
    });

    expect(decision).toEqual({ followerCount: 0, source: 'scrape_pending' });
    expect(persisted(decision)).toBe(false);
  });

  it('ignores a typed count while a scrape runs', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: pending,
        submittedFollowerCount: 2224,
        connectedFollowerCount: null,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 0, source: 'scrape_pending' });
  });

  it('takes a finished scrape over the saved count and keeps it on the creator', () => {
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified: ready(11500),
      submittedFollowerCount: 11500,
      connectedFollowerCount: null,
      storedFollowerCount: 2224,
    });

    expect(decision).toEqual({ followerCount: 11500, source: 'scrape' });
    expect(persisted(decision)).toBe(true);
  });

  it.each([
    ['a finished scrape', ready(11500), undefined],
    ['a running scrape', pending, undefined],
    ['a typed count', undefined, 500],
  ])('takes the connected account over %s', (_label, verified, submittedFollowerCount) => {
    const decision = resolveShortlistFollowerCount({
      isThreads: false,
      verified,
      submittedFollowerCount,
      connectedFollowerCount: 9000,
      storedFollowerCount: 2224,
    });

    expect(decision).toEqual({ followerCount: 9000, source: 'connected' });
    expect(persisted(decision)).toBe(false);
  });

  it('falls through when the connected account reports no count', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: ready(11500),
        submittedFollowerCount: undefined,
        connectedFollowerCount: 0,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 11500, source: 'scrape' });
  });

  it('keeps a typed count, then the saved one', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: '12,000',
        connectedFollowerCount: null,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 12000, source: 'submitted' });

    const stored = resolveShortlistFollowerCount({
      isThreads: false,
      verified: undefined,
      submittedFollowerCount: undefined,
      connectedFollowerCount: null,
      storedFollowerCount: 2224,
    });
    expect(stored).toEqual({ followerCount: 2224, source: 'stored' });
    expect(persisted(stored)).toBe(false);
  });

  it('rejects shorthand counts instead of reading 1.2K as 12', () => {
    expect(
      resolveShortlistFollowerCount({
        isThreads: false,
        verified: undefined,
        submittedFollowerCount: '1.2K',
        connectedFollowerCount: null,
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
        connectedFollowerCount: 9000,
        storedFollowerCount: 2224,
      }),
    ).toEqual({ followerCount: 800, source: 'scrape' });

    const typed = resolveShortlistFollowerCount({
      isThreads: true,
      verified: undefined,
      submittedFollowerCount: 500,
      connectedFollowerCount: null,
      storedFollowerCount: 2224,
    });
    expect(typed).toEqual({ followerCount: 500, source: 'submitted' });
    expect(shouldPersistShortlistFollowerCount(typed, { isThreads: true })).toBe(false);
  });
});

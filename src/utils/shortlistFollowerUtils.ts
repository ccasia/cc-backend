import { parseFollowerCount } from '@services/guestProfileExtraction/guestCreateService';

const toCount = (value: unknown): number | null => {
  const parsed = parseFollowerCount(value);
  return typeof parsed === 'number' ? parsed : null;
};

export type ShortlistFollowerSource = 'scrape' | 'scrape_pending' | 'connected' | 'submitted' | 'stored' | 'none';

export interface ShortlistFollowerDecision {
  followerCount: number; // 0 leaves the snapshot empty
  source: ShortlistFollowerSource;
}

interface ResolveShortlistFollowerInput {
  isThreads: boolean;
  verified?: { followerCount?: number | null; extraction?: { kind?: string } | null } | null;
  submittedFollowerCount?: unknown;
  connectedFollowerCount?: number | null; // from the connected Instagram/TikTok account
  storedFollowerCount?: number | null; // the creator's saved per-platform count
}

// Which follower count a shortlist row saves for its platform.
//
// A connected account comes straight from Meta/TikTok's API, so it beats everything. Without one,
// a scrape is the freshest reading and beats any typed or saved number. While that scrape is still
// running nothing is saved: applyReadyToPitch only fills an empty pitch count, so writing a saved
// count here would make the finished scrape lose to it.
export const resolveShortlistFollowerCount = ({
  isThreads,
  verified,
  submittedFollowerCount,
  connectedFollowerCount,
  storedFollowerCount,
}: ResolveShortlistFollowerInput): ShortlistFollowerDecision => {
  const submitted = toCount(submittedFollowerCount);
  const scraped = toCount(verified?.followerCount);

  // Threads has no connected account or saved column: only the scrape or the typed count apply.
  if (isThreads) {
    if (scraped) return { followerCount: scraped, source: 'scrape' };
    if (submitted) return { followerCount: submitted, source: 'submitted' };
    return { followerCount: 0, source: 'none' };
  }

  const connected = toCount(connectedFollowerCount);
  if (connected) return { followerCount: connected, source: 'connected' };

  if (verified?.extraction?.kind === 'pending') return { followerCount: 0, source: 'scrape_pending' };
  if (scraped) return { followerCount: scraped, source: 'scrape' };
  if (submitted) return { followerCount: submitted, source: 'submitted' };

  const stored = toCount(storedFollowerCount);
  if (stored) return { followerCount: stored, source: 'stored' };
  return { followerCount: 0, source: 'none' };
};

// A scraped or typed count is kept on the creator, so the next shortlist starts from it. A connected
// count already lives on the account.
export const shouldPersistShortlistFollowerCount = (
  decision: ShortlistFollowerDecision,
  { isThreads }: { isThreads: boolean },
): boolean => !isThreads && (decision.source === 'scrape' || decision.source === 'submitted');

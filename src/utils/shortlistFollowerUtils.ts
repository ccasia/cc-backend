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
  hasPlatformMediaKit: boolean;
  storedFollowerCount?: number | null; // connected count, else the per-platform manual count
}

// Which follower count a shortlist row saves for its platform.
//
// A scrape is the freshest reading of that profile, so it beats every stored number. While the
// scrape is still running nothing is saved: applyReadyToPitch only fills an empty pitch count, so
// writing a stored count here would make the finished scrape lose to it.
export const resolveShortlistFollowerCount = ({
  isThreads,
  verified,
  submittedFollowerCount,
  hasPlatformMediaKit,
  storedFollowerCount,
}: ResolveShortlistFollowerInput): ShortlistFollowerDecision => {
  const submitted = toCount(submittedFollowerCount);
  const scraped = toCount(verified?.followerCount);

  // Threads has no connected account or manual column: only the scrape or the typed count apply.
  if (isThreads) {
    if (scraped) return { followerCount: scraped, source: 'scrape' };
    if (submitted) return { followerCount: submitted, source: 'submitted' };
    return { followerCount: 0, source: 'none' };
  }

  if (verified?.extraction?.kind === 'pending') return { followerCount: 0, source: 'scrape_pending' };
  if (scraped) return { followerCount: scraped, source: 'scrape' };

  const stored = toCount(storedFollowerCount);
  if (hasPlatformMediaKit) return { followerCount: stored ?? 0, source: stored ? 'connected' : 'none' };
  if (submitted) return { followerCount: submitted, source: 'submitted' };
  if (stored) return { followerCount: stored, source: 'stored' };
  return { followerCount: 0, source: 'none' };
};

// A fresh reading for an unconnected platform is kept on the creator, so the next shortlist starts from it.
export const shouldPersistShortlistFollowerCount = (
  decision: ShortlistFollowerDecision,
  { isThreads, hasPlatformMediaKit }: { isThreads: boolean; hasPlatformMediaKit: boolean },
): boolean => !isThreads && !hasPlatformMediaKit && (decision.source === 'scrape' || decision.source === 'submitted');

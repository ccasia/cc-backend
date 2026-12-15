import {
  CreatorFollowerColumns,
  FollowerPlatform,
  FollowerReading,
  FollowerReadingInput,
  parsePositiveFollowerCount,
  resolveFollowerReading,
} from '@utils/followerReading';

export { DEFAULT_AGREEMENT_PLATFORM, parsePositiveFollowerCount } from '@utils/followerReading';

export type AgreementPlatform = FollowerPlatform;

export interface ResolvedAgreementFollowerCount extends FollowerReading {
  // 'override' and 'seed' are the counts the actor typed, and the only ones worth writing back
  // onto the creator.
  isActorProvided: boolean;
}

interface ResolveAgreementFollowerCountInput {
  actorRole?: string | null;
  requestedFollowerCount?: unknown;
  selectedPlatform: AgreementPlatform;
  shortlist?: FollowerReadingInput['shortlist'];
  pitch?: FollowerReadingInput['pitch'];
  creator?: CreatorFollowerColumns | null;
}

export const canOverrideAgreementFollowerCount = (role?: string | null): boolean => role === 'superadmin';

// A superadmin's typed count outranks everything on file. Any admin may type one when nothing is on
// file: a creator who never linked the account they are booked on has no other source, and a credit
// tier campaign cannot be priced without one. See resolveFollowerReading for the order.
export const resolveAgreementFollowerCount = ({
  actorRole,
  requestedFollowerCount,
  selectedPlatform,
  shortlist,
  pitch,
  creator,
}: ResolveAgreementFollowerCountInput): ResolvedAgreementFollowerCount => {
  const requested = parsePositiveFollowerCount(requestedFollowerCount);
  const reading = resolveFollowerReading({
    platform: selectedPlatform,
    creator,
    shortlist,
    pitch,
    override: canOverrideAgreementFollowerCount(actorRole) ? requested : null,
    seed: requested,
  });

  return { ...reading, isActorProvided: reading.source === 'override' || reading.source === 'seed' };
};

export const buildAgreementFollowerSnapshot = (
  followerCount: number,
  { platformChanged }: { platformChanged: boolean },
): {
  shortlistData: { followerCount?: number | null };
  pitchData: { followerCount?: string | null };
} => {
  const resolved = parsePositiveFollowerCount(followerCount);

  if (resolved) {
    return {
      shortlistData: { followerCount: resolved },
      pitchData: { followerCount: String(resolved) },
    };
  }

  // Moving the agreement onto a platform we know nothing about drops the old platform's campaign
  // snapshot. Pitch.followerCount is not that snapshot - it is the free-text count the admin typed
  // when sourcing the creator, which swapCreatorController and pitchController still read - so it
  // survives. Reads of it are already platform-gated above.
  if (platformChanged) {
    return {
      shortlistData: { followerCount: null },
      pitchData: {},
    };
  }

  return { shortlistData: {}, pitchData: {} };
};

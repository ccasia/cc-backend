import { getIo } from '@configs/socket';

/**
 * Socket room for browsers watching one submission through a public review link.
 * Review-link sockets are anonymous and join only this room (see the io.use auth in server.ts).
 */
export const reviewRoom = (submissionId: string) => `submission-review:${submissionId}`;

export type ReviewNudgeEvent =
  | 'v4:submission:updated'
  | 'v4:content:submitted'
  | 'v4:content:processed'
  | 'v4:comment:added'
  | 'v4:comment:reply:added'
  | 'v4:comment:updated'
  | 'v4:comment:deleted'
  | 'v4:comment:agreed';

export interface ReviewNudge {
  videoId?: string | null;
  commentId?: string;
  parentCommentId?: string;
  newStatus?: string;
  /** Just enough for the page to highlight a new comment; never its text. */
  comment?: { id: string; userId: string; isClientDraft: boolean };
}

/**
 * Slim "something changed" event for the review room, sent alongside (not instead of) the full
 * campaign-room event. IDs only: the page refetches through the token API, which filters what a
 * client may see, so comment text and creator-only details never travel over this socket.
 */
export const emitReviewNudge = (
  submissionId: string | null | undefined,
  event: ReviewNudgeEvent,
  data: ReviewNudge = {},
) => {
  if (!submissionId) return;
  try {
    getIo()
      .to(reviewRoom(submissionId))
      .emit(event, { submissionId, ...data });
  } catch {
    // Socket.IO isn't initialised in standalone workers; nothing is listening there anyway
  }
};

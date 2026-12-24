import type { CreatorNoteThread } from '@prisma/client';

/** How a user takes part in a campaign's notes: admins read both threads, clients only theirs. */
export type NoteRole = 'admin' | 'client';

export interface NoteUser {
  id: string;
  name: string | null;
  photoURL: string | null;
}

export interface NoteDto {
  id: string;
  campaignId: string;
  creatorId: string;
  text: string;
  thread: CreatorNoteThread;
  mentions: string[];
  isPinned: boolean;
  pinnedAt: Date | null;
  createdAt: Date;
  author: NoteUser;
}

export interface NoteSummary {
  creatorId: string;
  noteCount: number;
  unreadCount: number;
  pinned: NoteDto | null;
  lastNote: NoteDto | null;
}

export interface PinResult {
  pinned: NoteDto | null;
  unpinned: NoteDto | null;
}

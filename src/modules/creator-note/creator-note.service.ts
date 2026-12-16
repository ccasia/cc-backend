import { CreatorNoteThread, Prisma } from '@prisma/client';
import { prisma } from '@/src/prisma/prisma';
import { getIo } from '@configs/socket';
import { NoteDto, NoteRole, NoteSummary, NoteUser, PinResult } from './creator-note.types';

export class CreatorNoteError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const MAX_NOTE_LENGTH = 5000;

/*
 * Each creator has two threads:
 *   INTERNAL: campaign admins only.
 *   CLIENT:   the client's PICs (and approval-link visitors) talk to each other; admins can read it
 *             but not post.
 * Admins and clients join separate socket rooms, so an internal note never reaches a client.
 */
export const notesRoom = (campaignId: string) => `campaign-notes:${campaignId}`;
export const clientNotesRoom = (campaignId: string) => `campaign-notes-client:${campaignId}`;
/** Both rooms: for events every notes viewer should get (e.g. custom column changes). */
export const allNotesRooms = (campaignId: string) => [notesRoom(campaignId), clientNotesRoom(campaignId)];
export const notesRoomFor = (campaignId: string, role: NoteRole) =>
  role === 'client' ? clientNotesRoom(campaignId) : notesRoom(campaignId);

/** The threads a role can read. */
export const readableThreads = (role: NoteRole): CreatorNoteThread[] =>
  role === 'client' ? ['CLIENT'] : ['INTERNAL', 'CLIENT'];
/** The one thread a role posts and pins in. */
export const writableThread = (role: NoteRole): CreatorNoteThread => (role === 'client' ? 'CLIENT' : 'INTERNAL');
/** Who can read a thread / who can write (and be @mentioned) in it. */
const readersOf = (thread: CreatorNoteThread): NoteRole[] => (thread === 'CLIENT' ? ['admin', 'client'] : ['admin']);
const writersOf = (thread: CreatorNoteThread): NoteRole[] => (thread === 'CLIENT' ? ['client'] : ['admin']);
export const canPostIn = (role: NoteRole, thread: CreatorNoteThread): boolean =>
  thread === writableThread(role) || (role === 'admin' && thread === 'CLIENT');

const userSelect = { id: true, name: true, photoURL: true } satisfies Prisma.UserSelect;

const noteSelect = {
  id: true,
  campaignId: true,
  creatorId: true,
  text: true,
  mentions: true,
  isPinned: true,
  pinnedAt: true,
  createdAt: true,
  thread: true,
  author: { select: userSelect },
  guestAuthorName: true,
} satisfies Prisma.CreatorNoteSelect;

type NoteRow = Prisma.CreatorNoteGetPayload<{ select: typeof noteSelect }>;

/**
 * Comments left through an approval link have no account behind them: give them a stand-in
 * author ("Name (via link)") so every screen that shows note.author keeps working.
 */
const toDto = ({ guestAuthorName, author, ...note }: NoteRow): NoteDto => ({
  ...note,
  author: author ?? { id: `guest:${note.id}`, name: `${guestAuthorName || 'Client'} (via link)`, photoURL: null },
});
const toDtoOrNull = (note: NoteRow | null) => (note ? toDto(note) : null);

// Same superadmin definition as the isAdmin middleware.
const superadminWhere: Prisma.UserWhereInput[] = [
  { role: 'superadmin' },
  { admin: { mode: { in: ['god', 'advanced'] } } },
];

// Admins: superadmins, or admins with a CampaignAdmin row for the campaign.
const adminWhere = (campaignId: string): Prisma.UserWhereInput => ({
  role: { in: ['admin', 'superadmin'] },
  OR: [...superadminWhere, { admin: { campaignAdmin: { some: { campaignId } } } }],
});
// Clients: users of the campaign's company (same rule as checkCampaignAccess).
const clientWhere = (campaignId: string): Prisma.UserWhereInput => ({
  role: 'client',
  client: { company: { campaign: { some: { id: campaignId } } } },
});

/** Users (from `userIds`) with one of `roles` on the campaign. */
const filterAllowedUsers = async (campaignId: string, userIds: string[], roles: NoteRole[]): Promise<string[]> => {
  if (!userIds.length || !roles.length) return [];

  const users = await prisma.user.findMany({
    where: {
      id: { in: userIds },
      status: { not: 'deleted' },
      OR: roles.map((role) => (role === 'client' ? clientWhere(campaignId) : adminWhere(campaignId))),
    },
    select: { id: true },
  });

  return users.map((u) => u.id);
};

/** 'admin' or 'client' when the user has notes access on the campaign, else null. Creators get null. */
export const getNoteRole = async (userId: string, campaignId: string): Promise<NoteRole | null> => {
  const [asAdmin, asClient] = await Promise.all([
    filterAllowedUsers(campaignId, [userId], ['admin']),
    filterAllowedUsers(campaignId, [userId], ['client']),
  ]);
  if (asAdmin.length) return 'admin';
  if (asClient.length) return 'client';
  return null;
};

export const canAccessCampaignNotes = async (userId: string, campaignId: string): Promise<boolean> =>
  (await getNoteRole(userId, campaignId)) !== null;

/** The client's PICs on the campaign: who can be @mentioned in the client thread. */
const clientParticipants = (campaignId: string) =>
  prisma.user.findMany({
    where: { ...clientWhere(campaignId), status: { not: 'deleted' } },
    select: userSelect,
    orderBy: { name: 'asc' },
  });

const MENTION_PATTERN = /@\[[^\]]*\]\(([^)\s]+)\)/g;

export const parseMentionIds = (text: string): string[] => [
  ...new Set(Array.from(text.matchAll(MENTION_PATTERN), (m) => m[1])),
];

// One pinned note per thread: serialize pin changes for the same thread.
const lockThread = (tx: Prisma.TransactionClient, campaignId: string, creatorId: string, thread: CreatorNoteThread) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`creator-note:${campaignId}:${creatorId}:${thread}`}))`;

const unpinCurrent = async (
  tx: Prisma.TransactionClient,
  campaignId: string,
  creatorId: string,
  thread: CreatorNoteThread,
  exceptId?: string,
) => {
  const current = await tx.creatorNote.findFirst({
    where: { campaignId, creatorId, thread, isPinned: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (!current) return null;

  return toDto(
    await tx.creatorNote.update({
      where: { id: current.id },
      data: { isPinned: false, pinnedAt: null, pinnedById: null },
      select: noteSelect,
    }),
  );
};

/** Internal-thread events go to admins only; client-thread events to admins and clients. */
const emit = (campaignId: string, thread: CreatorNoteThread, event: string, payload: unknown) => {
  try {
    const rooms = readersOf(thread).map((role) => notesRoomFor(campaignId, role));
    getIo().to(rooms).emit(event, payload);
  } catch (error) {
    console.error(`Failed to emit ${event}:`, error);
  }
};

/**
 * Per creator, over the threads `role` can read: note and unread counts, the pin of the role's own
 * thread and the latest note. `userId` '' (approval link) has no read state.
 */
export const getSummary = async (campaignId: string, userId: string, role: NoteRole): Promise<NoteSummary[]> => {
  const threads = readableThreads(role);
  const counts = await prisma.$queryRaw<{ creatorId: string; noteCount: bigint; unreadCount: bigint }[]>`
    SELECT n."creatorId",
           COUNT(*) AS "noteCount",
           COUNT(*) FILTER (
             -- IS DISTINCT FROM so link comments (no author) still count as unread
             WHERE n."authorId" IS DISTINCT FROM ${userId}
               AND (rs."lastReadAt" IS NULL OR n."createdAt" > rs."lastReadAt")
           ) AS "unreadCount"
    FROM "CreatorNote" n
    LEFT JOIN "CreatorNoteReadState" rs
      ON rs."userId" = ${userId} AND rs."campaignId" = n."campaignId" AND rs."creatorId" = n."creatorId"
    WHERE n."campaignId" = ${campaignId}
      AND n."thread"::text = ANY(${threads})
    GROUP BY n."creatorId"
  `;

  if (!counts.length) return [];

  const [pinnedNotes, lastNotes] = await Promise.all([
    prisma.creatorNote.findMany({
      where: { campaignId, thread: writableThread(role), isPinned: true },
      select: noteSelect,
    }),
    prisma.creatorNote.findMany({
      where: { campaignId, thread: { in: threads } },
      distinct: ['creatorId'],
      orderBy: [{ creatorId: 'asc' }, { createdAt: 'desc' }],
      select: noteSelect,
    }),
  ]);

  const pinnedBy = new Map(pinnedNotes.map((n) => [n.creatorId, toDto(n)]));
  const lastBy = new Map(lastNotes.map((n) => [n.creatorId, toDto(n)]));

  return counts.map((row) => ({
    creatorId: row.creatorId,
    noteCount: Number(row.noteCount),
    unreadCount: Number(row.unreadCount),
    pinned: pinnedBy.get(row.creatorId) ?? null,
    lastNote: lastBy.get(row.creatorId) ?? null,
  }));
};

/**
 * One thread of a creator. `canPost` is false for an admin reading the client thread.
 * Admins also get both threads' note counts, for the drawer's tabs.
 */
export const getThread = async (
  campaignId: string,
  creatorId: string,
  userId: string,
  role: NoteRole,
  requested: CreatorNoteThread | null,
) => {
  const thread = requested ?? writableThread(role);
  if (!readableThreads(role).includes(thread)) throw new CreatorNoteError(403, 'Forbidden');

  const [notes, pinned, participants, readState, counts] = await Promise.all([
    prisma.creatorNote.findMany({
      where: { campaignId, creatorId, thread, isPinned: false },
      orderBy: { createdAt: 'asc' },
      select: noteSelect,
    }),
    prisma.creatorNote.findFirst({ where: { campaignId, creatorId, thread, isPinned: true }, select: noteSelect }),
    thread === 'CLIENT'
      ? clientParticipants(campaignId)
      : prisma.campaignAdmin
          .findMany({ where: { campaignId }, select: { admin: { select: { user: { select: userSelect } } } } })
          .then((rows) => rows.map((ca) => ca.admin.user)),
    prisma.creatorNoteReadState.findUnique({
      where: { userId_campaignId_creatorId: { userId, campaignId, creatorId } },
      select: { following: true },
    }),
    role === 'admin'
      ? prisma.creatorNote.groupBy({ by: ['thread'], where: { campaignId, creatorId }, _count: { _all: true } })
      : null,
  ]);

  return {
    thread,
    canPost: canPostIn(role, thread),
    notes: notes.map(toDto),
    pinned: toDtoOrNull(pinned),
    participants,
    following: readState?.following ?? true,
    ...(counts && {
      counts: {
        INTERNAL: counts.find((c) => c.thread === 'INTERNAL')?._count._all ?? 0,
        CLIENT: counts.find((c) => c.thread === 'CLIENT')?._count._all ?? 0,
      },
    }),
  };
};

const assertCreatorOnCampaign = async (campaignId: string, creatorId: string) => {
  const [pitch, shortlisted] = await Promise.all([
    prisma.pitch.findFirst({ where: { campaignId, userId: creatorId }, select: { id: true } }),
    prisma.shortListedCreator.findFirst({ where: { campaignId, userId: creatorId }, select: { id: true } }),
  ]);

  if (!pitch && !shortlisted) throw new CreatorNoteError(404, 'Creator not found on this campaign');
};

/** A note in the author's own thread (internal for admins, client for clients), or an admin's reply in the client thread. */
export const createNote = async (
  campaignId: string,
  creatorId: string,
  author: NoteUser,
  role: NoteRole,
  text: string,
  pinned: boolean,
  requested?: CreatorNoteThread,
): Promise<NoteDto> => {
  const thread = requested ?? writableThread(role);
  if (!canPostIn(role, thread)) throw new CreatorNoteError(403, 'Forbidden');
  if (pinned && thread !== writableThread(role)) throw new CreatorNoteError(403, 'Forbidden');
  await assertCreatorOnCampaign(campaignId, creatorId);

  // Only people who can write in the thread can be mentioned in it.
  const mentions = await filterAllowedUsers(campaignId, parseMentionIds(text), writersOf(thread));

  const { note, unpinned } = await prisma.$transaction(async (tx) => {
    let unpinnedNote: NoteDto | null = null;

    if (pinned) {
      await lockThread(tx, campaignId, creatorId, thread);
      unpinnedNote = await unpinCurrent(tx, campaignId, creatorId, thread);
    }

    const created = await tx.creatorNote.create({
      data: {
        campaignId,
        creatorId,
        authorId: author.id,
        thread,
        text,
        mentions,
        ...(pinned ? { isPinned: true, pinnedAt: new Date(), pinnedById: author.id } : {}),
      },
      select: noteSelect,
    });

    return { note: toDto(created), unpinned: unpinnedNote };
  });

  emit(campaignId, thread, 'creator-note:created', { campaignId, creatorId, note });
  // Creating a pinned note displaced the previous pin; tell clients so it drops back into the thread.
  if (unpinned) {
    emit(campaignId, thread, 'creator-note:pin-updated', {
      campaignId,
      creatorId,
      pinned: note,
      unpinned,
      updatedBy: author,
    });
  }

  void notifyNewNote(note).catch((error) => console.error('Failed to send creator note notifications:', error));

  return note;
};

/**
 * A comment from an approval link visitor (no account), in the client thread. Same socket event and
 * notifications as a client's note; no pinning or mentions.
 */
export const createLinkNote = async (
  campaignId: string,
  creatorId: string,
  visitor: { name: string; email: string },
  text: string,
): Promise<NoteDto> => {
  await assertCreatorOnCampaign(campaignId, creatorId);

  const note = toDto(
    await prisma.creatorNote.create({
      data: {
        campaignId,
        creatorId,
        guestAuthorName: visitor.name,
        guestAuthorEmail: visitor.email,
        thread: 'CLIENT',
        text,
        mentions: [],
      },
      select: noteSelect,
    }),
  );

  emit(campaignId, 'CLIENT', 'creator-note:created', { campaignId, creatorId, note });
  void notifyNewNote(note).catch((error) => console.error('Failed to send creator note notifications:', error));

  return note;
};

/** The client thread for one creator as a link visitor sees it: notes only, no participants or read state. */
export const getLinkThread = async (campaignId: string, creatorId: string) => {
  const [notes, pinned] = await Promise.all([
    prisma.creatorNote.findMany({
      where: { campaignId, creatorId, thread: 'CLIENT', isPinned: false },
      orderBy: { createdAt: 'asc' },
      select: noteSelect,
    }),
    prisma.creatorNote.findFirst({
      where: { campaignId, creatorId, thread: 'CLIENT', isPinned: true },
      select: noteSelect,
    }),
  ]);
  return { notes: notes.map(toDto), pinned: toDtoOrNull(pinned) };
};

export const setPinned = async (
  campaignId: string,
  creatorId: string,
  noteId: string,
  pinned: boolean,
  actor: NoteUser,
  role: NoteRole,
): Promise<PinResult> => {
  // Pins only change in the thread you can write in (admins can't pin client comments).
  const thread = writableThread(role);
  const result = await prisma.$transaction(async (tx): Promise<PinResult> => {
    await lockThread(tx, campaignId, creatorId, thread);

    const note = toDtoOrNull(
      await tx.creatorNote.findFirst({
        where: { id: noteId, campaignId, creatorId, thread },
        select: noteSelect,
      }),
    );
    if (!note) throw new CreatorNoteError(404, 'Note not found');

    if (!pinned) {
      if (!note.isPinned) return { pinned: null, unpinned: null };

      const unpinnedNote = toDto(
        await tx.creatorNote.update({
          where: { id: noteId },
          data: { isPinned: false, pinnedAt: null, pinnedById: null },
          select: noteSelect,
        }),
      );
      return { pinned: null, unpinned: unpinnedNote };
    }

    if (note.isPinned) return { pinned: note, unpinned: null };

    const unpinnedNote = await unpinCurrent(tx, campaignId, creatorId, thread, noteId);
    const pinnedNote = toDto(
      await tx.creatorNote.update({
        where: { id: noteId },
        data: { isPinned: true, pinnedAt: new Date(), pinnedById: actor.id },
        select: noteSelect,
      }),
    );
    return { pinned: pinnedNote, unpinned: unpinnedNote };
  });

  if (result.pinned || result.unpinned) {
    emit(campaignId, thread, 'creator-note:pin-updated', { campaignId, creatorId, ...result, updatedBy: actor });
  }

  return result;
};

export const markRead = async (campaignId: string, creatorId: string, userId: string) => {
  const lastReadAt = new Date();
  await prisma.creatorNoteReadState.upsert({
    where: { userId_campaignId_creatorId: { userId, campaignId, creatorId } },
    create: { userId, campaignId, creatorId, lastReadAt },
    update: { lastReadAt },
  });
  return { lastReadAt };
};

export const setFollowing = async (campaignId: string, creatorId: string, userId: string, following: boolean) => {
  await prisma.creatorNoteReadState.upsert({
    where: { userId_campaignId_creatorId: { userId, campaignId, creatorId } },
    create: { userId, campaignId, creatorId, following },
    update: { following },
  });
  return { following };
};

/**
 * Mentioned users always get a notification. Campaign admins get one unless they
 * muted the thread; superadmins outside the campaign only if they explicitly follow it.
 * Clients get client-thread notes they follow. Nobody hears about a thread they can't read.
 * The author is never notified.
 */
const notifyNewNote = async (note: NoteDto) => {
  const { campaignId, creatorId, thread } = note;

  const [campaignAdmins, readStates, campaign, creator] = await Promise.all([
    prisma.campaignAdmin.findMany({ where: { campaignId }, select: { adminId: true } }),
    prisma.creatorNoteReadState.findMany({
      where: { campaignId, creatorId },
      select: { userId: true, following: true },
    }),
    prisma.campaign.findUnique({ where: { id: campaignId }, select: { name: true } }),
    prisma.user.findUnique({ where: { id: creatorId }, select: { name: true } }),
  ]);

  const muted = new Set(readStates.filter((rs) => !rs.following).map((rs) => rs.userId));
  const followerCandidates = new Set([
    ...campaignAdmins.map((ca) => ca.adminId),
    ...readStates.filter((rs) => rs.following).map((rs) => rs.userId),
  ]);
  const followers = await filterAllowedUsers(
    campaignId,
    [...followerCandidates].filter((id) => !muted.has(id)),
    readersOf(thread),
  );

  const mentioned = new Set(note.mentions.filter((id) => id !== note.author.id));
  const recipients = new Set([...mentioned, ...followers.filter((id) => id !== note.author.id)]);
  if (!recipients.size) return;

  const authorName = note.author.name ?? (thread === 'CLIENT' ? 'The client' : 'An admin');
  const noteWord = thread === 'CLIENT' ? 'client comment' : 'note';
  const creatorName = creator?.name ?? 'a creator';
  const campaignName = campaign?.name ?? 'a campaign';
  const io = getIo();

  for (const userId of recipients) {
    const isMention = mentioned.has(userId);
    const data = await prisma.notification.create({
      data: {
        entity: 'CreatorNote',
        title: isMention ? `You were mentioned in a ${noteWord}` : `New ${noteWord}`,
        message: isMention
          ? `${authorName} mentioned you in a ${noteWord} on ${creatorName} (${campaignName})`
          : `${authorName} added a ${noteWord} on ${creatorName} (${campaignName})`,
        campaignId,
        creatorId,
        userNotification: { create: { userId } },
      },
      include: { userNotification: { select: { userId: true } } },
    });

    io.to(userId).emit('notification', data);
  }
};

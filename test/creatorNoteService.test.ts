const emit = jest.fn();
const to = jest.fn(() => ({ emit }));

jest.mock('../src/prisma/prisma', () => {
  const prisma: any = {
    user: { findMany: jest.fn(), findUnique: jest.fn() },
    campaign: { findUnique: jest.fn() },
    campaignAdmin: { findMany: jest.fn() },
    creatorNote: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      groupBy: jest.fn(),
    },
    creatorNoteReadState: { findMany: jest.fn(), findUnique: jest.fn() },
    notification: { create: jest.fn() },
    pitch: { findFirst: jest.fn() },
    shortListedCreator: { findFirst: jest.fn() },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return { prisma };
});
jest.mock('../src/config/socket', () => ({ getIo: () => ({ to }) }));

import { prisma } from '../src/prisma/prisma';
import {
  createNote,
  getSummary,
  getThread,
  parseMentionIds,
  setPinned,
} from '../src/modules/creator-note/creator-note.service';

const db = prisma as any;
const author = { id: 'admin-1', name: 'Mei Ling', photoURL: null };
const clientAuthor = { id: 'client-1', name: 'Priya', photoURL: null };
const note = (overrides: Record<string, unknown> = {}) => ({
  id: 'note-1',
  campaignId: 'camp-1',
  creatorId: 'creator-1',
  text: 'hi',
  thread: 'INTERNAL',
  mentions: [],
  isPinned: false,
  pinnedAt: null,
  createdAt: new Date(),
  author,
  ...overrides,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => jest.clearAllMocks());

/** The roles a user.findMany call filtered on: 'client' and/or 'admin'. */
const rolesQueried = (call: any[]) =>
  call[0].where.OR.map((clause: any) => (clause.role === 'client' ? 'client' : 'admin'));

describe('parseMentionIds', () => {
  it('extracts unique user ids from mention tokens', () => {
    expect(parseMentionIds('hey @[Mei Ling](u1) and @[Bob](u2), again @[Mei Ling](u1)')).toEqual(['u1', 'u2']);
  });

  it('ignores malformed tokens', () => {
    expect(parseMentionIds('@Mei Ling (u1) @[x]() @[y](a b)')).toEqual([]);
  });
});

describe('setPinned', () => {
  it('unpins the previous pinned note when pinning another', async () => {
    const previous = note({ id: 'note-0', isPinned: true });
    db.creatorNote.findFirst.mockResolvedValueOnce(note()).mockResolvedValueOnce({ id: 'note-0' });
    db.creatorNote.update
      .mockResolvedValueOnce({ ...previous, isPinned: false })
      .mockResolvedValueOnce(note({ isPinned: true }));

    const result = await setPinned('camp-1', 'creator-1', 'note-1', true, author, 'admin');

    expect(result.unpinned?.id).toBe('note-0');
    expect(result.pinned?.id).toBe('note-1');
    // Internal thread: admins' room only.
    expect(to).toHaveBeenCalledWith(['campaign-notes:camp-1']);
    expect(emit).toHaveBeenCalledWith('creator-note:pin-updated', expect.objectContaining({ updatedBy: author }));
  });

  it('unpinning keeps the note and only clears the flag', async () => {
    db.creatorNote.findFirst.mockResolvedValueOnce(note({ isPinned: true }));
    db.creatorNote.update.mockResolvedValueOnce(note());

    const result = await setPinned('camp-1', 'creator-1', 'note-1', false, author, 'admin');

    expect(db.creatorNote.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isPinned: false, pinnedAt: null, pinnedById: null } }),
    );
    expect(result).toEqual({ pinned: null, unpinned: expect.objectContaining({ id: 'note-1' }) });
  });

  it('404s for a note outside the thread', async () => {
    db.creatorNote.findFirst.mockResolvedValueOnce(null);
    await expect(setPinned('camp-1', 'creator-1', 'nope', true, author, 'admin')).rejects.toMatchObject({
      status: 404,
    });
  });

  it("only looks in the actor's own thread, so admins can't pin client comments", async () => {
    db.creatorNote.findFirst.mockResolvedValueOnce(null);
    await expect(setPinned('camp-1', 'creator-1', 'client-note', true, author, 'admin')).rejects.toMatchObject({
      status: 404,
    });
    expect(db.creatorNote.findFirst.mock.calls[0][0].where.thread).toBe('INTERNAL');
  });
});

describe('createNote', () => {
  it('keeps only allowed mentions and notifies mentions + followers, never the author or muted admins', async () => {
    db.pitch.findFirst.mockResolvedValue({ id: 'pitch-1' });
    db.shortListedCreator.findFirst.mockResolvedValue(null);
    // 1st call: mention filtering. 2nd call: follower filtering.
    db.user.findMany
      .mockResolvedValueOnce([{ id: 'admin-2' }])
      .mockResolvedValueOnce([{ id: 'admin-1' }, { id: 'admin-3' }]);
    db.creatorNote.create.mockImplementation(({ data }: any) => Promise.resolve(note({ mentions: data.mentions })));
    db.campaignAdmin.findMany.mockResolvedValue([
      { adminId: 'admin-1' },
      { adminId: 'admin-3' },
      { adminId: 'admin-4' },
    ]);
    db.creatorNoteReadState.findMany.mockResolvedValue([{ userId: 'admin-4', following: false }]);
    db.campaign.findUnique.mockResolvedValue({ name: 'Camp' });
    db.user.findUnique.mockResolvedValue({ name: 'Creator' });
    db.notification.create.mockResolvedValue({});

    const created = await createNote(
      'camp-1',
      'creator-1',
      author,
      'admin',
      'hi @[A2](admin-2) @[Client](client-1)',
      false,
    );
    await flush();

    expect(created.mentions).toEqual(['admin-2']);
    // Internal notes: only admins can be mentioned or notified.
    expect(rolesQueried(db.user.findMany.mock.calls[0])).toEqual(['admin']);
    expect(rolesQueried(db.user.findMany.mock.calls[1])).toEqual(['admin']);
    expect(db.creatorNote.create.mock.calls[0][0].data.thread).toBe('INTERNAL');
    expect(to).toHaveBeenCalledWith(['campaign-notes:camp-1']);
    // admin-4 muted, so it must not be offered as a follower candidate.
    expect(db.user.findMany.mock.calls[1][0].where.id.in).not.toContain('admin-4');
    const notified = db.notification.create.mock.calls.map((c: any) => c[0].data.userNotification.create.userId);
    expect(notified.sort()).toEqual(['admin-2', 'admin-3']);
    expect(emit).toHaveBeenCalledWith('creator-note:created', expect.objectContaining({ creatorId: 'creator-1' }));
  });

  it('rejects creators not on the campaign', async () => {
    db.pitch.findFirst.mockResolvedValue(null);
    db.shortListedCreator.findFirst.mockResolvedValue(null);
    await expect(createNote('camp-1', 'stranger', author, 'admin', 'hi', false)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("puts a client's note in the client thread, mentions clients only, and tells both rooms", async () => {
    db.pitch.findFirst.mockResolvedValue({ id: 'pitch-1' });
    db.shortListedCreator.findFirst.mockResolvedValue(null);
    db.user.findMany.mockResolvedValueOnce([{ id: 'client-2' }]).mockResolvedValueOnce([]);
    db.creatorNote.create.mockImplementation(({ data }: any) =>
      Promise.resolve(note({ thread: data.thread, mentions: data.mentions, author: clientAuthor })),
    );
    db.campaignAdmin.findMany.mockResolvedValue([{ adminId: 'admin-1' }]);
    db.creatorNoteReadState.findMany.mockResolvedValue([{ userId: 'client-3', following: true }]);
    db.campaign.findUnique.mockResolvedValue({ name: 'Camp' });
    db.user.findUnique.mockResolvedValue({ name: 'Creator' });
    db.notification.create.mockResolvedValue({});

    await createNote('camp-1', 'creator-1', clientAuthor, 'client', 'hi @[Wei](client-2) @[Mei](admin-1)', false);
    await flush();

    expect(db.creatorNote.create.mock.calls[0][0].data.thread).toBe('CLIENT');
    // Mentions: writers of the client thread (clients). Followers: its readers (admins and clients).
    expect(rolesQueried(db.user.findMany.mock.calls[0])).toEqual(['client']);
    expect(rolesQueried(db.user.findMany.mock.calls[1]).sort()).toEqual(['admin', 'client']);
    expect(to).toHaveBeenCalledWith(['campaign-notes:camp-1', 'campaign-notes-client:camp-1']);
  });
});

describe('getThread', () => {
  beforeEach(() => {
    db.creatorNote.findMany.mockResolvedValue([]);
    db.creatorNote.findFirst.mockResolvedValue(null);
    db.campaignAdmin.findMany.mockResolvedValue([]);
    db.user.findMany.mockResolvedValue([]);
    db.creatorNoteReadState.findUnique.mockResolvedValue(null);
    db.creatorNote.groupBy.mockResolvedValue([
      { thread: 'INTERNAL', _count: { _all: 2 } },
      { thread: 'CLIENT', _count: { _all: 5 } },
    ]);
  });

  it('refuses the internal thread to a client', async () => {
    await expect(getThread('camp-1', 'creator-1', 'client-1', 'client', 'INTERNAL')).rejects.toMatchObject({
      status: 403,
    });
    expect(db.creatorNote.findMany).not.toHaveBeenCalled();
  });

  it('gives a client their own thread by default, with no tab counts', async () => {
    const thread = await getThread('camp-1', 'creator-1', 'client-1', 'client', null);
    expect(thread).toMatchObject({ thread: 'CLIENT', canPost: true });
    expect(thread).not.toHaveProperty('counts');
    expect(db.creatorNote.findMany.mock.calls[0][0].where.thread).toBe('CLIENT');
  });

  it('lets an admin read the client thread without posting, with both counts', async () => {
    const thread = await getThread('camp-1', 'creator-1', 'admin-1', 'admin', 'CLIENT');
    expect(thread).toMatchObject({ thread: 'CLIENT', canPost: false, counts: { INTERNAL: 2, CLIENT: 5 } });
  });
});

describe('getSummary', () => {
  it("counts only the client thread for a client, and uses the client thread's pin", async () => {
    db.$queryRaw.mockResolvedValue([{ creatorId: 'creator-1', noteCount: BigInt(1), unreadCount: BigInt(0) }]);
    db.creatorNote.findMany.mockResolvedValue([]);

    await getSummary('camp-1', 'client-1', 'client');

    expect(db.$queryRaw.mock.calls[0]).toContainEqual(['CLIENT']);
    expect(db.creatorNote.findMany.mock.calls[0][0].where).toMatchObject({ thread: 'CLIENT', isPinned: true });
    expect(db.creatorNote.findMany.mock.calls[1][0].where).toMatchObject({ thread: { in: ['CLIENT'] } });
  });
});

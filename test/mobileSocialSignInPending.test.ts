jest.mock('../src/prisma/prisma', () => ({
  prisma: {
    user: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    emailVerification: { deleteMany: jest.fn() },
    refreshToken: { create: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../src/utils/google', () => ({ verifyGoogleIdToken: jest.fn() }));
jest.mock('../src/utils/apple', () => ({}));
jest.mock('../src/config/nodemailer.config', () => ({}));
jest.mock('../src/config/cloudStorage.config', () => ({}));
jest.mock('../src/service/authServices', () => ({}));
jest.mock('../src/controller/kanbanController', () => ({}));
jest.mock('../src/helper/registeredCreatorSpreadsheet', () => ({}));
jest.mock('../src/service/whatsappSetting', () => jest.fn());
jest.mock('../src/modules/gamification', () => ({ progressAchievement: jest.fn() }));
jest.mock('otplib', () => ({ generate: jest.fn(), generateSecret: jest.fn(), verify: jest.fn() }));

import { prisma } from '../src/prisma/prisma';
import { verifyGoogleIdToken } from '../src/utils/google';
import { googleLogin } from '../src/controller/mobile/authController';

const db = prisma as any;

const pendingCreator = {
  id: 'u1',
  email: 'Creator@Example.com',
  role: 'creator',
  status: 'pending',
  googleId: null,
  googleEmail: null,
  googleUnlinkedAt: null,
};

const mockRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const signIn = async (claims: { email: string; emailVerified: boolean }) => {
  (verifyGoogleIdToken as jest.Mock).mockResolvedValue({ sub: 'g-sub', name: 'C', ...claims });
  const res = mockRes();
  await googleLogin({ body: { idToken: 'token' } } as any, res);
  return res;
};

beforeAll(() => {
  process.env.ACCESSKEY = 'a';
  process.env.REFRESHKEY = 'r';
});

beforeEach(() => {
  db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(pendingCreator);
  db.user.update.mockImplementation(({ data }: any) => ({ ...pendingCreator, ...data }));
  db.$transaction.mockImplementation((ops: any[]) => Promise.all(ops));
  db.user.findUnique.mockResolvedValue({ ...pendingCreator, status: 'active' });
});

describe('mobile social sign-in onto a pending account', () => {
  it('activates the account and clears email verification rows', async () => {
    const res = await signIn({ email: 'creator@example.com', emailVerified: true });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { status: 'active' } });
    expect(db.emailVerification.deleteMany).toHaveBeenCalledWith({ where: { user: { id: 'u1' } } });
    const updates = db.user.update.mock.calls.map(([arg]: any) => arg.data);
    expect(updates.some((d: any) => 'isPhoneVerified' in d)).toBe(false);
  });

  it('does not link or activate when the provider email is unverified', async () => {
    const res = await signIn({ email: 'creator@example.com', emailVerified: false });

    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.emailVerification.deleteMany).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalledWith(200);
  });

  it('leaves a non-creator pending account alone', async () => {
    db.user.findFirst.mockReset();
    const pendingClient = { ...pendingCreator, role: 'client' };
    db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(pendingClient);
    db.user.update.mockImplementation(({ data }: any) => ({ ...pendingClient, ...data }));

    const res = await signIn({ email: 'creator@example.com', emailVerified: true });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(db.user.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'active' } }));
  });
});

jest.mock('../src/prisma/prisma', () => ({
  prisma: {
    user: { update: jest.fn() },
    emailVerification: { deleteMany: jest.fn() },
    refreshToken: { create: jest.fn() },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));
jest.mock('../src/config/nodemailer.config', () => ({}));
jest.mock('../src/service/authServices', () => ({}));
jest.mock('../src/service/userServices', () => ({}));
jest.mock('../src/utils/jwtHelper', () => ({}));
jest.mock('../src/config/cloudStorage.config', () => ({}));
jest.mock('../src/controller/kanbanController', () => ({}));
jest.mock('../src/helper/registeredCreatorSpreadsheet', () => ({}));
jest.mock('../src/service/google_sheets/sheets', () => ({}));
jest.mock('../src/service/xeroClientService', () => ({}));
jest.mock('../src/utils/apple', () => ({}));
jest.mock('../src/config/socket', () => ({}));
jest.mock('qrcode', () => ({}));
jest.mock('otplib', () => {
  let n = 0;
  return {
    generateSecret: () => `secret-${++n}`,
    generate: async ({ secret }: { secret: string }) => `code-for-${secret}`,
    verify: async ({ token, secret }: { token: string; secret: string }) => ({ valid: token === `code-for-${secret}` }),
    generateURI: jest.fn(),
  };
});

const sent: { to: string; token: string }[] = [];
jest.mock('../src/service/whatsappSetting', () =>
  jest.fn().mockImplementation(() => ({
    initialize: jest.fn().mockResolvedValue({ success: true }),
    sendVerificationCode: jest.fn(async (to: string, token: string) => sent.push({ to, token })),
  })),
);

import { MemoryStore, Session } from 'express-session';
import { prisma } from '../src/prisma/prisma';
import { resendVerificationCode, verifyCode } from '../src/controller/authController';

const db = prisma as any;

// Mirrors express-session's own store.generate (index.js), which regenerate() calls.
const makeReq = () => {
  const store = new MemoryStore() as any;
  const req: any = { sessionStore: store, sessionID: 'original', headers: {}, ip: '127.0.0.1' };
  store.generate = (r: any) => {
    r.sessionID = 'regenerated';
    r.session = new Session(r);
  };
  req.session = new Session(req, {
    otp: {
      secret: 'secret-0',
      phone: '+60135792468',
      sentAt: new Date(0),
      attempts: 0,
      isCodeUsed: false,
      userId: 'u1',
    },
  } as any);
  return req;
};

const mockRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

beforeAll(() => {
  process.env.ACCESSKEY = 'a';
  process.env.REFRESHKEY = 'r';
});

describe('resend then verify a sign-up code', () => {
  it('keeps the user and attempt count across the session regenerate', async () => {
    db.user.update.mockResolvedValue({ id: 'u1', email: 'c@example.com' });
    const req = makeReq();

    const resendRes = mockRes();
    await resendVerificationCode(req, resendRes);
    expect(resendRes.status).toHaveBeenCalledWith(200);
    expect(req.sessionID).toBe('regenerated');
    expect(req.session.otp).toMatchObject({ userId: 'u1', attempts: 1, phone: '+60135792468' });

    req.body = { code: sent[sent.length - 1].token };
    const verifyRes = mockRes();
    await verifyCode(req, verifyRes);

    expect(verifyRes.status).toHaveBeenCalledWith(200);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { status: 'active', isPhoneVerified: true },
    });
  });
});

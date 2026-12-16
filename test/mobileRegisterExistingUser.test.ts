jest.mock('../src/prisma/prisma', () => ({
  prisma: {
    user: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../src/utils/google', () => ({}));
jest.mock('../src/utils/apple', () => ({}));
jest.mock('../src/config/nodemailer.config', () => ({}));
jest.mock('../src/config/cloudStorage.config', () => ({}));
jest.mock('../src/service/authServices', () => ({}));
jest.mock('../src/controller/kanbanController', () => ({ createKanbanBoard: jest.fn() }));
jest.mock('../src/helper/registeredCreatorSpreadsheet', () => ({}));
jest.mock('../src/modules/gamification', () => ({}));
jest.mock('otplib', () => ({ generateSecret: () => 's', generate: async () => '123456', verify: jest.fn() }));
jest.mock('../src/service/whatsappSetting', () =>
  jest.fn().mockImplementation(() => ({
    initialize: jest.fn().mockResolvedValue({ success: true }),
    sendVerificationCode: jest.fn(),
  })),
);

import { prisma } from '../src/prisma/prisma';
import { register } from '../src/controller/mobile/authController';

const db = prisma as any;
const tx = {
  user: {
    delete: jest.fn(),
    create: jest.fn(async ({ data }: any) => ({ id: 'new', ...data })),
  },
  creator: { create: jest.fn() },
  interest: { createMany: jest.fn() },
  emailVerification: { create: jest.fn() },
};

const body = {
  name: 'Creator',
  email: 'creator@example.com',
  password: 'Passw0rd!',
  hasAcceptedTermsAndPrivacy: true,
  creatorData: {
    phone: '60 135792468',
    Nationality: 'Malaysia',
    state: 'Johor',
    pronounce: 'they/them',
    birthDate: '1999-01-01',
    employment: 'student',
    languages: ['English'],
    interests: ['Art', 'Business', 'Automotive'],
    instagramProfileLink: 'https://instagram.com/x',
  },
};

const run = async (status: string) => {
  db.user.findFirst.mockResolvedValue({ id: 'old', email: body.email, status });
  db.$transaction.mockImplementation((fn: any) => fn(tx));
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  await register({ body, session: {} } as any, res);
  return res;
};

beforeAll(() => {
  process.env.ACCESSKEY = 'a';
});

describe('mobile register with an existing email', () => {
  it('replaces an abandoned pending sign-up', async () => {
    const res = await run('pending');

    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'old' } });
    expect(tx.user.create).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it.each(['active', 'deleted', 'banned', 'blacklisted', 'suspended', 'spam', 'rejected', 'guest'])(
    'refuses and keeps a %s account',
    async (status) => {
      const res = await run(status);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(tx.user.delete).not.toHaveBeenCalled();
    },
  );
});

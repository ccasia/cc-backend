import { prisma } from '@/src/prisma/prisma';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma, Employment } from '@prisma/client';
import jwt, { Secret } from 'jsonwebtoken';
import { generateRandomString } from '@/src/utils/randomString';
import dayjs from 'dayjs';
import { creatorVerificationEmail, mobileCreatorVerificationEmail } from '@/src/config/nodemailer.config';
import { uploadProfileImage } from '@/src/config/cloudStorage.config';
import { handleChangePassword } from '@/src/service/authServices';
import { z } from 'zod';
import { getRefreshTokenExpiryDate, hashToken, verifyRefreshToken } from '@/src/utils/tokens';
import { delay } from 'bullmq';
import appleSignin from 'apple-signin-auth';
import crypto from 'crypto';
import { createKanbanBoard } from '../kanbanController';
import { saveCreatorToSpreadsheet } from '@/src/helper/registeredCreatorSpreadsheet';
import { exchangeAppleAuthorizationCode, exchangeAppleRefreshToken, revokeAppleToken } from '@/src/utils/apple';
import { verifyGoogleIdToken } from '@/src/utils/google';
import WhatsappSetting from '@/src/service/whatsappSetting';
import { progressAchievement } from '@/src/modules/gamification';
import { generate, generateSecret, verify } from 'otplib';
import { getCountryShortCode, normalizePhone } from '@/src/service/phone_number';

interface MobileCreatorData {
  phone?: string;
  Nationality?: string;
  state?: string;
  city?: string;
  pronounce?: string;
  birthDate?: string | null;
  employment?: string;
  languages?: string[];
  interests?: (string | { name: string })[];
  instagram?: string;
  tiktok?: string;
  instagramProfileLink?: string;
  tiktokProfileLink?: string;
  location?: string;
  referralCode?: string;
}

const generateNumericCode = (length = 6): string =>
  crypto
    .randomInt(0, 10 ** length)
    .toString()
    .padStart(length, '0');

const isEmployment = (value?: string): value is Employment =>
  value != null && (Object.values(Employment) as string[]).includes(value);

export const login = async (
  req: Request<{}, {}, { email: string; password: string; ipAddress: string; userAgent: string }>,
  res: Response,
) => {
  const { email, password, ipAddress, userAgent } = req.body;

  try {
    // Validation checking on server
    if (!email.match(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/g)) {
      return res.status(400).json({ message: 'Please enter the correct email format', success: false });
    }

    const user = await prisma.user.findFirst({
      where: {
        email: {
          mode: 'insensitive',
          equals: email,
        },
        role: 'creator',
      },
    });

    if (!user) return res.status(404).json({ message: 'User not found', success: false });

    switch (user.status) {
      case 'banned':
        return res.status(400).json({ message: 'Account banned.' });
      case 'pending':
        return res.status(400).json({ message: 'Account pending.' });
      case 'blacklisted':
        return res.status(400).json({ message: 'Account blacklisted.' });
      case 'suspended':
        return res.status(400).json({ message: 'Account suspended.' });
      case 'spam':
        return res.status(400).json({ message: 'Account spam.' });
      case 'rejected':
        return res.status(400).json({ message: 'Account rejected.' });
      case 'deleted':
        return res.status(400).json({ message: 'Account not found.' });
    }

    const isMatch = await bcrypt.compare(password, user.password as string);

    if (!isMatch) {
      return res.status(404).json({ message: 'Wrong password' });
    }

    const accessToken = jwt.sign({ userId: user.id, email: user.email }, process.env.ACCESSKEY!, { expiresIn: '15m' });
    const refreshToken = jwt.sign({ userId: user.id, email: user.email }, process.env.REFRESHKEY!, {
      expiresIn: '30d',
    });

    await prisma.refreshToken.create({
      data: {
        tokenHash: hashToken(refreshToken),
        userId: user.id,
        expiresAt: dayjs().add(30, 'days').toDate(),
        ipAddress,
        userAgent,
      },
    });

    if (user.role === 'creator') {
      void progressAchievement({ userId: user.id, code: 'first-light', sourceId: 'first-login' });
    }

    return res.status(200).json({ user, token: { accessToken, refreshToken } });
  } catch (err) {
    console.log(err);
    return res.status(500).json(err);
  }
};

export const register = async (
  req: Request<
    {},
    {},
    {
      name: string;
      email: string;
      password: string;
      hasAcceptedTermsAndPrivacy: boolean;
      creatorData?: MobileCreatorData;
    }
  >,
  res: Response,
) => {
  const { name, email, password, hasAcceptedTermsAndPrivacy, creatorData } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ success: false, message: 'Name, email, and password are required' });
  }

  if (hasAcceptedTermsAndPrivacy !== true) {
    return res.status(400).json({ success: false, message: 'Please check the consent box to continue.' });
  }

  if (!email.match(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/)) {
    return res.status(400).json({ success: false, message: 'Please enter the correct email format' });
  }

  // Mirror web yup validation (cc-frontend src/sections/creator/form/creatorForm.jsx:88-126).
  if (creatorData) {
    const missing: string[] = [];
    if (!creatorData.Nationality) missing.push('Nationality');
    if (!creatorData.city && !creatorData.state) missing.push('city or state');
    if (!creatorData.phone || creatorData.phone.trim().length < 7) missing.push('phone');
    if (!creatorData.pronounce) missing.push('pronounce');
    if (!creatorData.birthDate) missing.push('birthDate');
    if (!creatorData.languages || creatorData.languages.length < 1) missing.push('languages (min 1)');
    if (!creatorData.interests || creatorData.interests.length < 3) missing.push('interests (min 3)');
    const hasSocial =
      (creatorData.instagramProfileLink && creatorData.instagramProfileLink.trim().length > 0) ||
      (creatorData.tiktokProfileLink && creatorData.tiktokProfileLink.trim().length > 0);
    if (!hasSocial) missing.push('instagramProfileLink or tiktokProfileLink');
    if (missing.length > 0) {
      return res.status(400).json({ success: false, message: `Missing required fields: ${missing.join(', ')}` });
    }
  }

  // Stored phoneNumber keeps the "<code> <number>" format check-phone matches on;
  // only the WhatsApp send uses E.164.
  const phone = creatorData?.phone
    ? normalizePhone(creatorData.phone, getCountryShortCode(creatorData.Nationality ?? null))
    : null;

  if (phone?.status === 'invalid') {
    return res.status(400).json({ success: false, message: 'Please enter a valid phone number' });
  }

  try {
    const normalizedEmail = email.toLowerCase();

    const existing = await prisma.user.findFirst({
      where: { email: { mode: 'insensitive', equals: normalizedEmail } },
    });

    // Only an abandoned 'pending' sign-up may be replaced. Every other status
    // (active, deleted archives, banned/suspended/etc., guests) must survive.
    if (existing && existing.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'Email already exists' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const { user, shortCode } = await prisma.$transaction(async (tx) => {
      // Abandoned, unverified attempt for this email — wipe it so this one starts clean.
      // Requires onDelete: Cascade from creator / interest / emailVerification -> user.
      if (existing?.status === 'pending') {
        await tx.user.delete({ where: { id: existing.id } });
      }

      const user = await tx.user.create({
        data: {
          email: normalizedEmail,
          password: hashedPassword,
          role: 'creator',
          name,
          phoneNumber: creatorData?.phone || '',
          country: creatorData?.Nationality || '',
          city: creatorData?.city || creatorData?.state || '',
          referralCode: creatorData?.referralCode || null,
          hasAcceptedTermsAndPrivacy,
        },
      });

      const creatorObj: Prisma.CreatorUncheckedCreateInput = {
        userId: user.id,
        isOnBoardingFormCompleted: !!creatorData,
      };

      if (creatorData) {
        Object.assign(creatorObj, {
          instagram: creatorData.instagram || '',
          pronounce: creatorData.pronounce || '',
          location: creatorData.location || '',
          birthDate: creatorData.birthDate ? new Date(creatorData.birthDate) : null,
          employment: creatorData.employment || '',
          tiktok: creatorData.tiktok || '',
          languages: creatorData.languages || [],
          instagramProfileLink: creatorData.instagramProfileLink || '',
          tiktokProfileLink: creatorData.tiktokProfileLink || '',
          state: creatorData.state || '',
        });
      }

      await tx.creator.create({ data: creatorObj });

      if (creatorData?.interests && creatorData.interests.length > 0) {
        const interestsToCreate = creatorData.interests.map((interest) => {
          const interestName = typeof interest === 'string' ? interest : interest.name;
          return { name: interestName, userId: user.id };
        });
        await tx.interest.createMany({ data: interestsToCreate });
      }

      const token = jwt.sign({ id: user.id }, process.env.ACCESSKEY as Secret, { expiresIn: '15m' });
      const shortCode = generateNumericCode();

      await tx.emailVerification.create({
        data: {
          shortCode,
          user: { connect: { id: user.id } },
          expiredAt: dayjs().add(15, 'minute').toDate(),
          token,
        },
      });

      return { user, shortCode };
    });

    await createKanbanBoard(user.id, 'creator');

    // Send AFTER commit — never do network I/O inside a transaction.
    try {
      const whatsapp = new WhatsappSetting();
      await whatsapp.initialize();

      const secret = generateSecret();

      // Generate current token
      const token = await generate({ secret });

      const whatsappPhone = phone?.status === 'valid' ? phone.e164 : user.phoneNumber!;

      req.session.otp = {
        secret,
        phone: whatsappPhone,
        sentAt: dayjs().toDate(),
        attempts: 0,
        isCodeUsed: false,
        userId: user.id,
      };

      await whatsapp.sendVerificationCode(whatsappPhone, token);
      // await mobileCreatorVerificationEmail(user.email, shortCode);
    } catch (mailError) {
      console.error('Verification code send failed:', mailError);
      // Account + code exist and are valid; the client can fall back to the resend endpoint.
      return res.status(201).json({
        success: true,
        emailSent: false,
        message: 'Account created but the verification email failed to send. Please resend.',
        email: user.email,
        phoneNumber: user.phoneNumber,
      });
    }

    return res.status(201).json({
      success: true,
      emailSent: true,
      message: 'Verification email sent',
      email: user.email,
      phoneNumber: user.phoneNumber,
    });
  } catch (error) {
    console.error('Mobile creator registration error:', error);
    return res
      .status(400)
      .json({ success: false, message: error instanceof Error ? error.message : 'Error registering creator' });
  }
};

export const updateProfile = async (
  req: Request<
    {},
    {},
    {
      name?: string;
      phone?: string;
      Nationality?: string;
      city?: string;
      pronounce?: string;
      birthDate?: string | null;
      instagramProfileLink?: string;
      tiktokProfileLink?: string;
    }
  >,
  res: Response,
) => {
  // `authenticate` middleware sets req.userId from session OR JWT bearer token
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const { name, phone, Nationality, city, pronounce, birthDate, instagramProfileLink, tiktokProfileLink } = req.body;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: {
          ...(name !== undefined && { name }),
          ...(phone !== undefined && { phoneNumber: phone }),
          ...(Nationality !== undefined && { country: Nationality }),
          ...(city !== undefined && { city }),
        },
      });

      if (
        updatedUser.role === 'creator' &&
        (pronounce !== undefined ||
          birthDate !== undefined ||
          instagramProfileLink !== undefined ||
          tiktokProfileLink !== undefined)
      ) {
        await tx.creator.update({
          where: { userId },
          data: {
            ...(pronounce !== undefined && { pronounce }),
            ...(birthDate !== undefined && {
              birthDate: birthDate ? new Date(birthDate) : null,
            }),
            ...(instagramProfileLink !== undefined && { instagramProfileLink }),
            ...(tiktokProfileLink !== undefined && { tiktokProfileLink }),
          },
        });
      }

      return updatedUser;
    });

    await createKanbanBoard(result.id, 'creator');

    return res.status(200).json({ success: true, message: 'Profile updated', user: result });
  } catch (error) {
    console.error('Mobile profile update error:', error);
    return res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Update failed' });
  }
};

export const updatePhoto = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const image = (req.files as any)?.image;
    const remove = req.body?.remove === true || req.body?.remove === 'true';

    if (!image && !remove) {
      return res.status(400).json({ success: false, message: 'No image or remove flag provided' });
    }

    let photoURL: string | null = null;

    if (image) {
      // Prefix with userId so concurrent uploads from different users don't collide in GCS.
      const original = (image.name as string) || 'profile.jpg';
      const ext = original.includes('.') ? original.slice(original.lastIndexOf('.')) : '.jpg';
      const fileName = `${userId}-${Date.now()}${ext}`;
      photoURL = await uploadProfileImage(image.tempFilePath, fileName, 'creator');
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { photoURL },
      select: { id: true, photoURL: true },
    });

    return res.status(200).json({ success: true, photoURL: updated.photoURL });
  } catch (error) {
    console.error('Mobile photo update error:', error);
    return res
      .status(500)
      .json({ success: false, message: error instanceof Error ? error.message : 'Photo update failed' });
  }
};

export const changePasword = async (
  req: Request<{}, {}, { currentPassword: string; newPassword: string }>,
  res: Response,
) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const schema = z.object({
    // Optional: social-only users (Apple/Google) have no current password to
    // supply — they're SETTING one. The verify below only runs when a password
    // actually exists on the account.
    currentPassword: z.string().optional(),
    newPassword: z
      .string()
      .min(8)
      .regex(/[0-9]/)
      .regex(/[@$!%*?&#]/)
      .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p)),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, message: 'Invalid password format' });
  }

  const { currentPassword, newPassword } = parsed.data;

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Only accounts that already have a local password must prove the current
    // one. Social-only users (no password) skip straight to setting a new one.
    if (!user.googleId && user.password) {
      if (!currentPassword) {
        return res.status(400).json({ success: false, message: 'Current password is required' });
      }
      const isMatch = await bcrypt.compare(currentPassword, user.password);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Wrong current password' });
      }
    }

    const latestPassword = await bcrypt.hash(newPassword, 10);
    await handleChangePassword({ userId, latestPassword });

    return res.status(200).json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    console.error('Mobile change password error:', error);
    return res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : 'Password update failed',
    });
  }
};

export const forgotPassword = async (req: Request<{}, {}, { phone: string }>, res: Response) => {
  const { phone } = req.body;

  if (!phone) {
    return res.status(400).json({ success: false, message: 'Phone number is required' });
  }

  const genericMessage = 'If an account exists for this phone number, a reset code has been sent.';

  try {
    const user = await prisma.user.findFirst({ where: { phoneNumber: phone.trim() } });

    if (!user || !user.phoneNumber) {
      return res.status(200).json({ success: true, message: genericMessage });
    }

    const code = generateNumericCode(6);

    await prisma.resetPasswordToken.upsert({
      where: { userId: user.id },
      update: {
        token: code,
        used: false,
        attempts: 0,
        expiresAt: dayjs().add(15, 'minute').toDate(),
        createdAt: new Date(),
      },
      create: { userId: user.id, token: code, used: false, expiresAt: dayjs().add(15, 'minute').toDate() },
    });

    const whatsapp = new WhatsappSetting();
    await whatsapp.initialize();
    await whatsapp.sendVerificationCode(user.phoneNumber, code);

    return res.status(200).json({ success: true, message: genericMessage });
  } catch (error) {
    console.error('Mobile forgot password error:', error);
    return res.status(500).json({ success: false, message: 'Failed to process request' });
  }
};

type ResetCodeCheck =
  | { ok: true; userId: string; resetRecordId: string }
  | { ok: false; status: number; message: string };

const checkResetCode = async (userId: string, code: string): Promise<ResetCodeCheck> => {
  const resetRecord = await prisma.resetPasswordToken.findUnique({ where: { userId } });
  if (!resetRecord || resetRecord.used || !resetRecord.token) {
    return { ok: false, status: 400, message: 'Invalid or expired code' };
  }

  if (resetRecord.attempts >= 5) {
    return { ok: false, status: 429, message: 'Too many attempts. Please request a new code.' };
  }

  if (!resetRecord.expiresAt || resetRecord.expiresAt < new Date()) {
    return { ok: false, status: 410, message: 'Code expired. Please request a new one.' };
  }

  if (resetRecord.token !== code) {
    await prisma.resetPasswordToken.update({ where: { id: resetRecord.id }, data: { attempts: { increment: 1 } } });
    return { ok: false, status: 401, message: 'Incorrect code' };
  }

  return { ok: true, userId, resetRecordId: resetRecord.id };
};

// export const verifyResetCode = async (req: Request<{}, {}, { phone: string; code: string }>, res: Response) => {
//   const { phone, code } = req.body;

//   if (!phone || !code) {
//     return res.status(400).json({ success: false, message: 'Phone number and code are required' });
//   }

//   try {
//     const user = await prisma.user.findFirst({ where: { phoneNumber: phone.trim() } });
//     if (!user) {
//       return res.status(400).json({ success: false, message: 'Invalid or expired code' });
//     }

//     const result = await checkResetCode(user.id, code);
//     if (!result.ok) {
//       return res.status(result.status).json({ success: false, message: result.message });
//     }

//     return res.status(200).json({ success: true, message: 'Code verified' });
//   } catch (error) {
//     console.error('Mobile verify reset code error:', error);
//     return res.status(500).json({ success: false, message: 'Failed to verify code' });
//   }
// };

// export const resetPassword = async (
//   req: Request<{}, {}, { phone: string; code: string; password: string }>,
//   res: Response,
// ) => {
//   const { phone, code, password } = req.body;

//   if (!phone || !code || !password) {
//     return res.status(400).json({ success: false, message: 'Phone number, code, and password are required' });
//   }

//   if (password.length < 8) {
//     return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
//   }

//   try {
//     const user = await prisma.user.findFirst({ where: { phoneNumber: phone.trim() } });
//     if (!user) {
//       return res.status(400).json({ success: false, message: 'Invalid or expired code' });
//     }

//     const result = await checkResetCode(user.id, code);
//     if (!result.ok) {
//       return res.status(result.status).json({ success: false, message: result.message });
//     }

//     const hashedPassword = await bcrypt.hash(password, 10);

//     await prisma.$transaction([
//       prisma.user.update({ where: { id: result.userId }, data: { password: hashedPassword } }),
//       prisma.resetPasswordToken.delete({ where: { id: result.resetRecordId } }),
//     ]);

//     return res.status(200).json({ success: true, message: 'Password updated successfully' });
//   } catch (error) {
//     console.error('Mobile reset password error:', error);
//     return res.status(500).json({ success: false, message: 'Failed to reset password' });
//   }
// };

export const tokenRefresh = async (req: Request, res: Response) => {
  try {
    const refreshSchema = z.object({ refreshToken: z.string().min(1) });
    const parsed = refreshSchema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ success: false, message: 'Refresh token required' });
    }

    const { refreshToken } = parsed.data;

    let payload: { userId: string; email: string };

    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired refresh token',
      });
    }

    const tokenHash = hashToken(refreshToken);

    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: { id: true, email: true, name: true, isActive: true, status: true },
        },
      },
    });

    if (!stored) {
      // Nuke the entire family (revoke ALL tokens from this login session)
      await prisma.refreshToken.deleteMany({
        where: { userId: payload.userId },
      });

      return res.status(401).json({
        success: false,
        message: 'Refresh token reuse detected. Please log in again.',
      });
    }

    if (stored.user.status === 'deleted') {
      await prisma.refreshToken.deleteMany({ where: { userId: stored.userId } });

      return res.status(401).json({
        success: false,
        message: 'Account not found.',
      });
    }

    if (stored.expiresAt < new Date()) {
      await prisma.refreshToken.delete({ where: { id: stored.id } });

      return res.status(401).json({
        success: false,
        message: 'Refresh token expired',
      });
    }

    const newAccessToken = jwt.sign({ userId: stored.userId, email: stored.user.email }, process.env.ACCESSKEY!, {
      expiresIn: '15m',
    });

    const newRefreshToken = jwt.sign({ userId: stored.userId, email: stored.user.email }, process.env.REFRESHKEY!, {
      expiresIn: '30d',
    });

    const newRefreshTokenHash = hashToken(newRefreshToken);

    await prisma.$transaction([
      // Mark old token as revoked + linked to replacement (audit trail)
      prisma.refreshToken.delete({
        where: { id: stored.id },
      }),
      // Insert new token
      prisma.refreshToken.create({
        data: {
          tokenHash: newRefreshTokenHash,
          userId: stored.user.id,
          expiresAt: getRefreshTokenExpiryDate(),
          userAgent: req.headers['user-agent'] ?? null,
          ipAddress: req.ip ?? null,
        },
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        tokens: {
          accessToken: newAccessToken,
          refreshToken: newRefreshToken,
        },
      },
    });
  } catch (error) {
    return res.status(500).json(error);
  }
};

export const verifyEmail = async (req: Request<{}, {}, { email: string; shortCode: string }>, res: Response) => {
  const { email, shortCode } = req.body;

  const normalizedEmail = email?.toLowerCase();

  const sanitizedCode = Array.isArray(shortCode) ? shortCode.join('') : shortCode;

  const userData = await prisma.user.findFirst({
    where: { email: { mode: 'insensitive', equals: normalizedEmail } },
  });

  if (!userData) return res.status(404).json({ success: false, message: 'No pending registration' });
  if (userData.status === 'active') return res.status(409).json({ success: false, message: 'Already verified' });

  const record = await prisma.emailVerification.findFirst({
    where: { user: { id: userData.id } },
    orderBy: { expiredAt: 'desc' },
    include: { user: true },
  });

  if (!record) return res.status(404).json({ success: false, message: 'No pending registration' });

  if (record.attempts && record.attempts >= 5)
    return res.status(429).json({ success: false, message: 'Too many attempts' });

  if (record.expiredAt < new Date()) return res.status(410).json({ success: false, message: 'Code expired' });

  if (record.shortCode !== sanitizedCode) {
    await prisma.emailVerification.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
    return res.status(401).json({ success: false, message: 'Invalid code' });
  }

  const [user] = await prisma.$transaction([
    prisma.user.update({ where: { id: record.user?.id }, data: { status: 'active' } }),
    prisma.emailVerification.deleteMany({
      where: {
        user: {
          id: record.user?.id,
        },
      },
    }),
  ]);

  const accessToken = jwt.sign({ userId: user.id, email: user.email }, process.env.ACCESSKEY!, { expiresIn: '15m' });
  const refreshToken = jwt.sign({ userId: user.id, email: user.email }, process.env.REFRESHKEY!, {
    expiresIn: '30d',
  });

  await prisma.refreshToken.create({
    data: {
      tokenHash: hashToken(refreshToken),
      userId: user.id,
      expiresAt: dayjs().add(30, 'days').toDate(),
      userAgent: req.headers['user-agent'] ?? null,
      ipAddress: req.ip ?? null,
    },
  });

  if (user.role === 'creator') {
    void progressAchievement({ userId: user.id, code: 'first-light', sourceId: 'first-login' });
  }

  // issue your real access + refresh tokens here
  return res.json({ success: true, message: 'Email verified', token: { accessToken, refreshToken } });
};

export const resendVerification = async (req: Request<{}, {}, { email: string }>, res: Response) => {
  const normalizedEmail = req.body.email?.toLowerCase();

  if (!normalizedEmail) {
    return res.status(400).json({ success: false, message: 'Email is required' });
  }

  try {
    const userRecord = await prisma.user.findFirst({
      where: { email: { mode: 'insensitive', equals: normalizedEmail } },
    });

    if (!userRecord) {
      return res.status(404).json({ success: false, message: 'No pending registration found' });
    }

    if (userRecord.status === 'active') {
      return res.status(409).json({ success: false, message: 'Email already verified' });
    }

    // 60s cooldown — derive the last send time from the current code's expiry
    // (expiredAt = sentAt + 15m), so no schema change is needed.
    const last = await prisma.emailVerification.findFirst({
      where: {
        user: {
          id: userRecord.id,
        },
      },
      orderBy: { expiredAt: 'desc' },
    });

    if (last) {
      const lastSentAt = dayjs(last.expiredAt).subtract(15, 'minute');
      const elapsed = dayjs().diff(lastSentAt, 'second');
      if (elapsed < 60) {
        return res.status(429).json({ success: false, retryAfter: 60 - elapsed });
      }
    }

    const token = jwt.sign({ id: userRecord.id }, process.env.ACCESSKEY as Secret, { expiresIn: '15m' });
    const shortCode = generateNumericCode(6);

    // Replace any existing code so there's only ever one live code (also resets attempts).
    await prisma.$transaction([
      prisma.emailVerification.deleteMany({ where: { user: { id: userRecord.id } } }),
      prisma.emailVerification.create({
        data: {
          shortCode,
          user: { connect: { id: userRecord.id } },
          expiredAt: dayjs().add(15, 'minute').toDate(),
          token,
        },
      }),
    ]);

    try {
      await mobileCreatorVerificationEmail(userRecord.email, shortCode);
    } catch (mailError) {
      console.error('Resend verification email failed:', mailError);
      return res
        .status(502)
        .json({ success: false, message: 'Could not send the verification email. Please try again.' });
    }

    return res.json({ success: true, message: 'Verification email re-sent', email: userRecord.email });
  } catch (error) {
    console.error('Resend verification error:', error);
    return res
      .status(400)
      .json({ success: false, message: error instanceof Error ? error.message : 'Error resending code' });
  }
};

type SocialProvider = 'apple' | 'google';

const SOCIAL_PENDING_EXPIRY_MINUTES = 10;

const getAcceptedAppleAudiences = (): string[] =>
  (process.env.APPLE_BUNDLE_ID || '')
    .split(',')
    .map((audience) => audience.trim())
    .filter(Boolean);

class InvalidPendingSocialSignupError extends Error {}

class SocialRegistrationConflictError extends Error {}

const createPendingSocialSignup = async ({
  provider,
  providerSubject,
  email,
  name,
  appleAudience,
}: {
  provider: SocialProvider;
  providerSubject: string;
  email: string;
  name?: string | null;
  appleAudience?: string;
}) => {
  const pendingToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = dayjs().add(SOCIAL_PENDING_EXPIRY_MINUTES, 'minute').toDate();

  await prisma.pendingSocialSignup.deleteMany({ where: { expiresAt: { lte: new Date() } } });

  await prisma.pendingSocialSignup.upsert({
    where: {
      provider_providerSubject: { provider, providerSubject },
    },
    update: {
      email,
      name: name || null,
      ...(provider === 'apple' ? { appleAudience } : {}),
      tokenHash: hashToken(pendingToken),
      expiresAt,
    },
    create: {
      provider,
      providerSubject,
      email,
      name: name || null,
      ...(provider === 'apple' ? { appleAudience } : {}),
      tokenHash: hashToken(pendingToken),
      expiresAt,
    },
  });

  return { pendingToken, expiresAt };
};

const respondWithSocialConsentRequired = async ({
  res,
  provider,
  email,
  name,
  providerSubject,
  appleAudience,
}: {
  res: Response;
  provider: SocialProvider;
  providerSubject: string;
  email: string;
  name?: string | null;
  appleAudience?: string;
}) => {
  const { pendingToken, expiresAt } = await createPendingSocialSignup({
    provider,
    providerSubject,
    email,
    name,
    appleAudience,
  });

  res.set('Cache-Control', 'no-store');
  return res.status(428).json({
    success: false,
    code: 'SOCIAL_CONSENT_REQUIRED',
    pendingToken,
    expiresAt,
    profile: { provider, email, name: name || null },
  });
};

const handleSocialSignIn = async ({
  provider,
  providerId,
  email,
  emailVerified,
  name,
  appleAudience,
  appleAuthorizationCode,
  ipAddress,
  userAgent,
  res,
}: {
  provider: SocialProvider;
  providerId: string;
  email?: string;
  emailVerified?: boolean;
  name?: string | null;
  appleAudience?: string;
  appleAuthorizationCode?: string;
  ipAddress?: string;
  userAgent?: string;
  res: Response;
}) => {
  const idField = provider === 'apple' ? 'appleId' : 'googleId';
  const emailField = provider === 'apple' ? 'appleEmail' : 'googleEmail';
  const unlinkedField = provider === 'apple' ? 'appleUnlinkedAt' : 'googleUnlinkedAt';
  const normalizedEmail = email?.toLowerCase();

  const providerEmailData = normalizedEmail ? { [emailField]: normalizedEmail } : {};

  let user = await prisma.user.findFirst({ where: { [idField]: providerId } });

  if (!user && normalizedEmail) {
    const byEmail = await prisma.user.findFirst({
      where: { status: { not: 'deleted' }, email: { mode: 'insensitive', equals: normalizedEmail } },
    });

    if (byEmail) {
      const existingProviderId = (byEmail as Record<string, unknown>)[idField];
      const existingProviderEmail = (byEmail as Record<string, unknown>)[emailField];
      const deliberatelyUnlinked = Boolean((byEmail as Record<string, unknown>)[unlinkedField]);
      const alreadyHasDifferentIdentity = Boolean(existingProviderId) && existingProviderId !== providerId;
      const matchesLinkedEmail = !existingProviderEmail || existingProviderEmail === normalizedEmail;

      if (emailVerified && !deliberatelyUnlinked && !alreadyHasDifferentIdentity && matchesLinkedEmail) {
        const appleRefreshToken =
          provider === 'apple' && appleAuthorizationCode
            ? await exchangeAppleRefreshToken(appleAuthorizationCode, appleAudience)
            : null;
        const appleRefreshData = appleRefreshToken
          ? {
              appleRefreshToken,
              ...(provider === 'apple' && appleAudience ? { appleAudience } : {}),
            }
          : {};
        user = await prisma.user.update({
          where: { id: byEmail.id },
          data: {
            [idField]: providerId,
            ...appleRefreshData,
            ...providerEmailData,
          },
        });
      }
    }
  } else if (user) {
    const appleRefreshToken =
      provider === 'apple' && appleAuthorizationCode
        ? await exchangeAppleRefreshToken(appleAuthorizationCode, appleAudience)
        : null;
    const appleRefreshData = appleRefreshToken
      ? {
          appleRefreshToken,
          ...(provider === 'apple' && appleAudience ? { appleAudience } : {}),
        }
      : {};
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        ...appleRefreshData,
        ...providerEmailData,
      },
    });
  }

  if (!user) {
    if (!normalizedEmail || emailVerified !== true) {
      return res
        .status(400)
        .json({ success: false, message: 'A verified email is required from the identity provider' });
    }
    if (provider === 'apple' && (!appleAudience || !getAcceptedAppleAudiences().includes(appleAudience))) {
      return res.status(400).json({ success: false, message: 'Invalid Apple identity audience' });
    }
    const emailTaken = await prisma.user.findFirst({
      where: { status: { not: 'deleted' }, email: { mode: 'insensitive', equals: normalizedEmail } },
    });
    if (emailTaken) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists. Sign in via email and link this account from settings.',
      });
    }
    return respondWithSocialConsentRequired({
      res,
      provider,
      providerSubject: providerId,
      email: normalizedEmail,
      name,
      appleAudience,
    });
  }

  // Block unusable states for existing/linked accounts (mirrors `login`).
  const blocked: Record<string, string> = {
    banned: 'Account banned.',
    blacklisted: 'Account blacklisted.',
    suspended: 'Account suspended.',
    spam: 'Account spam.',
    rejected: 'Account rejected.',
    deleted: 'Account not found.',
  };
  if (blocked[user.status]) {
    return res.status(400).json({ message: blocked[user.status] });
  }

  // This mobile app is creator-only. An existing non-creator account (admin,
  // client, brand, etc. — typically created via the web app) must not be able to
  // sign in here and land on a creator UI with nothing for them. Refuse before
  // issuing any token. Brand-new social users are always created as 'creator'
  // above, so this only rejects pre-existing non-creator accounts.
  if (user.role !== 'creator') {
    return res.status(403).json({ success: false, message: 'This app is for creators only.' });
  }

  // A provider-verified email proves ownership just like `verifyEmail` does, so
  // finish a stuck sign-up instead of issuing tokens to a still-pending account.
  if (user.status === 'pending' && emailVerified === true && normalizedEmail === user.email.toLowerCase()) {
    [user] = await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { status: 'active' } }),
      prisma.emailVerification.deleteMany({ where: { user: { id: user.id } } }),
    ]);
  }

  // Issue tokens — same inline pattern as mobile `login`.
  const accessToken = jwt.sign({ userId: user.id, email: user.email }, process.env.ACCESSKEY!, { expiresIn: '15m' });
  const refreshToken = jwt.sign({ userId: user.id, email: user.email }, process.env.REFRESHKEY!, { expiresIn: '30d' });

  await prisma.refreshToken.create({
    data: {
      tokenHash: hashToken(refreshToken),
      userId: user.id,
      expiresAt: dayjs().add(30, 'days').toDate(),
      ipAddress,
      userAgent,
    },
  });

  // Same badge as the password path — the role check above already guarantees
  // this is a creator. Shared by both Google and Apple sign-in.
  void progressAchievement({ userId: user.id, code: 'first-light', sourceId: 'first-login' });

  // Return the creator so the app can route on isOnBoardingFormCompleted.
  const userWithCreator = await prisma.user.findUnique({
    where: { id: user.id },
    include: { creator: true },
  });

  return res.status(200).json({ user: userWithCreator, token: { accessToken, refreshToken } });
};

export const appleLogin = async (
  req: Request<
    {},
    {},
    {
      identityToken?: string;
      authorizationCode?: string;
      fullName?: string;
      ipAddress?: string;
      userAgent?: string;
    }
  >,
  res: Response,
) => {
  const { identityToken, authorizationCode, fullName, ipAddress, userAgent } = req.body;

  if (!identityToken) {
    return res.status(400).json({ success: false, message: 'Missing Apple identity token' });
  }

  try {
    const claims = await appleSignin.verifyIdToken(identityToken, {
      audience: process.env.APPLE_BUNDLE_ID!.split(',').map((s) => s.trim()),
      ignoreExpiration: false,
    });

    // Apple encodes email_verified as a boolean or the string "true".
    const appleEmailVerified = claims.email_verified === true || claims.email_verified === 'true';

    return await handleSocialSignIn({
      provider: 'apple',
      providerId: claims.sub,
      email: claims.email,
      emailVerified: appleEmailVerified,
      name: fullName,
      appleAudience: claims.aud,
      appleAuthorizationCode: authorizationCode,
      ipAddress,
      userAgent,
      res,
    });
  } catch (error) {
    console.log(error);
    return res.status(401).json({ success: false, message: 'Invalid Apple token' });
  }
};

/**
 * Link an Apple account to the CURRENTLY authenticated user (Connected Accounts
 * settings). Unlike `appleLogin` (which find-or-creates), this attaches the
 * verified appleId to req.userId, refusing if that appleId already belongs to a
 * different account.
 */
export const linkApple = async (
  req: Request<{}, {}, { identityToken?: string; authorizationCode?: string }>,
  res: Response,
) => {
  const userId = req.userId;

  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const { identityToken, authorizationCode } = req.body;

  if (!identityToken) {
    return res.status(400).json({ success: false, message: 'Missing Apple identity token' });
  }

  try {
    const claims = await appleSignin.verifyIdToken(identityToken, {
      audience: process.env.APPLE_BUNDLE_ID!.split(',').map((s) => s.trim()),
      ignoreExpiration: false,
    });

    // Reject if this Apple identity is already linked to someone else.
    const existing = await prisma.user.findFirst({ where: { appleId: claims.sub } });
    if (existing && existing.id !== userId) {
      return res.status(409).json({ success: false, message: 'This Apple account is already linked to another user.' });
    }

    const appleRefreshToken = authorizationCode ? await exchangeAppleRefreshToken(authorizationCode, claims.aud) : null;
    const appleRefreshData = appleRefreshToken
      ? { appleRefreshToken, appleAudience: claims.aud }
      : { appleRefreshToken: null, appleAudience: null };

    await prisma.user.update({
      where: { id: userId },
      data: {
        appleId: claims.sub,
        // Store the real linked email; clear the unlink flag (deliberate relink).
        appleEmail: claims.email?.toLowerCase() ?? null,
        appleUnlinkedAt: null,
        ...appleRefreshData,
      },
    });

    return res.status(200).json({ success: true, message: 'Apple account linked' });
  } catch (error) {
    console.log(error);
    return res.status(401).json({ success: false, message: 'Invalid Apple token' });
  }
};

/**
 * Unlink the Apple account from the current user. Blocks if Apple is the user's
 * ONLY sign-in method (no password and no other social) to avoid lockout, and
 * revokes the Apple token so the app is removed from the user's Apple ID
 * settings (consistent with account deletion).
 */
export const unlinkApple = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    if (!user.appleId) {
      return res.status(400).json({ success: false, message: 'Apple account is not linked' });
    }

    // Prevent lockout: Apple can only be removed if the user has another way in.
    const hasOtherLogin = Boolean(user.password) || Boolean(user.googleId);
    if (!hasOtherLogin) {
      return res.status(400).json({
        success: false,
        message: 'Apple is your only sign-in method. Set a password or link another account first.',
      });
    }

    const tokenToRevoke = user.appleRefreshToken;

    await prisma.user.update({
      where: { id: userId },
      data: {
        appleId: null,
        appleRefreshToken: null,
        appleEmail: null,
        // Mark deliberate unlink so a later logged-out Apple sign-in won't
        // silently re-link by matching email.
        appleUnlinkedAt: new Date(),
      },
    });

    // Best-effort revoke (never blocks) — removes the app from Apple ID settings.
    if (tokenToRevoke) {
      await revokeAppleToken(tokenToRevoke, user.appleAudience ?? undefined);
    }

    return res.status(200).json({ success: true, message: 'Apple account unlinked' });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ success: false, message: 'Failed to unlink Apple account' });
  }
};

/**
 * Mobile Google sign-in. The native SDK verifies with Google on-device and hands
 * the app an ID token; we verify it here and delegate to the shared
 * `handleSocialSignIn`. Mirror of `appleLogin`, minus the refresh-token exchange
 * (Google needs no app-side revocation on delete).
 */
export const googleLogin = async (
  req: Request<{}, {}, { idToken?: string; ipAddress?: string; userAgent?: string }>,
  res: Response,
) => {
  const { idToken, ipAddress, userAgent } = req.body;

  if (!idToken) {
    return res.status(400).json({ success: false, message: 'Missing Google ID token' });
  }

  try {
    const { sub, email, emailVerified, name } = await verifyGoogleIdToken(idToken);

    return await handleSocialSignIn({
      provider: 'google',
      providerId: sub,
      email,
      emailVerified,
      name,
      ipAddress,
      userAgent,
      res,
    });
  } catch (error) {
    console.log(error);
    return res.status(401).json({ success: false, message: 'Invalid Google token' });
  }
};

interface CompleteSocialRegistrationBody {
  pendingToken?: string;
  hasAcceptedTermsAndPrivacy?: boolean;
  appleAuthorizationCode?: string;
  ipAddress?: string;
  userAgent?: string;
}

const respondWithInvalidPendingSocialSignup = (res: Response) =>
  res.status(400).json({
    success: false,
    code: 'SOCIAL_REGISTRATION_INVALID',
    message: 'The pending social registration is invalid or expired.',
  });

export const completeSocialRegistration = async (
  req: Request<{}, {}, CompleteSocialRegistrationBody>,
  res: Response,
) => {
  res.set('Cache-Control', 'no-store');

  const { pendingToken, hasAcceptedTermsAndPrivacy, appleAuthorizationCode, ipAddress, userAgent } = req.body;

  if (hasAcceptedTermsAndPrivacy !== true) {
    return res.status(400).json({ success: false, message: 'Please check the consent box to continue.' });
  }

  if (!pendingToken) {
    return respondWithInvalidPendingSocialSignup(res);
  }

  const pendingTokenHash = hashToken(pendingToken);

  try {
    await prisma.pendingSocialSignup.deleteMany({ where: { expiresAt: { lte: new Date() } } });

    const pending = await prisma.pendingSocialSignup.findUnique({ where: { tokenHash: pendingTokenHash } });
    if (!pending || pending.expiresAt <= new Date()) {
      return respondWithInvalidPendingSocialSignup(res);
    }

    if (pending.provider !== 'apple' && pending.provider !== 'google') {
      return respondWithInvalidPendingSocialSignup(res);
    }

    let appleRefreshToken: string | null = null;
    if (pending.provider === 'apple') {
      if (!pending.appleAudience || !getAcceptedAppleAudiences().includes(pending.appleAudience)) {
        return respondWithInvalidPendingSocialSignup(res);
      }
      if (!appleAuthorizationCode) {
        return res.status(400).json({ success: false, message: 'Missing Apple authorization code' });
      }

      const exchange = await exchangeAppleAuthorizationCode(appleAuthorizationCode, pending.appleAudience);
      if (!exchange?.identityToken) {
        return respondWithInvalidPendingSocialSignup(res);
      }

      let exchangedClaims: { sub: string };
      try {
        exchangedClaims = await appleSignin.verifyIdToken(exchange.identityToken, {
          audience: process.env.APPLE_BUNDLE_ID!.split(',').map((s) => s.trim()),
          ignoreExpiration: false,
        });
      } catch {
        return respondWithInvalidPendingSocialSignup(res);
      }

      if (exchangedClaims.sub !== pending.providerSubject) {
        return respondWithInvalidPendingSocialSignup(res);
      }

      appleRefreshToken = exchange.refreshToken;
    }

    const registration = await prisma.$transaction(async (tx) => {
      const currentPending = await tx.pendingSocialSignup.findUnique({ where: { tokenHash: pendingTokenHash } });
      const now = new Date();
      if (!currentPending || currentPending.expiresAt <= now) {
        throw new InvalidPendingSocialSignupError();
      }

      const existingProviderUser =
        currentPending.provider === 'apple'
          ? await tx.user.findUnique({ where: { appleId: currentPending.providerSubject } })
          : await tx.user.findUnique({ where: { googleId: currentPending.providerSubject } });
      const existingEmailUser = await tx.user.findFirst({
        where: { email: { mode: 'insensitive', equals: currentPending.email } },
      });

      if (existingProviderUser || existingEmailUser) {
        throw new SocialRegistrationConflictError();
      }

      const consumed = await tx.pendingSocialSignup.deleteMany({
        where: {
          id: currentPending.id,
          tokenHash: pendingTokenHash,
          expiresAt: { gt: now },
        },
      });
      if (consumed.count !== 1) {
        throw new InvalidPendingSocialSignupError();
      }

      const providerIdentityData =
        currentPending.provider === 'apple'
          ? {
              appleId: currentPending.providerSubject,
              appleEmail: currentPending.email,
              appleAudience: currentPending.appleAudience,
              ...(appleRefreshToken ? { appleRefreshToken } : {}),
            }
          : {
              googleId: currentPending.providerSubject,
              googleEmail: currentPending.email,
            };

      const user = await tx.user.create({
        data: {
          ...providerIdentityData,
          email: currentPending.email,
          name: currentPending.name,
          role: 'creator',
          status: 'active',
          hasAcceptedTermsAndPrivacy: true,
          creator: { create: { isOnBoardingFormCompleted: false } },
          Board: {
            create: {
              name: 'My Tasks',
              columns: {
                create: [
                  { name: 'To Do', position: 0 },
                  { name: 'In Progress', position: 1 },
                  { name: 'In Review', position: 2 },
                  { name: 'Done', position: 3 },
                ],
              },
            },
          },
        },
        include: { creator: true },
      });

      const accessToken = jwt.sign({ userId: user.id, email: user.email }, process.env.ACCESSKEY!, {
        expiresIn: '15m',
      });
      const refreshToken = jwt.sign({ userId: user.id, email: user.email }, process.env.REFRESHKEY!, {
        expiresIn: '30d',
      });

      await tx.refreshToken.create({
        data: {
          tokenHash: hashToken(refreshToken),
          userId: user.id,
          expiresAt: dayjs().add(30, 'days').toDate(),
          ipAddress,
          userAgent,
        },
      });

      return { user, accessToken, refreshToken };
    });

    saveCreatorToSpreadsheet({
      name: registration.user.name || '',
      email: registration.user.email,
      phoneNumber: registration.user.phoneNumber || '',
      country: registration.user.country || '',
      createdAt: registration.user.createdAt || new Date(),
    }).catch(() => console.error('Error saving creator to spreadsheet'));

    return res.status(200).json({
      user: registration.user,
      token: { accessToken: registration.accessToken, refreshToken: registration.refreshToken },
    });
  } catch (error) {
    if (error instanceof InvalidPendingSocialSignupError) {
      return respondWithInvalidPendingSocialSignup(res);
    }
    if (error instanceof SocialRegistrationConflictError) {
      return res.status(409).json({
        success: false,
        code: 'SOCIAL_REGISTRATION_CONFLICT',
        message: 'An account already exists for this social identity or email.',
      });
    }

    console.error('Social registration completion failed');
    return res.status(500).json({ success: false, message: 'Unable to complete social registration' });
  }
};

/**
 * Link a Google account to the CURRENTLY authenticated user (Connected Accounts
 * settings). Mirror of `linkApple`: verifies the Google identity, refuses if that
 * googleId already belongs to a different account, then attaches it to req.userId.
 */
export const linkGoogle = async (req: Request<{}, {}, { idToken?: string }>, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const { idToken } = req.body;
  if (!idToken) {
    return res.status(400).json({ success: false, message: 'Missing Google ID token' });
  }

  try {
    const { sub, email } = await verifyGoogleIdToken(idToken);

    // Reject if this Google identity is already linked to someone else.
    const existing = await prisma.user.findFirst({ where: { googleId: sub } });
    if (existing && existing.id !== userId) {
      return res
        .status(409)
        .json({ success: false, message: 'This Google account is already linked to another user.' });
    }

    await prisma.user.update({
      where: { id: userId },
      data: {
        googleId: sub,
        // Store the real linked email so settings shows it, and clear the
        // unlink flag — this is a deliberate (re)link.
        googleEmail: email?.toLowerCase() ?? null,
        googleUnlinkedAt: null,
      },
    });

    return res.status(200).json({ success: true, message: 'Google account linked' });
  } catch (error) {
    console.log(error);
    return res.status(401).json({ success: false, message: 'Invalid Google token' });
  }
};

/**
 * Unlink the Google account from the current user. Blocks if Google is the user's
 * ONLY sign-in method (no password and no Apple) to avoid lockout. No token
 * revocation — Google (unlike Apple) requires none.
 */
export const unlinkGoogle = async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    if (!user.googleId) {
      return res.status(400).json({ success: false, message: 'Google account is not linked' });
    }

    // Prevent lockout: Google can only be removed if the user has another way in.
    const hasOtherLogin = Boolean(user.password) || Boolean(user.appleId);
    if (!hasOtherLogin) {
      return res.status(400).json({
        success: false,
        message: 'Google is your only sign-in method. Set a password or link another account first.',
      });
    }

    await prisma.user.update({
      where: { id: userId },
      data: {
        googleId: null,
        googleEmail: null,
        // Mark the deliberate unlink so a later logged-out Google sign-in won't
        // silently re-link this account by matching email.
        googleUnlinkedAt: new Date(),
      },
    });

    return res.status(200).json({ success: true, message: 'Google account unlinked' });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ success: false, message: 'Failed to unlink Google account' });
  }
};

export const completeOnboarding = async (req: Request<{}, {}, { creatorData?: MobileCreatorData }>, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const { creatorData } = req.body;
  if (!creatorData) {
    return res.status(400).json({ success: false, message: 'Missing creator data' });
  }

  const missing: string[] = [];
  if (!creatorData.Nationality) missing.push('Nationality');
  if (!creatorData.city && !creatorData.state) missing.push('city or state');
  if (!creatorData.phone || creatorData.phone.trim().length < 7) missing.push('phone');
  if (!creatorData.pronounce) missing.push('pronounce');
  if (!creatorData.birthDate) missing.push('birthDate');
  if (!creatorData.languages || creatorData.languages.length < 1) missing.push('languages (min 1)');
  if (!creatorData.interests || creatorData.interests.length < 3) missing.push('interests (min 3)');
  const hasSocial =
    (creatorData.instagramProfileLink && creatorData.instagramProfileLink.trim().length > 0) ||
    (creatorData.tiktokProfileLink && creatorData.tiktokProfileLink.trim().length > 0);
  if (!hasSocial) missing.push('instagramProfileLink or tiktokProfileLink');
  if (missing.length > 0) {
    return res.status(400).json({ success: false, message: `Missing required fields: ${missing.join(', ')}` });
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          phoneNumber: creatorData.phone || '',
          country: creatorData.Nationality || '',
          city: creatorData.city || creatorData.state || '',
          ...(creatorData.referralCode ? { referralCode: creatorData.referralCode } : {}),
        },
      });

      await tx.creator.update({
        where: { userId },
        data: {
          isOnBoardingFormCompleted: true,
          instagram: creatorData.instagram || '',
          pronounce: creatorData.pronounce || '',
          birthDate: creatorData.birthDate ? new Date(creatorData.birthDate) : null,
          ...(isEmployment(creatorData.employment) && { employment: creatorData.employment }),
          tiktok: creatorData.tiktok || '',
          languages: creatorData.languages || [],
          instagramProfileLink: creatorData.instagramProfileLink || '',
          tiktokProfileLink: creatorData.tiktokProfileLink || '',
          state: creatorData.state || '',
        },
      });

      if (creatorData.interests && creatorData.interests.length > 0) {
        await tx.interest.deleteMany({ where: { userId } });
        await tx.interest.createMany({
          data: creatorData.interests.map((interest) => ({
            name: typeof interest === 'string' ? interest : interest.name,
            userId,
          })),
        });
      }
    });

    const userWithCreator = await prisma.user.findUnique({
      where: { id: userId },
      include: { creator: true },
    });

    return res.status(200).json({ success: true, user: userWithCreator });
  } catch (error) {
    console.error('completeOnboarding error:', error);
    return res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Failed' });
  }
};

export const forgetPassword = async (req: Request, res: Response) => {
  try {
    const { phone } = req.body;

    if (!phone || typeof phone !== 'string' || phone.trim().length < 7) {
      return res.status(400).json({ success: false, message: 'Please enter a valid phone number' });
    }

    const normalizedInput = phone.replace(/\D/g, '');

    const users = await prisma.user.findMany({
      where: { phoneNumber: { not: null } },
      select: { id: true, phoneNumber: true, status: true },
    });

    const user = users.find((u) => u.phoneNumber?.replace(/\D/g, '') === normalizedInput);

    if (!user) {
      return res.status(404).json({ success: false, message: 'No account registered with this phone number' });
    }

    switch (user.status) {
      case 'banned':
        return res.status(400).json({ success: false, message: 'Account banned.' });
      case 'pending':
        return res.status(400).json({ success: false, message: 'Account pending.' });
      case 'blacklisted':
        return res.status(400).json({ success: false, message: 'Account blacklisted.' });
      case 'suspended':
        return res.status(400).json({ success: false, message: 'Account suspended.' });
      case 'spam':
        return res.status(400).json({ success: false, message: 'Account spam.' });
      case 'rejected':
        return res.status(400).json({ success: false, message: 'Account rejected.' });
      case 'deleted':
        return res.status(400).json({ success: false, message: 'Account not found.' });
    }

    const whatsapp = new WhatsappSetting();
    await whatsapp.initialize();

    const secret = generateSecret();

    // Generate current token
    const token = await generate({ secret });

    await prisma.resetPasswordToken.upsert({
      where: { userId: user.id },
      update: {
        token: secret,
        used: false,
        attempts: 0,
        expiresAt: dayjs().add(15, 'minute').toDate(),
        createdAt: new Date(),
      },
      create: { userId: user.id, token: secret, used: false, expiresAt: dayjs().add(15, 'minute').toDate() },
    });

    await whatsapp.sendVerificationCode(user.phoneNumber!, token);

    return res.status(200).json({ success: true, message: 'Verification code sent to your WhatsApp' });
  } catch (error) {
    console.error('forgetPassword error:', error);

    if (error instanceof Error && error.message.includes('Whatsapp')) {
      return res.status(400).json({ success: false, message: 'Please contact our admin.' });
    }

    return res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Failed' });
  }
};

export const verifyResetCode = async (req: Request<{}, {}, { phone: string; code: string }>, res: Response) => {
  try {
    const { phone, code } = req.body;

    if (!phone || typeof phone !== 'string' || !code || typeof code !== 'string') {
      return res.status(400).json({ success: false, message: 'Phone number and code are required' });
    }

    const phoneResult = normalizePhone(phone);

    if (phoneResult.status === 'invalid') {
      return res.status(400).json({ success: false, message: 'Please enter a valid phone number' });
    }

    const normalizedInput = phoneResult.e164.replace(/\D/g, '');

    const users = await prisma.user.findMany({
      where: { phoneNumber: { not: null } },
      select: { id: true, phoneNumber: true },
    });

    const user = users.find((u) => u.phoneNumber?.replace(/\D/g, '') === normalizedInput);

    if (!user) {
      return res.status(404).json({ success: false, message: 'No account registered with this phone number' });
    }

    const resetRecord = await prisma.resetPasswordToken.findUnique({ where: { userId: user.id } });

    if (!resetRecord || !resetRecord.token || resetRecord.used) {
      return res.status(400).json({ success: false, message: 'Please request a new code' });
    }

    if (resetRecord.expiresAt && dayjs().isAfter(resetRecord.expiresAt)) {
      return res.status(400).json({ success: false, message: 'Code has expired, please request a new one' });
    }

    if (resetRecord.attempts >= 5) {
      return res.status(429).json({ success: false, message: 'Too many attempts, please request a new code' });
    }

    const isValid = await verify({ token: code, secret: resetRecord.token, epochTolerance: 600 });

    if (!isValid.valid) {
      await prisma.resetPasswordToken.update({
        where: { userId: user.id },
        data: { attempts: { increment: 1 } },
      });
      return res.status(400).json({ success: false, message: 'Invalid code' });
    }

    // Consume the OTP so it can't be replayed; the reset token below carries the flow forward.
    await prisma.resetPasswordToken.update({
      where: { userId: user.id },
      data: { used: true },
    });

    const resetToken = jwt.sign({ userId: user.id, purpose: 'reset-password' }, process.env.ACCESSKEY as Secret, {
      expiresIn: '10m',
    });

    return res.status(200).json({ success: true, message: 'Code verified', resetToken });
  } catch (error) {
    console.error('verifyResetCode error:', error);
    return res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Failed' });
  }
};

export const resetPassword = async (
  req: Request<{}, {}, { resetToken: string; newPassword: string }>,
  res: Response,
) => {
  try {
    const { resetToken, newPassword } = req.body;

    if (!resetToken || typeof resetToken !== 'string') {
      return res.status(400).json({ success: false, message: 'Reset token is required' });
    }

    const schema = z.object({
      newPassword: z
        .string()
        .min(8)
        .regex(/[0-9]/)
        .regex(/[@$!%*?&#]/)
        .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p)),
    });

    const parsed = schema.safeParse({ newPassword });

    if (!parsed.success) {
      return res.status(400).json({ success: false, message: 'Invalid password format' });
    }

    let decoded: { userId: string; purpose: string };
    try {
      decoded = jwt.verify(resetToken, process.env.ACCESSKEY as Secret) as { userId: string; purpose: string };
    } catch {
      return res.status(401).json({ success: false, message: 'Invalid or expired reset token' });
    }

    if (decoded.purpose !== 'reset-password') {
      return res.status(401).json({ success: false, message: 'Invalid reset token' });
    }

    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const resetRecord = await prisma.resetPasswordToken.findUnique({ where: { userId: user.id } });
    if (!resetRecord || !resetRecord.used) {
      return res.status(401).json({ success: false, message: 'Please verify your code again' });
    }

    const latestPassword = await bcrypt.hash(newPassword, 10);

    await handleChangePassword({ userId: user.id, latestPassword });

    await prisma.resetPasswordToken.delete({ where: { userId: user.id } });

    return res.status(200).json({ success: true, message: 'Password reset successfully' });
  } catch (error) {
    console.error('resetPassword error:', error);
    return res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Failed' });
  }
};

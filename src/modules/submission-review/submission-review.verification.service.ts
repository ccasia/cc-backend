import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import redis from '@configs/redis';
import { reviewLinkVerificationEmail } from '@configs/nodemailer.config';
import { ClientReviewError } from './submission-review.client.service';

/**
 * Email verification for review links. Before a guest's first comment or decision, a 6-digit
 * code goes to the email they gave; entering it proves they own it. A verified browser keeps a
 * signed cookie (all review links, 7 days, renewed on each visit), so a client reviewing
 * several submissions verifies once. Pending codes live in Redis, keyed by email.
 */

export const NAME_MAX_LENGTH = 100;
export const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CODE_TTL_SECONDS = 10 * 60;
const RESEND_AFTER_SECONDS = 60;
const MAX_SENDS_PER_HOUR = 5;
const MAX_WRONG_CODES = 5;

export const VERIFIED_COOKIE_NAME = 'srv';
export const VERIFIED_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days, renewed on each visit

/** Who a browser has proven to be. */
export interface VerifiedIdentity {
  email: string;
  name: string;
}

const secret = () => {
  const value = process.env.SESSION_SECRET;
  if (!value) throw new Error('SESSION_SECRET is not set');
  return value;
};

const keys = (email: string) => ({
  code: `review-otp:code:${email}`,
  attempts: `review-otp:attempts:${email}`,
  cooldown: `review-otp:cooldown:${email}`,
  sends: `review-otp:sends:${email}`,
});

/** Trimmed, validated name + lowercased email, or a 400. */
export const parseIdentity = (rawName: unknown, rawEmail: unknown): VerifiedIdentity => {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';

  if (!name || name.length > NAME_MAX_LENGTH) {
    throw new ClientReviewError(400, { message: `Name is required (max ${NAME_MAX_LENGTH} characters)` });
  }
  if (!EMAIL_PATTERN.test(email) || email.length > EMAIL_MAX_LENGTH) {
    throw new ClientReviewError(400, { message: 'A valid email is required' });
  }
  return { name, email };
};

// Never store the code itself; bound to the email so a hash can't be replayed for another
const hashCode = (email: string, code: string) =>
  crypto.createHmac('sha256', secret()).update(`${email}:${code}`).digest('hex');

const sameHash = (a: string, b: string) =>
  a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Emails a fresh code (replacing any pending one). Limited to one send a minute and
 * MAX_SENDS_PER_HOUR an hour per email, so the form can't be used to flood an inbox.
 */
export const sendReviewCode = async (rawName: unknown, rawEmail: unknown, emailIntro?: string) => {
  const { name, email } = parseIdentity(rawName, rawEmail);
  const k = keys(email);

  // NX: only the first send in the window gets through
  const allowed = await redis.set(k.cooldown, '1', 'EX', RESEND_AFTER_SECONDS, 'NX');
  if (!allowed) {
    const retryAfter = Math.max(1, await redis.ttl(k.cooldown));
    throw new ClientReviewError(429, {
      message: `Please wait ${retryAfter}s before asking for another code`,
      retryAfter,
    });
  }

  const sends = await redis.incr(k.sends);
  if (sends === 1) await redis.expire(k.sends, 60 * 60);
  if (sends > MAX_SENDS_PER_HOUR) {
    const retryAfter = Math.max(1, await redis.ttl(k.sends));
    throw new ClientReviewError(429, {
      message: 'Too many codes sent to this email. Try again later.',
      retryAfter,
    });
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  await redis
    .multi()
    .set(k.code, JSON.stringify({ hash: hashCode(email, code), name }), 'EX', CODE_TTL_SECONDS)
    .del(k.attempts)
    .exec();

  try {
    await reviewLinkVerificationEmail(email, code, emailIntro);
  } catch (error) {
    console.error('[reviewLink] failed to send verification code', error);
    // Nothing was delivered: let them try again straight away
    await redis.del(k.code, k.cooldown);
    throw new ClientReviewError(502, { message: "We couldn't send the code. Please try again." });
  }

  return { email, resendAfter: RESEND_AFTER_SECONDS, expiresIn: CODE_TTL_SECONDS };
};

/**
 * Checks a code. Right: the code is used up and the identity it was sent for is returned.
 * Wrong: counts against MAX_WRONG_CODES, after which the code is dropped and a new one needed.
 */
export const verifyReviewCode = async (rawEmail: unknown, rawCode: unknown): Promise<VerifiedIdentity> => {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!email || !/^\d{6}$/.test(code)) {
    throw new ClientReviewError(400, { message: 'Enter the 6-digit code from your email' });
  }

  const k = keys(email);
  const stored = await redis.get(k.code);
  if (!stored) {
    throw new ClientReviewError(400, { message: 'This code has expired. Send a new one.', codeExpired: true });
  }

  const pending = JSON.parse(stored) as { hash: string; name: string };
  if (!sameHash(pending.hash, hashCode(email, code))) {
    const attempts = await redis.incr(k.attempts);
    if (attempts === 1) await redis.expire(k.attempts, CODE_TTL_SECONDS);
    if (attempts >= MAX_WRONG_CODES) {
      await redis.del(k.code, k.attempts);
      throw new ClientReviewError(400, {
        message: 'Too many wrong codes. Send a new one.',
        codeExpired: true,
      });
    }
    throw new ClientReviewError(400, {
      message: "That code isn't right. Check your email and try again.",
      attemptsLeft: MAX_WRONG_CODES - attempts,
    });
  }

  // Used up, and the next send isn't held back by the cooldown
  await redis.del(k.code, k.attempts, k.cooldown);
  return { email, name: pending.name };
};

export const signVerifiedCookie = (identity: VerifiedIdentity) =>
  jwt.sign({ email: identity.email, name: identity.name, kind: 'review-verified' }, secret(), {
    expiresIn: Math.floor(VERIFIED_COOKIE_MAX_AGE_MS / 1000),
  });

export const readVerifiedCookie = (raw: string | undefined): VerifiedIdentity | null => {
  if (!raw) return null;
  try {
    const payload = jwt.verify(raw, secret()) as Partial<VerifiedIdentity> & { kind?: string };
    if (payload.kind !== 'review-verified' || !payload.email || !payload.name) return null;
    return { email: payload.email, name: payload.name };
  } catch {
    return null;
  }
};

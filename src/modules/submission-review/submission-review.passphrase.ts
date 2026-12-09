import crypto from 'crypto';

/**
 * Review link passphrases are stored encrypted (AES-256-GCM), not hashed, so admins can see the
 * one they set and pass it on. The key is derived from ENCRYPTION_KEY for this use alone, so it
 * isn't shared with other encrypted data. Stored as `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */

const VERSION = 'v1';

const passphraseKey = () => {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error('ENCRYPTION_KEY is not set');
  return Buffer.from(crypto.hkdfSync('sha256', secret, '', 'submission-review-link-passphrase', 32));
};

export const encryptPassphrase = (passphrase: string) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', passphraseKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(passphrase, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
};

/** The passphrase, or null if it can't be read (tampered, or ENCRYPTION_KEY changed). */
export const decryptPassphrase = (stored: string): string | null => {
  const [version, iv, tag, ciphertext] = stored.split('.');
  if (version !== VERSION || !iv || !tag || !ciphertext) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', passphraseKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};

/** Whether what a visitor typed is the link's passphrase, compared in constant time. */
export const passphraseMatches = (stored: string, attempt: string) => {
  const actual = decryptPassphrase(stored);
  if (actual === null) return false;
  const digest = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest();
  return crypto.timingSafeEqual(digest(actual), digest(attempt));
};

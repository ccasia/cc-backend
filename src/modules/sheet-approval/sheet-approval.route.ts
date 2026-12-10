import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  addCommentHandler,
  decideHandler,
  getCommentsHandler,
  getPublicSheetHandler,
  identifyHandler,
  verifyHandler,
} from './sheet-approval.controller';

// Mounted at /public/sheet-approval. No login: the link's token is the key, and it expires
// after 7 days or when an admin turns it off. Viewing is open to the link; deciding and
// commenting need an email verified with an emailed code (same code + cookie as submission
// review links). Admin endpoints live on the campaign sheet route.
const router = Router();

const limiter = (windowMs: number, max: number, message: string) =>
  rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false, message: { message } });

// Sends emails: per-email limits live in the verification service, this caps a single IP
const identifyLimiter = limiter(60 * 1000, 10, 'Too many attempts, try again in a minute.');
const verifyLimiter = limiter(60 * 1000, 20, 'Too many attempts, try again in a minute.');

router.get('/:token', getPublicSheetHandler);
router.post('/:token/identify', identifyLimiter, identifyHandler);
router.post('/:token/verify', verifyLimiter, verifyHandler);
router.patch('/:token/creators/:pitchId', decideHandler);
// Comments: the same thread as the sheet's Comments column, posted as "Name (via link)"
router.get('/:token/comments/:creatorId', getCommentsHandler);
router.post('/:token/comments/:creatorId', addCommentHandler);

export default router;

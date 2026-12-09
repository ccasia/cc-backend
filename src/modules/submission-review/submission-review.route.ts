import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  approveReviewContent,
  createReviewComment,
  decideReview,
  deleteReviewComment,
  getReview,
  getReviewComments,
  identifyReview,
  requestChangesReviewContent,
  toggleReviewCommentAgree,
  unlockReview,
  verifyReview,
} from './submission-review.controller';
import { loadReviewLink, requireReviewer, requireUnlocked } from './submission-review.middleware';

/**
 * Public, login-free submission review links (Frame.io-style). No auth middleware on purpose:
 * the :token is the authority, and actions need an email verified by code (signed cookie).
 * Admin side (create / settings / revoke) lives in submissionV4Route.
 */
const router = Router();

const limiter = (windowMs: number, max: number, message: string) =>
  rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false, message: { message } });

const readLimiter = limiter(60 * 1000, 120, 'Too many requests, try again in a moment.');
const actionLimiter = limiter(60 * 1000, 60, 'Too many actions, please slow down.');
// Sends emails: per-email limits live in the verification service, this caps a single IP
const identifyLimiter = limiter(60 * 1000, 10, 'Too many attempts, try again in a minute.');
const verifyLimiter = limiter(60 * 1000, 20, 'Too many attempts, try again in a minute.');
// Passphrases are short; keep guessing slow
const unlockLimiter = limiter(15 * 60 * 1000, 10, 'Too many passphrase attempts, try again later.');

router.get('/:token', readLimiter, loadReviewLink, getReview);
router.post('/:token/unlock', unlockLimiter, loadReviewLink, unlockReview);
router.post('/:token/identify', identifyLimiter, loadReviewLink, requireUnlocked, identifyReview);
router.post('/:token/verify', verifyLimiter, loadReviewLink, requireUnlocked, verifyReview);
router.get('/:token/comments', readLimiter, loadReviewLink, requireUnlocked, getReviewComments);

const act = [actionLimiter, loadReviewLink, requireUnlocked, requireReviewer];
router.post('/:token/decision', ...act, decideReview);
router.patch('/:token/content/approve', ...act, approveReviewContent);
router.patch('/:token/content/request-changes', ...act, requestChangesReviewContent);
router.post('/:token/comments', ...act, createReviewComment);
router.post('/:token/comments/:commentId/agree', ...act, toggleReviewCommentAgree);
router.delete('/:token/comments/:commentId', ...act, deleteReviewComment);

export default router;

import { Router } from 'express';
import {
  addCommentHandler,
  decideHandler,
  getCommentsHandler,
  getPublicSheetHandler,
} from './sheet-approval.controller';

// Mounted at /public/sheet-approval. No login: the link's token is the key, and it expires
// after 7 days or when an admin turns it off. Admin endpoints live on the campaign sheet route.
const router = Router();

router.get('/:token', getPublicSheetHandler);
router.patch('/:token/creators/:pitchId', decideHandler);
// Comments: the same thread as the sheet's Comments column, posted as "Name (via link)"
router.get('/:token/comments/:creatorId', getCommentsHandler);
router.post('/:token/comments/:creatorId', addCommentHandler);

export default router;

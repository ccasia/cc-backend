import { Router } from 'express';
import { authenticate } from '@middlewares/authenticate';
import { isAnyAdmin } from '@middlewares/onlySuperadmin';
import { checkCampaignAccess } from '@middlewares/checkCampaignAccess';
import {
  createOptionHandler,
  deleteOptionHandler,
  getSheetHandler,
  setValueHandler,
  updateOptionHandler,
} from './campaign-sheet.controller';
import { createLinkHandler, listLinksHandler, revokeLinkHandler } from '../sheet-approval/sheet-approval.controller';

// Mounted at /campaign/:campaignId/sheet
// Admins and the campaign's clients can read; only admins can change options or values.
const router = Router({ mergeParams: true });

router.use(authenticate, checkCampaignAccess);

router.get('/', getSheetHandler);
router.post('/options', isAnyAdmin, createOptionHandler);
router.patch('/options/:optionId', isAnyAdmin, updateOptionHandler);
router.delete('/options/:optionId', isAnyAdmin, deleteOptionHandler);
router.put('/values', isAnyAdmin, setValueHandler);

// Public approval links for this campaign's sheet (admins only)
router.get('/approval-links', isAnyAdmin, listLinksHandler);
router.post('/approval-links', isAnyAdmin, createLinkHandler);
router.post('/approval-links/:linkId/revoke', isAnyAdmin, revokeLinkHandler);

export default router;

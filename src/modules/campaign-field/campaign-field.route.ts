import { Router } from 'express';
import { authenticate } from '@middlewares/authenticate';
import { checkCampaignAccess } from '@middlewares/checkCampaignAccess';
import {
  archiveFieldHandler,
  createFieldHandler,
  getClientFieldsHandler,
  getFieldsHandler,
  requireFieldsAccess,
  saveClientHiddenHandler,
  setValueHandler,
  setValuesHandler,
  updateFieldHandler,
} from './campaign-field.controller';

// Mounted at /campaign/:campaignId/fields
const router = Router({ mergeParams: true });

// The client's read-only copy. Clients of the campaign's company, and admins (to preview).
router.get('/client', authenticate, checkCampaignAccess, getClientFieldsHandler);

router.use(authenticate, requireFieldsAccess);

router.get('/', getFieldsHandler);
router.post('/', createFieldHandler);
// Before /:fieldId so "views" is never read as a field id.
router.put('/views/:table/client-hidden', saveClientHiddenHandler);
router.patch('/:fieldId', updateFieldHandler);
router.delete('/:fieldId', archiveFieldHandler);
router.put('/:fieldId/values', setValuesHandler);
router.put('/:fieldId/values/:creatorId', setValueHandler);

export default router;

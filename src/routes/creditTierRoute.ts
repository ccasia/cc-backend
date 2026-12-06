import { Router } from 'express';

import { isSuperAdmin, isStrictSuperAdmin } from '@middlewares/onlySuperadmin';
import {
  getAllCreditTiers,
  getActiveCreditTiers,
  createCreditTier,
  updateCreditTier,
  deleteCreditTier,
  getFollowerSyncStatusHandler,
  triggerFollowerSyncHandler,
} from '@controllers/creditTierController';
import { authenticate } from '../middleware/authenticate';

const router = Router();

router.use(authenticate);

router.get('/', isSuperAdmin, getAllCreditTiers);
router.get('/active', getActiveCreditTiers);
router.get('/sync-followers', isStrictSuperAdmin, getFollowerSyncStatusHandler);
router.post('/sync-followers', isStrictSuperAdmin, triggerFollowerSyncHandler);
router.post('/', isSuperAdmin, createCreditTier);
router.put('/:id', isSuperAdmin, updateCreditTier);
router.delete('/:id', isSuperAdmin, deleteCreditTier);

export default router;

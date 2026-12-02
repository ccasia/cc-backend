import { Router } from 'express';
import {
  addCreatorToSourcingListController,
  createSourcingListController,
  deleteSourcingListController,
  getOutreachLimitsController,
  getSourcingConversationMessagesController,
  getSourcingConversationsController,
  getSourcingCreatorDetailController,
  getSourcingListCreatorsController,
  getSourcingListsController,
  getSourcingStatusController,
  removeCreatorFromSourcingListController,
  searchSourcingCreatorsController,
  sendSourcingMessageController,
} from '@controllers/sourcingController';
import { authenticate } from '@middlewares/authenticate';
import { isAnyAdmin } from '@middlewares/onlySuperadmin';

const router = Router();

// Admin-only feature: searching and messaging external creators.
router.use(authenticate);
router.use(isAnyAdmin);

router.get('/status', getSourcingStatusController);

// Creator Discovery API
router.get('/creators', searchSourcingCreatorsController);
router.get('/creators/:username', getSourcingCreatorDetailController);

// Shortlists
router.get('/lists', getSourcingListsController);
router.post('/lists', createSourcingListController);
router.get('/lists/creators', getSourcingListCreatorsController);
router.delete('/lists/:listId', deleteSourcingListController);
router.post('/lists/:listId/creators', addCreatorToSourcingListController);
router.delete('/lists/:listId/creators', removeCreatorFromSourcingListController);

// Creator Messaging API
router.get('/outreach-limits/:sourcedCreatorId', getOutreachLimitsController);
router.post('/messages', sendSourcingMessageController);
router.get('/conversations', getSourcingConversationsController);
router.get('/conversations/:conversationId/messages', getSourcingConversationMessagesController);

export default router;

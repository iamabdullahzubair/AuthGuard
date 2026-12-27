import { Router } from 'express';
import { requireTenantOwner } from '../auth/auth.middleware.js';
import { webhookManagementController as controller } from './webhookManagement.controller.js';
import { webhookTestRateLimit } from './webhookTestRateLimit.js';

const router = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use(requireTenantOwner);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});
router.get('/', wrap(controller.list));
router.post('/', wrap(controller.create));
router.patch('/:webhookId', wrap(controller.update));
router.delete('/:webhookId', wrap(controller.remove));
router.get('/deliveries', wrap(controller.deliveries));
router.post('/:webhookId/test', webhookTestRateLimit, wrap(controller.test));
router.post('/deliveries/:deliveryId/retry', wrap(controller.retry));

export default router;

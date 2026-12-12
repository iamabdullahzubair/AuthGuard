import { Router } from 'express';
import {
  requirePasswordChangeComplete,
  requireSession,
  requireTenantOwner,
} from '../auth/auth.middleware.js';
import { requireTenantApiKey } from '../apiKeys/apiKeyAuth.middleware.js';
import {
  limitEndUserTotpAttempts,
  limitPushLoginCreation,
  limitPushLoginDetails,
  limitPushLoginPolls,
  limitPushLoginResponses,
} from './endUserTotpRateLimit.js';
import { endUsersController } from './endUsers.controller.js';

const router = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});

router.post(
  '/enrollments/complete',
  limitEndUserTotpAttempts,
  wrap(endUsersController.completePwa)
);
router.get('/enrollments/vapid-public-key', wrap(endUsersController.vapidKey));
router.post(
  '/push-login/respond',
  limitPushLoginResponses,
  wrap(endUsersController.respondToPushLogin)
);
router.get(
  '/push-login/:challengeId',
  limitPushLoginDetails,
  wrap(endUsersController.getPushLoginDetails)
);

router.use(requireSession, requirePasswordChangeComplete, requireTenantOwner);

router.get('/', wrap(endUsersController.list));
router.post('/', wrap(endUsersController.create));
router.patch('/:userId/status', wrap(endUsersController.status));
router.delete('/:userId', wrap(endUsersController.remove));
router.post('/:userId/reset-2fa', wrap(endUsersController.resetFactor));
router.post('/:userId/enrollments', wrap(endUsersController.enroll));
router.post(
  '/:userId/enrollments/verify',
  limitEndUserTotpAttempts,
  wrap(endUsersController.verifyEnrollment)
);
router.get('/:userId/devices', wrap(endUsersController.devices));
router.delete('/:userId/devices/:deviceId', wrap(endUsersController.revokeDevice));

export const endUserIntegrationRouter = Router();

endUserIntegrationRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});
endUserIntegrationRouter.use(requireTenantApiKey);

endUserIntegrationRouter.get('/users/status', wrap(endUsersController.integrationUserStatus));
endUserIntegrationRouter.post('/users', wrap(endUsersController.integrationCreate));
endUserIntegrationRouter.post(
  '/users/:userId/push-login-challenges',
  limitPushLoginCreation,
  wrap(endUsersController.createPushLoginChallenge)
);
endUserIntegrationRouter.post(
  '/push-login-challenges/:challengeId/poll',
  limitPushLoginPolls,
  wrap(endUsersController.pollPushLoginChallenge)
);
endUserIntegrationRouter.post(
  '/users/:userId/enrollments',
  wrap(endUsersController.integrationEnroll)
);
endUserIntegrationRouter.post(
  '/users/:userId/enrollments/verify',
  limitEndUserTotpAttempts,
  wrap(endUsersController.integrationVerifyEnrollment)
);
endUserIntegrationRouter.post(
  '/users/:userId/totp/verify',
  limitEndUserTotpAttempts,
  wrap(endUsersController.integrationVerify)
);

export default router;

import { Router } from 'express';
import {
  requirePasswordChangeComplete,
  requireSession,
  requireTenantOwner,
} from '../auth/auth.middleware.js';
import { requireApiKeyScope, requireTenantApiKey } from '../apiKeys/apiKeyAuth.middleware.js';
import { idempotencyMiddleware } from '../apiKeys/idempotency.middleware.js';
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
  '/push-login/pending',
  limitPushLoginDetails,
  wrap(endUsersController.getPendingPushChallenges)
);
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
endUserIntegrationRouter.use(idempotencyMiddleware);

endUserIntegrationRouter.get(
  '/users/status',
  requireApiKeyScope('users:read'),
  wrap(endUsersController.integrationUserStatus)
);
endUserIntegrationRouter.get(
  '/users/:userId/devices',
  requireApiKeyScope('users:read'),
  wrap(endUsersController.integrationDevices)
);
endUserIntegrationRouter.post(
  '/users',
  requireApiKeyScope('users:write'),
  wrap(endUsersController.integrationCreate)
);
endUserIntegrationRouter.patch(
  '/users/:userId/status',
  requireApiKeyScope('users:manage'),
  wrap(endUsersController.integrationStatus)
);
endUserIntegrationRouter.delete(
  '/users/:userId',
  requireApiKeyScope('users:manage'),
  wrap(endUsersController.integrationRemove)
);
endUserIntegrationRouter.post(
  '/users/:userId/factor/reset',
  requireApiKeyScope('users:manage'),
  wrap(endUsersController.integrationResetFactor)
);
endUserIntegrationRouter.delete(
  '/users/:userId/devices/:deviceId',
  requireApiKeyScope('users:manage'),
  wrap(endUsersController.integrationRevokeDevice)
);
endUserIntegrationRouter.post(
  '/users/:userId/push-login-challenges',
  requireApiKeyScope('push:request'),
  limitPushLoginCreation,
  wrap(endUsersController.createPushLoginChallenge)
);
endUserIntegrationRouter.post(
  '/push-login-challenges/:challengeId/poll',
  requireApiKeyScope('push:request'),
  limitPushLoginPolls,
  wrap(endUsersController.pollPushLoginChallenge)
);
endUserIntegrationRouter.post(
  '/users/:userId/enrollments',
  requireApiKeyScope('users:write'),
  wrap(endUsersController.integrationEnroll)
);
endUserIntegrationRouter.post(
  '/users/:userId/enrollments/verify',
  requireApiKeyScope('mfa:verify'),
  limitEndUserTotpAttempts,
  wrap(endUsersController.integrationVerifyEnrollment)
);
endUserIntegrationRouter.post(
  '/users/:userId/totp/verify',
  requireApiKeyScope('mfa:verify'),
  limitEndUserTotpAttempts,
  wrap(endUsersController.integrationVerify)
);

export default router;

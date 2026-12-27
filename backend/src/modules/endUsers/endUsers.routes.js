import { Router } from 'express';
import {
  requirePasswordChangeComplete,
  requireSession,
  requireTenantOwner,
} from '../auth/auth.middleware.js';
import { requireApiKeyScope, requireTenantApiKey } from '../apiKeys/apiKeyAuth.middleware.js';
import { runIdempotent } from '../apiKeys/idempotency.middleware.js';
import {
  limitEndUserTotpAttempts,
  limitPasskeyVerifyAttempts,
  limitPushLoginCreation,
  limitPushLoginDetails,
  limitPushLoginPolls,
  limitPushLoginResponses,
  limitRecoveryCodeAttempts,
  limitTrustedDeviceVerifyAttempts,
} from './endUserTotpRateLimit.js';
import { endUsersController } from './endUsers.controller.js';

const router = Router();
const wrap = (fn) => (req, res, next) => runIdempotent(req, res, (response) => fn(req, response, next)).catch(next);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});

router.post(
  '/enrollments/complete',
  limitEndUserTotpAttempts,
  wrap(endUsersController.completeMobile)
);
router.post('/push-login/revoke',limitPushLoginDetails,wrap(endUsersController.revokeOwnDevice));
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

router.use(requireSession, requirePasswordChangeComplete, requireTenantOwner);

router.get('/', wrap(endUsersController.list));
router.post('/', wrap(endUsersController.create));
router.patch('/:userId/status', wrap(endUsersController.status));
router.delete('/:userId', wrap(endUsersController.remove));
router.post('/:userId/reset-2fa', wrap(endUsersController.resetFactor));
router.post('/:userId/clear-push-cooldown', wrap(endUsersController.clearPushCooldown));
router.post('/:userId/enrollments', wrap(endUsersController.enroll));
router.post(
  '/:userId/enrollments/verify',
  limitEndUserTotpAttempts,
  wrap(endUsersController.verifyEnrollment)
);
router.get('/:userId/devices', wrap(endUsersController.devices));
router.delete('/:userId/devices/:deviceId', wrap(endUsersController.revokeDevice));
router.get('/:userId/passkeys', wrap(endUsersController.passkeys));
router.delete('/:userId/passkeys/:passkeyId', wrap(endUsersController.revokePasskey));
router.get('/:userId/trusted-devices', wrap(endUsersController.trustedDevices));
router.delete(
  '/:userId/trusted-devices/:deviceId',
  wrap(endUsersController.revokeTrustedDevice)
);
router.get('/:userId/recovery-codes/status', wrap(endUsersController.recoveryCodesStatus));
router.post(
  '/:userId/recovery-codes/regenerate',
  wrap(endUsersController.regenerateRecoveryCodes)
);
router.post(
  '/:userId/push-login-challenges',
  limitPushLoginCreation,
  wrap(endUsersController.createTestPushChallenge)
);
router.post(
  '/push-login-challenges/:challengeId/poll',
  limitPushLoginPolls,
  wrap(endUsersController.pollPushLoginChallenge)
);

export const endUserIntegrationRouter = Router();

endUserIntegrationRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});
endUserIntegrationRouter.use(requireTenantApiKey);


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
  wrap(endUsersController.verifyEnrollment)
);
endUserIntegrationRouter.post(
  '/users/:userId/totp/verify',
  requireApiKeyScope('mfa:verify'),
  limitEndUserTotpAttempts,
  wrap(endUsersController.integrationVerify)
);
endUserIntegrationRouter.post(
  '/users/:userId/recovery-codes/verify',
  requireApiKeyScope('recovery:verify'),
  limitRecoveryCodeAttempts,
  wrap(endUsersController.integrationVerifyRecoveryCode)
);
endUserIntegrationRouter.post(
  '/users/:userId/trusted-devices',
  requireApiKeyScope('trusted_devices:manage'),
  wrap(endUsersController.integrationIssueTrustedDevice)
);
endUserIntegrationRouter.post(
  '/users/:userId/trusted-devices/verify',
  requireApiKeyScope('trusted_devices:manage'),
  limitTrustedDeviceVerifyAttempts,
  wrap(endUsersController.integrationVerifyTrustedDevice)
);
endUserIntegrationRouter.delete(
  '/users/:userId/trusted-devices/:deviceId',
  requireApiKeyScope('trusted_devices:manage'),
  wrap(endUsersController.revokeTrustedDevice)
);
endUserIntegrationRouter.post(
  '/users/:userId/passkeys/register/options',
  requireApiKeyScope('passkeys:manage'),
  wrap(endUsersController.integrationPasskeyRegisterOptions)
);
endUserIntegrationRouter.post(
  '/users/:userId/passkeys/register/verify',
  requireApiKeyScope('passkeys:manage'),
  limitPasskeyVerifyAttempts,
  wrap(endUsersController.integrationPasskeyRegisterVerify)
);
endUserIntegrationRouter.post(
  '/users/:userId/passkeys/authenticate/options',
  requireApiKeyScope('passkeys:manage'),
  wrap(endUsersController.integrationPasskeyAuthOptions)
);
endUserIntegrationRouter.post(
  '/users/:userId/passkeys/authenticate/verify',
  requireApiKeyScope('passkeys:manage'),
  limitPasskeyVerifyAttempts,
  wrap(endUsersController.integrationPasskeyAuthVerify)
);

export default router;

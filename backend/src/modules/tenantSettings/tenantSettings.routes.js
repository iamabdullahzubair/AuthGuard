import { Router } from 'express';
import { requireTenantOwner } from '../auth/auth.middleware.js';
import { tenantSettingsController } from './tenantSettings.controller.js';

const router = Router();
const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

router.get('/settings', wrap(tenantSettingsController.get));
router.patch(
  '/push-verification',
  requireTenantOwner,
  wrap(tenantSettingsController.updateVerification)
);
router.patch(
  '/adaptive-mfa',
  requireTenantOwner,
  wrap(tenantSettingsController.updateAdaptiveMfaPolicy)
);
router.patch(
  '/mfa-bombing',
  requireTenantOwner,
  wrap(tenantSettingsController.updateMfaBombingPolicy)
);
router.patch(
  '/trusted-devices',
  requireTenantOwner,
  wrap(tenantSettingsController.updateTrustedDevicePolicy)
);
router.get(
  '/security-alerts',
  requireTenantOwner,
  wrap(tenantSettingsController.listSecurityAlerts)
);
router.patch(
  '/security-alerts/:alertId',
  requireTenantOwner,
  wrap(tenantSettingsController.updateSecurityAlertStatus)
);
router.patch('/branding', requireTenantOwner, wrap(tenantSettingsController.updateBranding));
router.patch(
  '/authentication-policy',
  requireTenantOwner,
  wrap(tenantSettingsController.updatePolicy)
);
router.get('/stats', wrap(tenantSettingsController.stats));

export default router;

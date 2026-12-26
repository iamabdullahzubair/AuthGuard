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
router.patch('/branding', requireTenantOwner, wrap(tenantSettingsController.updateBranding));
router.patch(
  '/authentication-policy',
  requireTenantOwner,
  wrap(tenantSettingsController.updatePolicy)
);
router.get('/stats', wrap(tenantSettingsController.stats));

export default router;

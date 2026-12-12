import { Router } from 'express';
import { requirePasswordChangeComplete, requireSession } from './modules/auth/auth.middleware.js';
import authRoutes from './modules/auth/auth.routes.js';
import superAdminRoutes from './modules/superAdmin/superAdmin.routes.js';
import tenantMembersRoutes from './modules/tenantMembers/tenantMembers.routes.js';
import auditRoutes from './modules/audit/audit.routes.js';
import endUsersRoutes, { endUserIntegrationRouter } from './modules/endUsers/endUsers.routes.js';
import apiKeysRoutes from './modules/apiKeys/apiKeys.routes.js';
import tenantSettingsRoutes from './modules/tenantSettings/tenantSettings.routes.js';
import webhookManagementRoutes from './modules/webhooks/webhookManagement.routes.js';
import toursRoutes from './modules/tours/tours.routes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/super-admin', superAdminRoutes);
router.use('/audit-logs', auditRoutes);
router.use('/tenant-members', requireSession, requirePasswordChangeComplete, tenantMembersRoutes);
router.use('/end-users', endUsersRoutes);
router.use('/api-keys', requireSession, requirePasswordChangeComplete, apiKeysRoutes);
router.use('/tenant', requireSession, requirePasswordChangeComplete, tenantSettingsRoutes);
router.use('/tours', toursRoutes);
router.use('/webhooks', requireSession, requirePasswordChangeComplete, webhookManagementRoutes);
router.use('/integration', endUserIntegrationRouter);

export default router;

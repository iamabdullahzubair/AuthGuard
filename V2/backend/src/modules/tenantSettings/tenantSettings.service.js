import * as repo from './tenantSettings.repository.js';

export class TenantSettingsError extends Error {
  constructor(status, message, code = 'TENANT_SETTINGS_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function getSettings(tenantId) {
  const tenant = await repo.getTenantSettings(tenantId);
  if (!tenant) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      tier: tenant.tier,
      branding: tenant.branding,
      verificationMode: tenant.verification_mode,
      createdAt: tenant.created_at,
    },
  };
}

export async function updateBranding({ tenantId, input, req }) {
  const branding = {};
  for (const key of ['issuerName', 'primaryColor', 'logoUrl']) {
    if (input[key] !== undefined) branding[key] = input[key];
  }
  const changes = { branding };
  if (input.verificationMode !== undefined) changes.verificationMode = input.verificationMode;
  const tenant = await repo.updateTenantBranding({
    tenantId,
    changes,
    actor: req.member,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
  });
  if (!tenant) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return {
    branding: tenant.branding,
    verificationMode: tenant.verification_mode,
  };
}

export function getStats(tenantId) {
  return repo.getTenantStats(tenantId);
}
